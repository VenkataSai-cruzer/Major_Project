import crypto from 'crypto';
import { randomUUID as uuid } from 'node:crypto';
import db from '../db/database';

/**
 * Phase 5 strong lock: Safe Exam Browser (SEB) + Lab Agent launch.
 *
 * Why SEB (and not a home-grown Chrome extension): SEB is a free, maintained
 * lockdown browser built for exactly this — fullscreen single window, no
 * address bar, task switching / other apps blocked by the OS-level client,
 * quit only with a teacher-held password. A Chrome extension alone is weak
 * (student can disable it or use another browser, it cannot stop other apps)
 * and is one more thing to maintain on 70 PCs. Chrome kiosk (Lab Agent
 * browser mode) stays as the explicit fallback. See docs/STRONG-LOCK-SEB.md.
 *
 * Server key check (SEB spec, safeexambrowser.org/developer):
 * - The Config Key is SHA-256 of the canonical "SEB-JSON" of the settings in
 *   the .seb file. Because this server GENERATES the config, it computes the
 *   same Config Key SEB will compute — no manual copy-paste.
 * - With sendBrowserExamKey=true, SEB sends on every request:
 *     X-SafeExamBrowser-ConfigKeyHash = SHA256(absoluteURL + ConfigKey)
 *     X-SafeExamBrowser-RequestHash   = SHA256(absoluteURL + BrowserExamKey)
 *   The Browser Exam Key depends on the SEB build, so it cannot be computed
 *   server-side; if the admin pins one (SEB_BROWSER_EXAM_KEY env, read from a
 *   pilot PC), the RequestHash is verified too. The Config Key check is the
 *   always-on proof: only SEB running OUR generated config can produce it.
 * - SEB >= 3.3.2 (Windows) also exposes SafeExamBrowser.security.configKey
 *   (already hashed with the page URL) via its JavaScript API; the student
 *   app forwards that as proof for websocket/fetch paths where SEB may not
 *   add headers. Same maths, same secret.
 *
 * Config keys are stored server-side only (seb_accepted_keys), never sent to
 * the student frontend. Each generated config (lab-wide, per-exam, or the
 * per-PC agent launch config whose start URL carries the one-time handoff)
 * registers its key; rotating the quit password clears all accepted keys, so
 * old .seb files stop working.
 */

export const SEB_CONFIG_KEY_HEADER = 'x-safeexambrowser-configkeyhash';
export const SEB_REQUEST_HASH_HEADER = 'x-safeexambrowser-requesthash';
/** JS-API proof forwarded by the student app (value = SHA256(pageUrl + ConfigKey)). */
export const SEB_PAGE_URL_HEADER = 'x-seb-page-url';
export const SEB_PAGE_HASH_HEADER = 'x-seb-config-key-hash';

export type LockMode = 'browser' | 'seb';

export function normalizeLockMode(value: unknown): LockMode {
  return value === 'seb' ? 'seb' : 'browser';
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a.toLowerCase()), Buffer.from(b.toLowerCase()));
}

// ─── Lab settings (quit password hash, generation stamp) ────────────────────
function labSetting(key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM lab_settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  } catch {
    return null;
  }
}

function setLabSetting(key: string, value: string): void {
  db.prepare(
    `INSERT INTO lab_settings (key, value, updatedAt) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = datetime('now')`
  ).run(key, value);
}

/**
 * SHA-256 hex of the teacher-held SEB quit password, as stored in the .seb
 * file (hashedQuitPassword). Admin setting wins, then SEB_QUIT_PASSWORD env.
 * The plaintext is never stored and never sent to student PCs beyond this
 * hash inside the config SEB itself reads.
 */
export function sebQuitPasswordHash(): string | null {
  const stored = labSetting('sebQuitPasswordHash');
  if (stored && /^[a-f0-9]{64}$/i.test(stored)) return stored.toLowerCase();
  const env = process.env.SEB_QUIT_PASSWORD;
  if (env) return sha256Hex(env);
  return null;
}

export interface SebAdminStatus {
  quitPasswordSet: boolean;
  quitPasswordSource: 'admin' | 'env' | 'none';
  acceptedKeyCount: number;
  lastConfigGeneratedAt: string | null;
  lastConfigOrigin: string | null;
  browserExamKeyPinned: boolean;
}

