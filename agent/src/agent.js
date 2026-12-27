'use strict';
/**
 * SecureAssess Lab Agent core.
 *
 * Invisible during normal class work: no blocking, no file/camera access.
 * It only heartbeats to the enrolled lab server, polls the fixed command
 * set, launches/closes the exam window, and self-updates when idle.
 * Every command is acked ok or with a clear error — no silent failure.
 */
const fs = require('fs');
const path = require('path');
const { validateCommand, buildLaunchUrl, CommandError } = require('./commands');
const { compareVersions, validateBundle, stageBundle } = require('./update');
const { sebStatus } = require('./launcher');

const AGENT_VERSION = require('../package.json').version;

class LabAgent {
  /**
   * @param {object} options
   * @param {object} options.config {serverUrl, deviceId, agentCredential}
   * @param {object} options.launcher BrowserLauncher-compatible
   * @param {string} options.installDir agent install folder (for updates)
   * @param {Function} [options.fetchFn] injectable for tests
   * @param {Function} [options.log]
   * @param {number} [options.pollMs]
   * @param {Function} [options.onRestartForUpdate] called after staging update
   */
  constructor(options) {
    this.config = options.config;
    this.launcher = options.launcher;
    this.installDir = options.installDir;
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.log = options.log || ((msg) => console.log(`[lab-agent] ${msg}`));
    this.pollMs = options.pollMs || 3000;
    this.onRestartForUpdate = options.onRestartForUpdate || (() => process.exit(42));
    this.version = options.version || AGENT_VERSION;
    this.seenNonces = new Set();
    this.examOpen = false;
    this.stopped = false;
    this.timer = null;
    this.latestKnownVersion = null;
    this.sebStatusFn = options.sebStatusFn || (() => sebStatus());
  }

  headers() {
    return {
      'Content-Type': 'application/json',
      'x-device-id': this.config.deviceId,
      'x-agent-credential': this.config.agentCredential,
    };
  }

