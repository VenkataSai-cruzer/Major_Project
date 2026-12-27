'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { validateCommand, buildLaunchUrl, CommandError } = require('../src/commands');
const { normalizeServerUrl, saveConfig, loadConfig } = require('../src/config');
const { BrowserLauncher, browserArgs, findBrowser } = require('../src/launcher');
const {
  compareVersions, validateBundle, stageBundle, applyStagedUpdate, bundleHash, UPDATE_FILES,
} = require('../src/update');
const { LabAgent, enroll } = require('../src/agent');

const future = () => Date.now() + 60_000;
const launchCmd = (overrides = {}) => ({
  id: 'cmd-1',
  type: 'launch',
  nonce: 'nonce-1234567890abcdef',
  expiresAt: future(),
  payload: { examId: 'exam-1', handoffCode: 'a'.repeat(48) },
  ...overrides,
});

test('command validation: fixed set only, no arbitrary execution', () => {
  assert.equal(validateCommand(launchCmd(), new Set()).type, 'launch');
  assert.throws(
    () => validateCommand(launchCmd({ type: 'shell', payload: { cmd: 'calc' } }), new Set()),
    (e) => e instanceof CommandError && e.code === 'COMMAND_TYPE_NOT_ALLOWED'
  );
  assert.throws(
    () => validateCommand(launchCmd({ payload: { examId: '../../etc', handoffCode: 'a'.repeat(48) } }), new Set()),
    /examId/
  );
  assert.throws(
    () => validateCommand(launchCmd({ payload: { examId: 'exam-1' } }), new Set()),
    /handoff/
  );
});

test('command validation: replay and expiry refused', () => {
  const seen = new Set(['nonce-1234567890abcdef']);
  assert.throws(() => validateCommand(launchCmd(), seen), (e) => e.code === 'COMMAND_REPLAYED');
  assert.throws(
    () => validateCommand(launchCmd({ expiresAt: Date.now() - 1 }), new Set()),
    (e) => e.code === 'COMMAND_EXPIRED'
  );
});

test('launch URL is built from enrolled origin only, payload URL ignored', () => {
  const url = buildLaunchUrl('http://192.168.1.10:4000', {
    examId: 'exam-1',
    handoffCode: 'b'.repeat(48),
    url: 'https://evil.example/phish',
  });
  assert.ok(url.startsWith('http://192.168.1.10:4000/student?examId=exam-1'));
  assert.ok(url.includes('#agent-handoff='));
  assert.ok(!url.includes('evil.example'));
});

test('server URL normalisation', () => {
  assert.equal(normalizeServerUrl('http://192.168.1.10:4000/'), 'http://192.168.1.10:4000');
  assert.throws(() => normalizeServerUrl('ftp://x'), /http/);
  assert.throws(() => normalizeServerUrl('not a url'), /not valid/);
});

test('credential config round-trips with restricted file mode', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-agent-test-'));
  const config = {
    serverUrl: 'http://192.168.1.10:4000',
    deviceId: 'LAB1-001',
    agentCredential: 'secret-agent-credential',
  };
  const file = saveConfig(config, dir);
  assert.deepEqual(loadConfig(dir).deviceId, 'LAB1-001');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  assert.equal(loadConfig(path.join(dir, 'missing')), null);
});

test('launcher args: kiosk app window, dedicated profile, no address bar', () => {
  const args = browserArgs('http://lab/student', '/tmp/profile');
  assert.ok(args.includes('--kiosk'));
  assert.ok(args.some((a) => a.startsWith('--app=http://lab/student')));
  assert.ok(args.some((a) => a.startsWith('--user-data-dir=')));
});

test('launcher dry-run launch/close and missing-browser error is clear', () => {
  const launcher = new BrowserLauncher({ profileDir: '/tmp/p', dryRun: true });
  launcher.launch('http://lab/student');
  assert.equal(launcher.isOpen, true);
  assert.equal(launcher.close(), true);
  assert.equal(launcher.isOpen, false);
  assert.equal(launcher.close(), false);

  const noBrowser = new BrowserLauncher({ profileDir: '/tmp/p', browserPath: null });
  noBrowser.browserPath = null;
  assert.throws(() => noBrowser.launch('http://lab/student'), /Chrome or Edge was not found/);
  assert.equal(findBrowser({}, 'linux', () => false), null);
});

function fakeBundle(version) {
  const files = {};
  for (const rel of UPDATE_FILES) files[rel] = `// ${rel} v${version}\n`;
  files['package.json'] = JSON.stringify({ name: 'secureassess-lab-agent', version });
  return { version, files, sha256: bundleHash(files) };
}

test('update: version compare, bundle validation, hash check', () => {
  assert.ok(compareVersions('1.1.0', '1.0.0') > 0);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(validateBundle(fakeBundle('1.1.0'), '1.0.0'), true);
  assert.throws(() => validateBundle(fakeBundle('1.0.0'), '1.0.0'), /not newer/);
  const tampered = fakeBundle('1.1.0');
  tampered.files['src/agent.js'] = 'evil';
  assert.throws(() => validateBundle(tampered, '1.0.0'), /hash/);
  const extra = fakeBundle('1.1.0');
  extra.files['src/evil.js'] = 'x';
  extra.sha256 = bundleHash(extra.files);
  assert.throws(() => validateBundle(extra, '1.0.0'), /unexpected file/);
});