export function sebAdminStatus(): SebAdminStatus {
  const stored = labSetting('sebQuitPasswordHash');
  const count = db
    .prepare('SELECT COUNT(*) AS n FROM seb_accepted_keys WHERE expiresAt IS NULL OR expiresAt > ?')
    .get(Date.now()) as { n: number };
  return {
    quitPasswordSet: !!sebQuitPasswordHash(),
    quitPasswordSource: stored ? 'admin' : process.env.SEB_QUIT_PASSWORD ? 'env' : 'none',
    acceptedKeyCount: count.n,
    lastConfigGeneratedAt: labSetting('sebLastConfigGeneratedAt'),
    lastConfigOrigin: labSetting('sebLastConfigOrigin'),
    browserExamKeyPinned: !!pinnedBrowserExamKey(),
  };
}

/**
 * Set/rotate the quit password. Rotation clears every accepted Config Key:
 * configs generated with the old password stop passing the server check, so
 * a leaked .seb file or shared quit password can be killed in one action.
 * New configs are fetched automatically by the Lab Agent at next launch.
 */
export function rotateSebQuitPassword(password: string): void {
  setLabSetting('sebQuitPasswordHash', sha256Hex(password));
  db.prepare('DELETE FROM seb_accepted_keys').run();
}

function pinnedBrowserExamKey(): string | null {
  const env = process.env.SEB_BROWSER_EXAM_KEY?.trim().toLowerCase();
  return env && /^[a-f0-9]{64}$/.test(env) ? env : null;
}

// ─── Config generation ──────────────────────────────────────────────────────
export type SebSettingValue =
  | string
  | boolean
  | number
  | SebSettingValue[]
  | { [key: string]: SebSettingValue };

export interface SebConfigInput {
  /** Lab server origin, e.g. http://192.168.1.10:5000 (no path). */
  origin: string;
  /** Full start URL SEB opens (launch page; may carry examId + handoff). */
  startUrl: string;
  quitPasswordHash: string | null;
}

/**
 * The settings dict written into the .seb file. Only well-known SEB keys:
 * an unknown key SEB strips on load would change its Config Key and break
 * the server check, so this list stays conservative and pilot-verified.
 */
export function buildSebSettings(input: SebConfigInput): Record<string, SebSettingValue> {
  const host = new URL(input.origin).hostname;
  const settings: Record<string, SebSettingValue> = {
    startURL: input.startUrl,
    // Teacher Launch/Stop controls the window; a student quit needs the
    // teacher-held password (hashed below), never a free exit.
    allowQuit: true,
    quitURL: `${input.origin}/student`,
    quitURLConfirm: false,
    // Send Config/Browser Exam Key hashes on every request (server check).
    sendBrowserExamKey: true,
    // No address bar / toolbar / taskbar / menu: students never see a URL.
    enableBrowserWindowToolbar: false,
    showMenuBar: false,
    showTaskBar: false,
    showReloadButton: false,
    browserWindowAllowReload: false,
    allowBrowsingBackForward: false,
    allowPreferencesWindow: false,
    allowSpellCheck: false,
    // No new windows by link or script; popups blocked.
    newBrowserWindowByLinkPolicy: 0,
    newBrowserWindowByScriptPolicy: 0,
    blockPopUpWindows: true,
    enableJavaScript: true,
    allowDownloads: false,
    allowUploads: false,
    // Only the lab server may be reached from inside the exam window.
    URLFilterEnable: true,
    URLFilterEnableContentFilter: false,
    URLFilterRules: [
      { action: 1, active: true, expression: host, regex: false },
    ],
    examSessionClearCookiesOnStart: true,
  };
  if (input.quitPasswordHash) {
    settings.hashedQuitPassword = input.quitPasswordHash;
  }
  return settings;
}

/**
 * Canonical "SEB-JSON": dict keys sorted alphabetically at every level, no
 * whitespace. This is the exact string SEB hashes for the Config Key.
 */
