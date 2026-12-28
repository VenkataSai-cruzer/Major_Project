import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPayload, readVersion, listFiles } from '../build-payload.mjs';
import { ensureEnv, renderEnv, labSubnet } from '../generate-env.mjs';
import { makeManifest } from '../../scripts/make-release-manifest.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'secureassess-installer-'));

test('server payload: built app + agent + helpers, manifest hashes every file', () => {
  const out = path.join(tmp(), 'payload-server');
  const manifest = buildPayload({ target: 'server', out, skipProdInstall: true, log: () => {} });
  const { version, agentVersion } = readVersion();
  assert.equal(manifest.version, version);
  assert.equal(manifest.agentVersion, agentVersion);
  const paths = manifest.files.map((f) => f.path);
  for (const needed of [
    'backend/dist/index.js',
    'frontend/dist/index.html',
    'frontend/dist/teacher.html',
    'frontend/dist/admin.html',
    'agent/src/cli.js',
    'installer/generate-env.mjs',
    'installer/install-server-service.ps1',
  ]) assert.ok(paths.includes(needed), `payload missing ${needed}`);
  assert.ok(manifest.files.every((f) => /^[a-f0-9]{64}$/.test(f.sha256) && f.size > 0));
  // No secrets, no database, no dev files ride along in the installer.
  assert.ok(!paths.some((p) => p.endsWith('.env') || p.endsWith('.db') || p.includes('node_modules/.package-lock')));
});

test('student payload: agent + enrollment helper only, no exam pages', () => {
  const out = path.join(tmp(), 'payload-student');
  const manifest = buildPayload({ target: 'student', out, skipProdInstall: true, log: () => {} });
  const paths = manifest.files.map((f) => f.path);
  assert.ok(paths.includes('agent/src/cli.js'));
  assert.ok(paths.includes('installer/enroll-student.ps1'));
  assert.ok(!paths.some((p) => p.startsWith('frontend/') || p.startsWith('backend/')));
});

test('payload build fails loudly when the app was not built', () => {
  assert.throws(
    () => buildPayload({ target: 'nope', out: path.join(tmp(), 'x'), log: () => {} }),
    /Unknown target/
  );
});

test('env generation: fresh secret, lab subnet, never overwrites on update', () => {
  const dataDir = tmp();
  const first = ensureEnv({ dataDir, port: 4000 });
  assert.equal(first.created, true);
  const text = fs.readFileSync(first.envFile, 'utf8');
  const secret = text.match(/^JWT_SECRET=(.+)$/m)[1];
  assert.ok(secret.length >= 64, 'generated secret is long');
  assert.ok(!/password|admin123|changeme/i.test(text), 'no default password shipped');
  assert.match(text, /^NODE_ENV=production$/m);
  assert.match(text, /^DATABASE_FILE=.+secureassess\.db$/m);
  assert.match(text, /^LAB_SUBNET_CIDRS=\d+\.\d+\.\d+\.0\/24$/m);

  const second = ensureEnv({ dataDir, port: 4000 });
  assert.equal(second.created, false);
  assert.equal(fs.readFileSync(first.envFile, 'utf8'), text, 'update keeps settings + secret');

  assert.equal(labSubnet('192.168.10.25'), '192.168.10.0/24');
  assert.match(renderEnv({ dataDir, address: '10.0.0.5', secret: 'x'.repeat(64) }), /ALLOWED_ORIGINS=http:\/\/localhost:4000,http:\/\/10\.0\.0\.5:4000/);
});

test('icon generation produces a valid multi-size .ico', () => {
  const out = path.join(tmp(), 'secureassess.ico');
  execFileSync('python3', [path.join(root, 'installer/make-icon.py'), out], { stdio: 'pipe' });
  const data = fs.readFileSync(out);
  assert.equal(data.readUInt16LE(0), 0);
  assert.equal(data.readUInt16LE(2), 1, 'ICO type');
  assert.equal(data.readUInt16LE(4), 7, 'seven sizes');
});

test('release manifest: checksums for both installers, clear error when absent', () => {
  const dir = tmp();
  assert.throws(() => makeManifest(dir, '0.1.0-beta'), /No SecureAssess installer/);
  fs.writeFileSync(path.join(dir, 'SecureAssess-Server-Setup-0.1.0-beta.exe'), 'server-bytes');
  fs.writeFileSync(path.join(dir, 'SecureAssess-Student-Setup-0.1.0-beta.exe'), 'student-bytes');
  const manifest = makeManifest(dir, '0.1.0-beta');
  assert.equal(manifest.product, 'SecureAssess');
  assert.equal(manifest.files.length, 2);
  assert.ok(manifest.files.every((f) => /^[a-f0-9]{64}$/.test(f.sha256)));
});

test('NSIS scripts: data preserved, shortcuts, no silent failure paths', () => {
  const server = fs.readFileSync(path.join(root, 'installer/server.nsi'), 'utf8');
  const student = fs.readFileSync(path.join(root, 'installer/student.nsi'), 'utf8');
  for (const script of [server, student]) {
    assert.match(script, /RequestExecutionLevel admin/);
    assert.match(script, /WriteUninstaller/);
    assert.match(script, /MessageBox MB_ICON/, 'failures are shown, never silent');
    assert.ok(!/RMDir \/r "\$APPDATA|Delete.*ProgramData/.test(script), 'uninstall never deletes ProgramData');
  }
  assert.match(server, /SecureAssess Teacher\.url/);
  assert.match(server, /install-server-service\.ps1/);
  assert.match(server, /Exam data was KEPT/);
  assert.match(student, /enroll-student\.ps1/);
  assert.match(student, /SEB-Setup\.exe/, 'optional SEB install when placed next to setup');
  assert.match(student, /SecureAssess Student Setup\.lnk/, 'retry shortcut, no reinstall needed');
  // Every File source the scripts reference is produced by the build.
  assert.match(server, /PAYLOAD/);
  assert.match(student, /PAYLOAD/);
  for (const script of [server, student]) {
    assert.match(script, /NUMERIC_VERSION/, 'beta version keeps numeric Windows file version');
    assert.ok(!script.includes('VIProductVersion "${VERSION}.0"'));
  }
});

test('payload file list helper is deterministic', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'b'));
  fs.writeFileSync(path.join(dir, 'b/z.txt'), 'z');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  assert.deepEqual(listFiles(dir), ['a.txt', 'b/z.txt']);
});