  async api(method, route, body) {
    const res = await this.fetchFn(`${this.config.serverUrl}${route}`, {
      method,
      headers: this.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const message = (data && data.error) || `Server returned ${res.status}`;
      const error = new Error(message);
      error.code = (data && data.code) || `HTTP_${res.status}`;
      error.status = res.status;
      throw error;
    }
    return data;
  }

  async heartbeat() {
    let seb = { installed: false, version: null };
    try { seb = this.sebStatusFn() || seb; } catch { /* detection must not break heartbeat */ }
    const data = await this.api('POST', '/api/agent/heartbeat', {
      agentVersion: this.version,
      state: this.examOpen ? 'exam_open' : 'idle',
      sebInstalled: !!seb.installed,
      sebVersion: seb.version || undefined,
    });
    if (data && data.latestAgentVersion) this.latestKnownVersion = data.latestAgentVersion;
    return data;
  }

  /** GET a text body (the .seb config) with agent auth; clear error on failure. */
  async apiText(route) {
    const res = await this.fetchFn(`${this.config.serverUrl}${route}`, {
      method: 'GET',
      headers: this.headers(),
    });
    const text = await res.text();
    if (!res.ok) {
      let message = `Server returned ${res.status}`;
      try { message = JSON.parse(text).error || message; } catch { /* keep default */ }
      const error = new Error(message);
      error.status = res.status;
      throw error;
    }
    return text;
  }

  async ack(commandId, ok, detail) {
    try {
      await this.api('POST', `/api/agent/commands/${encodeURIComponent(commandId)}/ack`, {
        ok,
        detail: detail ? String(detail).slice(0, 300) : undefined,
      });
    } catch (error) {
      // Ack failure must not crash the agent; the teacher panel will show
      // the command as sent-not-acked, which is the honest state.
      this.log(`ack failed for ${commandId}: ${error.message}`);
    }
  }

  /** Execute one validated command. Returns ack detail string. */
  async execute(command) {
    switch (command.type) {
      case 'ping':
        return `pong agent ${this.version}`;
      case 'launch': {
        const mode = command.payload.mode === 'seb' ? 'seb' : 'browser';
        if (mode === 'seb') return this.launchSeb(command);
        const url = buildLaunchUrl(this.config.serverUrl, command.payload);
        const result = this.launcher.launch(url);
        this.examOpen = true;
        return `exam window launched in browser (pid ${result.pid ?? 'unknown'})`;
      }
      case 'close': {
        const closed = this.launcher.close();
        this.examOpen = false;
        return closed ? 'exam window closed' : 'exam window was already closed';
      }
      case 'update': {
        const detail = await this.checkAndStageUpdate(true);
        return detail;
      }
      default:
        throw new CommandError('COMMAND_TYPE_NOT_ALLOWED', `Command type "${command.type}" is not allowed.`);
    }
  }

  /**
   * SEB launch: fetch a fresh config from the lab server (updates reach all
   * PCs automatically), write it locally, launch Safe Exam Browser.
   * Missing SEB = clear acked error, unless the teacher explicitly allowed
   * browser fallback for this exam — then Chrome launches and the ack says
   * so, so the teacher panel names the fallback PC. Never silent.
   */
  async launchSeb(command) {
    const { examId, handoffCode, sebFallbackAllowed } = command.payload;
    const seb = (() => { try { return this.sebStatusFn(); } catch { return null; } })();
    const sebPresent = this.launcher.sebPath !== undefined && this.launcher.sebPath !== null
      ? true
      : !!(seb && seb.installed);
    if (!sebPresent) {
      if (!sebFallbackAllowed) {
        throw new Error(
          `Safe Exam Browser is not installed on this PC (${this.config.name || this.config.deviceId}). ` +
          'Install SEB or ask the teacher to allow browser fallback for this exam.'
        );
      }
      const url = buildLaunchUrl(this.config.serverUrl, command.payload);
      const result = this.launcher.launch(url);
      this.examOpen = true;
      return `SEB missing on this PC; browser fallback used (teacher allowed) (pid ${result.pid ?? 'unknown'})`;
    }
    const origin = new URL(this.config.serverUrl).origin;
    const plist = await this.apiText(
      `/api/agent/seb-config?examId=${encodeURIComponent(examId)}` +
      `&handoffCode=${encodeURIComponent(handoffCode)}&origin=${encodeURIComponent(origin)}`
    );
    if (!plist.includes('<plist') || !plist.includes('startURL')) {
      throw new Error('Server sent an invalid Safe Exam Browser config. Ask your teacher to launch again.');
    }
    const sebDir = path.join(this.installDir, 'seb');
    fs.mkdirSync(sebDir, { recursive: true });
    const configPath = path.join(sebDir, 'exam.seb');
    fs.writeFileSync(configPath, plist, { mode: 0o600 });
    const result = this.launcher.launchSeb(configPath);
    this.examOpen = true;
    return `exam window launched in Safe Exam Browser (pid ${result.pid ?? 'unknown'})`;
  }

  /** Poll once: heartbeat, run pending commands, ack each. */
  async pollOnce() {
    await this.heartbeat();
    const data = await this.api('GET', '/api/agent/commands');
    const commands = Array.isArray(data && data.commands) ? data.commands : [];
    for (const raw of commands) {
      let command;
      try {
        command = validateCommand(raw, this.seenNonces);
      } catch (error) {
        this.log(`refused command ${raw && raw.id}: ${error.message}`);
        if (raw && raw.id) await this.ack(raw.id, false, error.message);
        continue;
      }
      this.seenNonces.add(command.nonce);
      try {
        const detail = await this.execute(command);
        this.log(`${command.type} ok: ${detail}`);
        await this.ack(command.id, true, detail);
      } catch (error) {
        this.log(`${command.type} FAILED: ${error.message}`);
        await this.ack(command.id, false, error.message);
      }
    }
    // Idle self-update check (never during an exam).
    if (!this.examOpen && this.latestKnownVersion &&
        compareVersions(this.latestKnownVersion, this.version) > 0) {
      try {
        const detail = await this.checkAndStageUpdate(false);
        this.log(detail);
      } catch (error) {
        this.log(`update check failed (old version keeps running): ${error.message}`);
      }
    }
    return commands.length;
  }

  /**
   * Download + verify + stage an update, then restart to apply it.
   * Refuses during an active exam window.
   */
  async checkAndStageUpdate(forced) {
    if (this.examOpen) {
      throw new Error('Update postponed: exam window is open. It will apply after the exam.');
    }
    const bundle = await this.api('GET', '/api/agent/package');
    if (compareVersions(bundle.version, this.version) <= 0) {
      return `already on latest agent version ${this.version}`;
    }
    validateBundle(bundle, this.version);
    stageBundle(bundle, this.installDir);
    this.log(`update ${bundle.version} staged; restarting to apply`);
    // Give the ack a chance to flush before the wrapper restarts us.
    setTimeout(() => this.onRestartForUpdate(), 250).unref?.();
    return `update ${bundle.version} staged, agent restarting${forced ? ' (teacher/admin command)' : ''}`;
  }

  start() {
    const tick = async () => {
      if (this.stopped) return;
      try {
        await this.pollOnce();
      } catch (error) {
        if (error.code === 'DEVICE_NOT_APPROVED' || error.code === 'AGENT_UNAUTHORIZED') {
          this.log(`stopping: ${error.message}`);
          this.stop();
          return;
        }
        this.log(`server unreachable, will retry: ${error.message}`);
      }
      if (!this.stopped) this.timer = setTimeout(tick, this.pollMs);
    };
    tick();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }
}

/** Enroll this PC with a one-time code from the admin. */
async function enroll({ serverUrl, code, fetchFn, version }) {
  const doFetch = fetchFn || globalThis.fetch;
  const res = await doFetch(`${serverUrl}/api/agent/enroll`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, agentVersion: version || AGENT_VERSION }),
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    throw new Error((data && data.error) || `Enrollment failed (server returned ${res.status}).`);
  }
  return {
    serverUrl,
    deviceId: data.deviceId,
    name: data.name,
    labRoom: data.labRoom,
    agentCredential: data.agentCredential,
    enrolledAt: new Date().toISOString(),
  };
}

module.exports = { LabAgent, enroll, AGENT_VERSION, installDirDefault: path.join(__dirname, '..') };