export function sebJson(value: SebSettingValue): string {
  if (Array.isArray(value)) return `[${value.map(sebJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${sebJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function computeSebConfigKey(settings: Record<string, SebSettingValue>): string {
  return sha256Hex(sebJson(settings));
}

function plistValue(value: SebSettingValue, indent: string): string {
  if (typeof value === 'boolean') return `${indent}<${value ? 'true' : 'false'}/>`;
  if (typeof value === 'number') return `${indent}<integer>${value}</integer>`;
  if (typeof value === 'string') {
    const esc = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `${indent}<string>${esc}</string>`;
  }
  if (Array.isArray(value)) {
    const inner = value.map((item) => plistValue(item, `${indent}  `)).join('\n');
    return `${indent}<array>\n${inner}\n${indent}</array>`;
  }
  const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const inner = keys
    .map((key) => `${indent}  <key>${key}</key>\n${plistValue(value[key], `${indent}  `)}`)
    .join('\n');
  return `${indent}<dict>\n${inner}\n${indent}</dict>`;
}

export function renderSebPlist(settings: Record<string, SebSettingValue>): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(settings, '')}
</plist>
`;
}

const ACCEPTED_KEY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Register a generated config's key so the server check accepts it. */
export function registerSebConfigKey(configKey: string, examId: string | null, origin: string): void {
  db.prepare('DELETE FROM seb_accepted_keys WHERE expiresAt IS NOT NULL AND expiresAt <= ?').run(Date.now());
  const existing = db
    .prepare('SELECT id FROM seb_accepted_keys WHERE configKey = ? AND examId IS ?')
    .get(configKey, examId) as { id: string } | undefined;
  if (existing) {
    db.prepare('UPDATE seb_accepted_keys SET expiresAt = ?, origin = ? WHERE id = ?').run(
      Date.now() + ACCEPTED_KEY_TTL_MS,
      origin,
      existing.id
    );
  } else {
    db.prepare(
      'INSERT INTO seb_accepted_keys (id, examId, configKey, origin, expiresAt) VALUES (?, ?, ?, ?, ?)'
    ).run(uuid(), examId, configKey, origin, Date.now() + ACCEPTED_KEY_TTL_MS);
  }
  setLabSetting('sebLastConfigGeneratedAt', new Date().toISOString());
  setLabSetting('sebLastConfigOrigin', origin);
}

export interface GeneratedSebConfig {
  plist: string;
  configKey: string;
  startUrl: string;
}

/**
 * Generate a .seb config and register its Config Key server-side.
 * startUrl defaults to the student launch page on the lab origin.
 */
export function generateSebConfig(options: {
  origin: string;
  examId?: string | null;
  startUrl?: string;
}): GeneratedSebConfig {
  const origin = options.origin.replace(/\/$/, '');
  const startUrl =
    options.startUrl ??
    `${origin}/student${options.examId ? `?examId=${encodeURIComponent(options.examId)}` : ''}`;
  const settings = buildSebSettings({ origin, startUrl, quitPasswordHash: sebQuitPasswordHash() });
  const configKey = computeSebConfigKey(settings);
  registerSebConfigKey(configKey, options.examId ?? null, origin);
  return { plist: renderSebPlist(settings), configKey, startUrl };
}

/** Accepted Config Keys for an exam (its own + lab-wide) plus env override. */
export function acceptedSebConfigKeys(examId: string | null): string[] {
  const rows = db
    .prepare(
      `SELECT configKey FROM seb_accepted_keys
        WHERE (examId IS NULL OR examId = ?) AND (expiresAt IS NULL OR expiresAt > ?)`
    )
    .all(examId, Date.now()) as Array<{ configKey: string }>;
  const keys = new Set(rows.map((row) => row.configKey.toLowerCase()));
  const env = process.env.SEB_CONFIG_KEY?.trim().toLowerCase();
  if (env && /^[a-f0-9]{64}$/.test(env)) keys.add(env);
  return [...keys];
}

