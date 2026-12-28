#!/usr/bin/env node
/**
 * Assemble an installer payload (staging folder) for NSIS.
 *
 *   node installer/build-payload.mjs --target server  --out build/payload-server
 *   node installer/build-payload.mjs --target student --out build/payload-student
 *
 * Server payload mirrors the repo layout (backend/ frontend/ agent/ side by
 * side) so every relative path in the built server keeps working installed:
 *   backend/dist/**            built server
 *   backend/package.json       + production node_modules (installed here)
 *   frontend/dist/**           built teacher/admin/student pages
 *   agent/**                   Lab Agent (served to student PCs for updates)
 *   runtime/node.exe           added by build-installers.ps1 (pinned download,
 *                              checksum-verified; never committed to git)
 *   payload-manifest.json      version + SHA-256 of every file
 *
 * Student payload is only the Lab Agent + enrollment helper; the exam pages
 * themselves always come from the lab server, so they can never go stale.
 *
 * Production node_modules MUST be installed on Windows (better-sqlite3 is a
 * native module). --skip-prod-install is for local validation/tests only.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readVersion() {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const agentPkg = JSON.parse(fs.readFileSync(path.join(root, 'agent/package.json'), 'utf8'));
  return { version: String(pkg.version), agentVersion: String(agentPkg.version) };
}

const SERVER_REQUIRED = [
  'backend/dist/index.js',
  'backend/package.json',
  'frontend/dist/index.html',
  'frontend/dist/teacher.html',
  'frontend/dist/admin.html',
  'agent/package.json',
  'agent/src/cli.js',
];
const STUDENT_REQUIRED = ['agent/package.json', 'agent/src/cli.js', 'installer/enroll-student.ps1'];

function copyTree(src, dest) {
  fs.cpSync(src, dest, { recursive: true });
}

export function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function buildPayload({ target, out, skipProdInstall = false, log = console.log }) {
  if (!['server', 'student'].includes(target)) throw new Error(`Unknown target "${target}" (server|student).`);
  const required = target === 'server' ? SERVER_REQUIRED : STUDENT_REQUIRED;
  const missing = required.filter((rel) => !fs.existsSync(path.join(root, rel)));
  if (missing.length) {
    throw new Error(
      `Payload is missing built files:\n  ${missing.join('\n  ')}\nRun "npm run build" first, then build the payload again.`
    );
  }

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  if (target === 'server') {
    copyTree(path.join(root, 'backend/dist'), path.join(out, 'backend/dist'));
    fs.copyFileSync(path.join(root, 'backend/package.json'), path.join(out, 'backend/package.json'));
    copyTree(path.join(root, 'frontend/dist'), path.join(out, 'frontend/dist'));
    copyTree(path.join(root, 'agent/src'), path.join(out, 'agent/src'));
    fs.copyFileSync(path.join(root, 'agent/package.json'), path.join(out, 'agent/package.json'));
    // Installer helpers that run on the target PC with the bundled Node.
    fs.mkdirSync(path.join(out, 'installer'), { recursive: true });
    for (const f of ['generate-env.mjs', 'install-server-service.ps1', 'uninstall-server-service.ps1']) {
      fs.copyFileSync(path.join(root, 'installer', f), path.join(out, 'installer', f));
    }
    if (!skipProdInstall) {
      log('Installing production packages into payload (Windows build machine)...');
      execFileSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
        cwd: path.join(out, 'backend'),
        stdio: 'inherit',
        shell: process.platform === 'win32',
      });
    }
  } else {
    copyTree(path.join(root, 'agent/src'), path.join(out, 'agent/src'));
    fs.copyFileSync(path.join(root, 'agent/package.json'), path.join(out, 'agent/package.json'));
    fs.mkdirSync(path.join(out, 'installer'), { recursive: true });
    for (const f of ['enroll-student.ps1', 'uninstall-student.ps1']) {
      fs.copyFileSync(path.join(root, 'installer', f), path.join(out, 'installer', f));
    }
  }

  const { version, agentVersion } = readVersion();
  const files = listFiles(out).map((rel) => {
    const full = path.join(out, rel);
    return { path: rel, size: fs.statSync(full).size, sha256: sha256File(full) };
  });
  const manifest = {
    product: 'SecureAssess',
    target,
    version,
    agentVersion,
    builtAt: new Date().toISOString(),
    fileCount: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    files,
  };
  fs.writeFileSync(path.join(out, 'payload-manifest.json'), JSON.stringify(manifest, null, 2));
  log(`Payload ready: ${target} v${version}, ${files.length} files, ${(manifest.totalBytes / 1024 / 1024).toFixed(1)} MB -> ${out}`);
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  try {
    buildPayload({
      target: get('--target'),
      out: path.resolve(get('--out') || 'build/payload'),
      skipProdInstall: args.includes('--skip-prod-install'),
    });
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exit(1);
  }
}
