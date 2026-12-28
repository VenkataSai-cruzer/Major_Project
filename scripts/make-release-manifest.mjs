#!/usr/bin/env node
/**
 * Release manifest for a built installer set: version + SHA-256 + size for
 * every .exe. The same shape is served live by GET /api/version (product,
 * version, agentVersion), so update checks compare like with like.
 * Usage: node scripts/make-release-manifest.mjs --dir build --version 0.1.0-beta
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function makeManifest(dir, version) {
  const agentPkg = JSON.parse(fs.readFileSync(path.join(root, 'agent/package.json'), 'utf8'));
  const files = fs.readdirSync(dir)
    .filter((name) => /^SecureAssess-(Server|Student)-Setup-.*\.exe$/.test(name))
    .sort()
    .map((name) => {
      const full = path.join(dir, name);
      return {
        name,
        size: fs.statSync(full).size,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'),
      };
    });
  if (files.length === 0) throw new Error(`No SecureAssess installer .exe files found in ${dir}. Build installers first.`);
  return {
    product: 'SecureAssess',
    version,
    agentVersion: String(agentPkg.version),
    releasedAt: new Date().toISOString(),
    files,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const get = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const dir = path.resolve(get('--dir') || 'build');
  const version = get('--version') || JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  try {
    const manifest = makeManifest(dir, version);
    const out = path.join(dir, 'release-manifest.json');
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2));
    console.log(`Release manifest: ${out} (${manifest.files.length} installers, v${version})`);
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exit(1);
  }
}