// ─── Proof verification ─────────────────────────────────────────────────────
export interface SebProof {
  /** Absolute URL of the request as SEB requested it (no fragment). */
  requestUrl?: string | null;
  configKeyHashHeader?: string | null;
  requestHashHeader?: string | null;
  /** JS-API proof: page URL (no fragment) + SafeExamBrowser.security.configKey. */
  pageUrl?: string | null;
  pageConfigKeyHash?: string | null;
}

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string
): string | null {
  const value = headers?.[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === 'string' && value ? value : null;
}

export function sebProofFromHeaders(
  headers: Record<string, string | string[] | undefined> | undefined,
  requestUrl: string | null
): SebProof {
  return {
    requestUrl,
    configKeyHashHeader: headerValue(headers, SEB_CONFIG_KEY_HEADER),
    requestHashHeader: headerValue(headers, SEB_REQUEST_HASH_HEADER),
    pageUrl: headerValue(headers, SEB_PAGE_URL_HEADER),
    pageConfigKeyHash: headerValue(headers, SEB_PAGE_HASH_HEADER),
  };
}

/** Absolute request URL from Express req (scheme + Host + originalUrl). */
export function absoluteRequestUrl(req: {
  protocol?: string;
  headers?: Record<string, string | string[] | undefined>;
  originalUrl?: string;
  url?: string;
}): string | null {
  const host = headerValue(req.headers, 'host');
  if (!host) return null;
  const path = req.originalUrl || req.url || '/';
  return `${req.protocol || 'http'}://${host}${path}`;
}

function stripFragment(url: string): string {
  const hash = url.indexOf('#');
  return hash >= 0 ? url.slice(0, hash) : url;
}

/**
 * Verify SEB proof against accepted Config Keys. Either the header hash
 * (SHA256(requestUrl + configKey)) or the JS-API page hash
 * (SHA256(pageUrl + configKey)) must match. If a Browser Exam Key is pinned,
 * the RequestHash header must also match SHA256(requestUrl + BEK).
 */
export function verifySebProof(proof: SebProof, configKeys: string[]): boolean {
  if (configKeys.length === 0) return false;

  const bek = pinnedBrowserExamKey();
  if (bek) {
    if (!proof.requestUrl || !proof.requestHashHeader) return false;
    const expected = sha256Hex(stripFragment(proof.requestUrl) + bek);
    if (!timingSafeEqualHex(proof.requestHashHeader, expected)) return false;
  }

  const candidates: Array<{ url: string; hash: string }> = [];
  if (proof.requestUrl && proof.configKeyHashHeader) {
    candidates.push({ url: stripFragment(proof.requestUrl), hash: proof.configKeyHashHeader });
  }
  if (proof.pageUrl && proof.pageConfigKeyHash) {
    candidates.push({ url: stripFragment(proof.pageUrl), hash: proof.pageConfigKeyHash });
  }
  if (candidates.length === 0) return false;

  return candidates.some(({ url, hash }) =>
    configKeys.some((key) => timingSafeEqualHex(hash, sha256Hex(url + key)))
  );
}

export interface SebGateResult {
  /** Exam is in SEB lock mode. */
  sebRequired: boolean;
  /** Valid SEB proof was presented. */
  sebVerified: boolean;
  /** Request may proceed (browser mode, verified SEB, or teacher fallback). */
  allowed: boolean;
  /** Teacher explicitly allowed browser fallback for PCs without SEB. */
  fallbackAllowed: boolean;
}

/**
 * The gate every exam entry point shares. Strict only when the teacher chose
 * SEB lock AND did not allow browser fallback — fallback is an explicit
 * teacher decision, never a silent downgrade, and the launch panel names
 * the PCs that fell back.
 */
export function sebGateForExam(
  exam: { id: string; lockMode?: string | null; sebFallbackAllowed?: number | boolean | null },
  proof: SebProof
): SebGateResult {
  const sebRequired = normalizeLockMode(exam.lockMode) === 'seb';
  const fallbackAllowed = !!exam.sebFallbackAllowed;
  if (!sebRequired) {
    return { sebRequired: false, sebVerified: false, allowed: true, fallbackAllowed };
  }
  const sebVerified = verifySebProof(proof, acceptedSebConfigKeys(exam.id));
  return {
    sebRequired: true,
    sebVerified,
    allowed: sebVerified || fallbackAllowed,
    fallbackAllowed,
  };
}

export const SEB_REQUIRED_MESSAGE =
  'This exam needs Safe Exam Browser. It cannot be written in Chrome or another browser. ' +
  'Wait for your teacher to launch it — the exam window will open by itself. If it does not open, call the invigilator.';