test('update: stage then bootstrap-apply on restart', () => {
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-agent-install-'));
  fs.mkdirSync(path.join(installDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'package.json'), JSON.stringify({ version: '1.0.0' }));
  stageBundle(fakeBundle('1.1.0'), installDir);
  assert.equal(applyStagedUpdate(installDir, '1.0.0'), '1.1.0');
  assert.match(fs.readFileSync(path.join(installDir, 'src/agent.js'), 'utf8'), /v1\.1\.0/);
  assert.equal(applyStagedUpdate(installDir, '1.1.0'), null, 'staging cleared after apply');
});

/** In-memory fake lab server for agent integration tests. */
function fakeServer() {
  const state = { commands: [], acks: [], heartbeats: 0 };
  const fetchFn = async (url, options = {}) => {
    const route = new URL(url).pathname;
    const json = (status, body) => ({
      ok: status < 300,
      status,
      json: async () => body,
    });
    if (route === '/api/agent/enroll') {
      const body = JSON.parse(options.body);
      if (body.code !== 'LAB1-001.GOODCODE') return json(400, { error: 'code invalid' });
      return json(200, {
        deviceId: 'LAB1-001', name: 'LAB1 PC 1', labRoom: 'LAB1', agentCredential: 'agent-secret',
      });
    }
    if (options.headers['x-agent-credential'] !== 'agent-secret') {
      return json(401, { error: 'bad credential', code: 'AGENT_UNAUTHORIZED' });
    }
    if (route === '/api/agent/heartbeat') {
      state.heartbeats += 1;
      return json(200, { ok: true, latestAgentVersion: '1.0.0' });
    }
    if (route === '/api/agent/commands' && (!options.method || options.method === 'GET')) {
      const commands = state.commands.splice(0);
      return json(200, { commands });
    }
    const ackMatch = /^\/api\/agent\/commands\/(.+)\/ack$/.exec(route);
    if (ackMatch) {
      state.acks.push({ id: ackMatch[1], ...JSON.parse(options.body) });
      return json(200, { ok: true });
    }
    if (route === '/api/agent/package') return json(200, fakeBundle('1.1.0'));
    return json(404, { error: 'not found' });
  };
  return { state, fetchFn };
}

test('integration: enroll -> heartbeat -> launch command -> ack, close -> ack', async () => {
  const { state, fetchFn } = fakeServer();
  const config = await enroll({
    serverUrl: 'http://192.168.1.10:4000', code: 'LAB1-001.GOODCODE', fetchFn,
  });
  assert.equal(config.deviceId, 'LAB1-001');

  const launcher = new BrowserLauncher({ profileDir: '/tmp/p', dryRun: true });
  const agent = new LabAgent({
    config, launcher, installDir: fs.mkdtempSync(path.join(os.tmpdir(), 'lab-agent-')),
    fetchFn, log: () => {},
  });

  state.commands.push(launchCmd());
  await agent.pollOnce();
  assert.equal(state.heartbeats, 1);
  assert.equal(launcher.isOpen, true, 'exam window launched even though browser was closed');
  assert.match(launcher.currentUrl, /\/student\?examId=exam-1#agent-handoff=/);
  assert.deepEqual(state.acks.map((a) => [a.id, a.ok]), [['cmd-1', true]]);

  // Replay of the same command is refused and acked as error.
  state.commands.push(launchCmd());
  await agent.pollOnce();
  assert.equal(state.acks[1].ok, false);
  assert.match(state.acks[1].detail, /replay/i);

  state.commands.push({
    id: 'cmd-2', type: 'close', nonce: 'nonce-close-1234567890', expiresAt: future(), payload: {},
  });
  await agent.pollOnce();
  assert.equal(launcher.isOpen, false, 'close returns PC to desktop');
  assert.equal(state.acks[2].ok, true);
});

test('integration: launch failure is acked as clear error, never silent', async () => {
  const { state, fetchFn } = fakeServer();
  const config = {
    serverUrl: 'http://192.168.1.10:4000', deviceId: 'LAB1-001', agentCredential: 'agent-secret',
  };
  const launcher = new BrowserLauncher({ profileDir: '/tmp/p', browserPath: null });
  launcher.browserPath = null;
  const agent = new LabAgent({
    config, launcher, installDir: '/tmp', fetchFn, log: () => {},
  });
  state.commands.push(launchCmd());
  await agent.pollOnce();
  assert.equal(state.acks[0].ok, false);
  assert.match(state.acks[0].detail, /Chrome or Edge was not found/);
});

test('integration: update refused during exam, staged when idle', async () => {
  const { state, fetchFn } = fakeServer();
  const installDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-agent-upd-'));
  let restarted = false;
  const agent = new LabAgent({
    config: { serverUrl: 'http://192.168.1.10:4000', deviceId: 'LAB1-001', agentCredential: 'agent-secret' },
    launcher: new BrowserLauncher({ profileDir: '/tmp/p', dryRun: true }),
    installDir, fetchFn, log: () => {},
    onRestartForUpdate: () => { restarted = true; },
  });
  agent.examOpen = true;
  await assert.rejects(() => agent.checkAndStageUpdate(true), /exam window is open/);
  agent.examOpen = false;
  const detail = await agent.checkAndStageUpdate(true);
  assert.match(detail, /staged/);
  assert.ok(fs.existsSync(path.join(installDir, '.staged-update', 'VERSION')));
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(restarted, true);
  void state;
});
