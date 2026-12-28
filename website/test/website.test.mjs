import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const site = path.join(root, 'website');
const html = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(site, 'styles.css'), 'utf8');
const releaseUrl =
  'https://github.com/VenkataSai-cruzer/Major_Project/releases/tag/v0.1.0-beta';

test('website: required sections and honest beta copy', () => {
  for (const text of [
    'Secure exams for your college computer lab',
    'Lab-only access',
    'Full-window lock',
    'Anti-proxy seating',
    'Backup and recovery',
    'Results and certificates',
    'Please pilot first',
    'More info → Run anyway',
    'Windows 10 or Windows 11, 64-bit',
    'College data stays in the college',
    'Report a problem on GitHub',
    'v0.1.0-beta',
    'Download for Windows',
    'students load-tested at once, 0 answers lost',
    'automatic backup during every exam',
    'One neat application, in the right order',
    'Common questions',
    'System requirements',
  ]) assert.ok(html.includes(text), `missing: ${text}`);
  assert.ok(!/lorem|placeholder|coming soon|TODO/i.test(html), 'no placeholder copy');
});

test('website: both download buttons open the beta release', () => {
  const downloads = [...html.matchAll(/Download (?:Server|Student) Setup/g)];
  assert.equal(downloads.length, 2);
  assert.ok(html.split(releaseUrl).length - 1 >= 3, 'release URL used for downloads');
  assert.ok(html.includes('SecureAssess-Server-Setup-0.1.0-beta.exe'));
  assert.ok(html.includes('SecureAssess-Student-Setup-0.1.0-beta.exe'));
  assert.ok(!html.includes('/releases/latest'), 'latest skips pre-releases');
});

test('website: screenshots are embedded and every website file is UTF-8 text', () => {
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of refs.filter((r) => !/^(https?:|#|data:)/.test(r))) {
    assert.ok(fs.existsSync(path.join(site, ref)), `missing asset ${ref}`);
  }
  assert.ok(!/google-analytics|gtag|facebook\.net|fonts\.googleapis|cdn\./i.test(html + css));
  assert.ok(!/assets\/[^"']+\.(?:webp|png|jpe?g|gif|ico)/i.test(html), 'no binary image files');

  const screenshots = [
    ...html.matchAll(
      /<img src="data:image\/webp;base64,([A-Za-z0-9+/=]+)" data-screenshot="([^"]+)"/g
    ),
  ];
  assert.deepEqual(
    screenshots.map((m) => m[2]).sort(),
    [
      'exam-launch',
      'exam-monitor',
      'exam-prepare',
      'exam-results',
      'student-lobby',
      'teacher-home',
    ]
  );
  let embeddedBytes = 0;
  for (const [, encoded, name] of screenshots) {
    const image = Buffer.from(encoded, 'base64');
    embeddedBytes += image.length;
    assert.equal(image.subarray(0, 4).toString('ascii'), 'RIFF', `${name} is WebP`);
    assert.equal(image.subarray(8, 12).toString('ascii'), 'WEBP', `${name} is WebP`);
    assert.ok(image.length > 5000, `${name} is a real screenshot`);
    assert.ok(image.length < 30000, `${name} stays web-sized`);
  }
  assert.ok(embeddedBytes < 120000, 'embedded screenshots stay reasonably sized');
  assert.ok(Buffer.byteLength(html) < 180000, 'HTML with embedded screenshots stays lean');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const pending = [site];
  while (pending.length) {
    const current = pending.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(file);
      else decoder.decode(fs.readFileSync(file));
    }
  }
});

test('website: accessible responsive structure', () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /class="skip-link"/);
  assert.match(html, /aria-label="Main navigation"/);
  assert.ok([...html.matchAll(/<img [^>]*alt="[^"]+"/g)].length >= 4, 'screenshots have alt text');
  assert.match(css, /@media\(max-width:620px\)/);
  assert.match(html, /class="app-frame"/);
  assert.match(html, /href="#faq"/);
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(html), 'no emoji icons');
  assert.match(css, /prefers-reduced-motion/);
});

test('release version is consistent across product and docs', () => {
  for (const file of ['package.json', 'backend/package.json', 'frontend/package.json']) {
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).version, '0.1.0-beta');
  }
  for (const file of ['docs/RELEASE-BETA.md', 'docs/release-notes-v0.1.0-beta.md']) {
    assert.ok(fs.readFileSync(path.join(root, file), 'utf8').includes('v0.1.0-beta'));
  }
  const schema = JSON.parse(
    fs.readFileSync(path.join(root, 'installer/update-manifest.schema.json'), 'utf8')
  );
  assert.ok(new RegExp(schema.properties.version.pattern).test('0.1.0-beta'));
});
