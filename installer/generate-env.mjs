#!/usr/bin/env node
/**
 * Create the server settings file (.env) on first install.
 *
 * Run by SecureAssess-Server-Setup.exe with the bundled Node runtime:
 *   node generate-env.mjs --data-dir "C:\ProgramData\SecureAssess" [--port 4000]
 *
 * Rules that matter:
 * - Secrets are generated fresh on THIS computer. No default password or
 *   shared secret is ever shipped in the installer.
 * - If .env already exists (update/reinstall), it is left untouched, so an
 *   update can never reset accounts, sessions or lab settings.
 * - Data (database, backups, settings) lives in ProgramData, separate from
 *   the program folder, so uninstall/update never deletes exam data.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export function lanAddress(interfaces = os.networkInterfaces()) {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return null;
}

export function labSubnet(address) {
  if (!address) return '192.168.1.0/24';
  const p = address.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : '192.168.1.0/24';
}

export function renderEnv({ dataDir, port = 4000, address = lanAddress(), secret = crypto.randomBytes(48).toString('hex') }) {
  const origins = [`http://localhost:${port}`];
  if (address) origins.push(`http://${address}:${port}`);
  return [
    '# SecureAssess server settings. Created by the installer on this computer.',
    '# Keep this file private: it holds the server secret.',
    'NODE_ENV=production',
    `PORT=${port}`,
    `JWT_SECRET=${secret}`,
    'JWT_ISSUER=secureassess',
    'JWT_AUDIENCE=secureassess-web',
    'BCRYPT_ROUNDS=12',
    `ALLOWED_ORIGINS=${origins.join(',')}`,
    // Lab LAN is plain HTTP; Secure cookies would break sign-in there.
    'COOKIE_SECURE=false',
    `LAB_SUBNET_CIDRS=${labSubnet(address)}`,
    `DATABASE_FILE=${path.join(dataDir, 'secureassess.db')}`,
    `BACKUP_DIR=${path.join(dataDir, 'backups')}`,
    'BACKUP_INTERVAL_MINUTES=2',
    'BACKUP_RETENTION=100',
    'BACKUP_ENABLED=true',
    '',
  ].join('\n');
}

export function ensureEnv({ dataDir, port = 4000 }) {
  fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  const envFile = path.join(dataDir, '.env');
  if (fs.existsSync(envFile)) {
    return { envFile, created: false };
  }
  fs.writeFileSync(envFile, renderEnv({ dataDir, port }), { mode: 0o600 });
  return { envFile, created: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dataDir = get('--data-dir');
  if (!dataDir) {
    console.error('ERROR: --data-dir is required.');
    process.exit(1);
  }
  const { envFile, created } = ensureEnv({ dataDir, port: Number(get('--port') || 4000) });
  console.log(created ? `Settings created: ${envFile}` : `Settings kept (update): ${envFile}`);
}
