'use strict';
/**
 * Auto-update from the lab server only.
 *
 * Flow: heartbeat reports latestAgentVersion -> when idle (never during an
 * exam) the agent downloads the package bundle from its enrolled server,
 * verifies the SHA-256 of the file bundle, stages it next to the install,
 * then exits with code 42. The service wrapper (Scheduled Task / systemd)
 * restarts it; the bootstrap in cli.js applies the staged files before
 * loading the agent. If anything fails, the old version keeps running and
 * the error is reported — never a silent half-update.
 *
 * Honest limit: the hash proves the download was not corrupted; it is not
 * a code signature. The bundle is only ever fetched from the enrolled lab
 * server with the device credential, over the lab LAN.
 */
const nodeCrypto = require('crypto');
const fs = require('fs');
const path = require('path');

const UPDATE_FILES = [
  'package.json',
  'src/cli.js',
  'src/agent.js',
  'src/config.js',
  'src/launcher.js',
  'src/update.js',
  'src/commands.js',
];

function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function bundleHash(files) {
  return nodeCrypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

/** Validate a downloaded bundle before anything is written. */
function validateBundle(bundle, currentVersion) {
  if (!bundle || typeof bundle !== 'object') throw new Error('Update bundle is empty.');
  if (compareVersions(bundle.version, currentVersion) <= 0) {
    throw new Error(`Update version ${bundle.version} is not newer than ${currentVersion}.`);
  }
  if (!bundle.files || typeof bundle.files !== 'object') throw new Error('Update bundle has no files.');
  for (const rel of UPDATE_FILES) {
    if (typeof bundle.files[rel] !== 'string' || bundle.files[rel].length === 0) {
      throw new Error(`Update bundle is missing ${rel}.`);
    }
  }
  for (const rel of Object.keys(bundle.files)) {
    if (!UPDATE_FILES.includes(rel)) throw new Error(`Update bundle contains unexpected file ${rel}.`);
  }
  if (bundleHash(bundle.files) !== bundle.sha256) {
    throw new Error('Update bundle hash does not match. Download may be corrupted; not applying.');
  }
  let pkg;
  try { pkg = JSON.parse(bundle.files['package.json']); } catch { throw new Error('Update package.json is not valid JSON.'); }
  if (String(pkg.version) !== String(bundle.version)) {
    throw new Error('Update bundle version does not match its package.json.');
  }
  return true;
}

function stagedDir(installDir) {
  return path.join(installDir, '.staged-update');
}

/** Write a validated bundle to the staging folder (does not apply it). */
function stageBundle(bundle, installDir) {
  validateBundle(bundle, '0.0.0');
  const dir = stagedDir(installDir);
  fs.rmSync(dir, { recursive: true, force: true });
  for (const rel of UPDATE_FILES) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bundle.files[rel]);
  }
  fs.writeFileSync(path.join(dir, 'VERSION'), String(bundle.version));
  return dir;
}

/**
 * Bootstrap step (cli.js, before loading the agent): if a staged update is
 * newer than the installed version, copy it over and clear the staging
 * folder. Returns the applied version or null. A failed apply leaves the
 * old version running and keeps the staged copy for diagnosis.
 */
function applyStagedUpdate(installDir, currentVersion) {
  const dir = stagedDir(installDir);
  let stagedVersion;
  try {
    stagedVersion = fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim();
  } catch {
    return null;
  }
  if (compareVersions(stagedVersion, currentVersion) <= 0) {
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
  for (const rel of UPDATE_FILES) {
    const source = path.join(dir, rel);
    const target = path.join(installDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return stagedVersion;
}

module.exports = {
  UPDATE_FILES,
  compareVersions,
  bundleHash,
  validateBundle,
  stageBundle,
  applyStagedUpdate,
  stagedDir,
};
