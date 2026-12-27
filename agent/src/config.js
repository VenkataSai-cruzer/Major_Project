'use strict';
/**
 * Agent config + credential storage.
 *
 * The device credential lives OUTSIDE the browser, in an OS-protected
 * location only the agent account (and admins) can read:
 * - Windows: %ProgramData%\SecureAssessLabAgent\config.json
 *   (installer sets ACL: SYSTEM + Administrators full, Users read-only
 *   directory without the file — see install/windows/install.ps1)
 * - Linux: /etc/secureassess-lab-agent/config.json (root, mode 0600),
 *   falling back to ~/.config/secureassess-lab-agent for dev.
 * The file itself is written mode 0600 wherever the OS supports it.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

function defaultConfigDir(env = process.env, platform = process.platform) {
  if (env.SECUREASSESS_AGENT_HOME) return env.SECUREASSESS_AGENT_HOME;
  if (platform === 'win32') {
    const base = env.ProgramData || 'C:\\ProgramData';
    return path.join(base, 'SecureAssessLabAgent');
  }
  if (platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    return '/etc/secureassess-lab-agent';
  }
  return path.join(os.homedir(), '.config', 'secureassess-lab-agent');
}

function configPath(dir) {
  return path.join(dir || defaultConfigDir(), 'config.json');
}

function loadConfig(dir) {
  const file = configPath(dir);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    if (!parsed.serverUrl || !parsed.deviceId || !parsed.agentCredential) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveConfig(config, dir) {
  const targetDir = dir || defaultConfigDir();
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const file = configPath(targetDir);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows ACL handled by installer */ }
  return file;
}

/** Normalise + validate the lab server URL (the only origin we ever talk to). */
function normalizeServerUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Server URL is not valid: "${value}". Example: http://192.168.1.10:4000`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Server URL must start with http:// or https://');
  }
  return url.origin;
}

module.exports = { defaultConfigDir, configPath, loadConfig, saveConfig, normalizeServerUrl };
