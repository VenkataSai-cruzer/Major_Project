import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { randomUUID as uuid } from 'node:crypto';
import db, { DB_FILE } from '../db/database';
import { logAudit } from './audit';
import { getSocketServer } from '../socket/state';

/**
 * Phase 4 backup / recovery.
 *
 * Goal: system damage, power cut or server failure must not lose answers.
 * - Backups use the SQLite online-backup API (WAL-safe). Copying only the
 *   .db file would lose recent answers still in the -wal file.
 * - Every attempt is recorded in backup_history. A failure is loud:
 *   history row + audit + live socket alert to teachers/admin + status
 *   panel. Never silent. The scheduler retries with backoff.
 * - Restore takes a safety backup of the current DB first, verifies the
 *   chosen backup, then swaps table contents inside one transaction, so
 *   sessions/answers/deadlines come back exactly as they were.
 *
 * Honest limit: the backup interval is the maximum data-loss window if the
 * server disk itself dies. Default 2 minutes during an active exam.
 */

export type BackupTrigger =
  | 'auto' | 'pre-exam' | 'exam-finish' | 'manual' | 'pre-restore' | 'startup' | 'drill';

export interface BackupSettings {
  enabled: boolean;
  dir: string;
  intervalMinutes: number;
  retention: number;
  /** True when backups sit on the same disk/tree as the live DB. */
  sameDiskWarning: boolean;
}

export interface BackupRecord {
  id: string;
  filename: string | null;
  trigger: BackupTrigger;
  examId: string | null;
  status: 'success' | 'failed';
  sizeBytes: number | null;
  integrity: string | null;
  error: string | null;
  prunedAt: string | null;
  createdAt: string;
  fileExists: boolean;
}

const SETTING_KEYS = {
  dir: 'backupDir',
  interval: 'backupIntervalMinutes',
  retention: 'backupRetention',
  enabled: 'backupEnabled',
} as const;

function labSetting(key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM lab_settings WHERE key = ?').get(key) as
      | { value: string } | undefined;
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

function clampInt(raw: string | null | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || raw === null || raw === undefined || raw === '') return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function getBackupSettings(): BackupSettings {
  const dir = path.resolve(
    process.env.BACKUP_DIR || labSetting(SETTING_KEYS.dir) || path.join(path.dirname(DB_FILE), 'backups')
  );
  const intervalMinutes = clampInt(
    process.env.BACKUP_INTERVAL_MINUTES ?? labSetting(SETTING_KEYS.interval), 2, 1, 5
  );
  const retention = clampInt(
    process.env.BACKUP_RETENTION ?? labSetting(SETTING_KEYS.retention), 100, 5, 1000
  );
  const enabledRaw = process.env.BACKUP_ENABLED ?? labSetting(SETTING_KEYS.enabled) ?? 'true';
  const enabled = !['false', '0', 'off', 'no'].includes(String(enabledRaw).toLowerCase());
  const dbDir = path.dirname(DB_FILE);
  const sameDiskWarning =
    path.parse(dir).root === path.parse(dbDir).root &&
    (dir === dbDir || dir.startsWith(dbDir + path.sep) || dbDir.startsWith(dir + path.sep));
  return { enabled, dir, intervalMinutes, retention, sameDiskWarning };
}

export function updateBackupSettings(patch: {
  dir?: string; intervalMinutes?: number; retention?: number; enabled?: boolean;
}): BackupSettings {
  if (patch.dir !== undefined) {
    const dir = String(patch.dir).trim();
    if (!dir) throw Object.assign(new Error('Backup folder path is empty.'), { code: 'VALIDATION_ERROR' });
    // Prove the folder is usable now, not at 2am during an exam.
    try {
      fs.mkdirSync(dir, { recursive: true });
      const probe = path.join(dir, '.secureassess-write-test');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
    } catch (err) {
      throw Object.assign(
        new Error(`Backup folder is not writable: ${dir} (${err instanceof Error ? err.message : 'unknown error'})`),
        { code: 'BACKUP_DIR_NOT_WRITABLE' }
      );
    }
    setLabSetting(SETTING_KEYS.dir, path.resolve(dir));
  }
  if (patch.intervalMinutes !== undefined) {
    setLabSetting(SETTING_KEYS.interval, String(clampInt(String(patch.intervalMinutes), 2, 1, 5)));
  }
  if (patch.retention !== undefined) {
    setLabSetting(SETTING_KEYS.retention, String(clampInt(String(patch.retention), 100, 5, 1000)));
  }
  if (patch.enabled !== undefined) {
    setLabSetting(SETTING_KEYS.enabled, patch.enabled ? 'true' : 'false');
  }
  return getBackupSettings();
}

function stamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function verifyBackupFile(file: string): { integrity: string; tables: number } {
  const check = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const rows = check.pragma('integrity_check') as Array<{ integrity_check: string }>;
    const integrity = rows.map((r) => r.integrity_check).join('; ');
    const tables = (check.prepare(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'"
    ).get() as { c: number }).c;
    return { integrity, tables };
  } finally {
    check.close();
  }
}

function record(row: Omit<BackupRecord, 'fileExists'>): BackupRecord {
  db.prepare(
    `INSERT INTO backup_history (id, filename, trigger, examId, status, sizeBytes, integrity, error, prunedAt, createdAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(row.id, row.filename, row.trigger, row.examId, row.status, row.sizeBytes,
    row.integrity, row.error, row.prunedAt, row.createdAt);
  return { ...row, fileExists: row.filename ? fs.existsSync(path.join(getBackupSettings().dir, row.filename)) : false };
}

function alertStaff(event: string, payload: Record<string, unknown>): void {
  try {
    getSocketServer()?.to('teachers').emit(event, payload);
  } catch { /* socket layer optional in tests; history + audit still record it */ }
}

let backupInFlight: Promise<BackupRecord> | null = null;
let lastSuccessAt: number | null = null;
let lastAttemptAt: number | null = null;
let consecutiveFailures = 0;
let nextDueAt: number | null = null;

export async function performBackup(
  trigger: BackupTrigger,
  examId: string | null = null
): Promise<BackupRecord> {
  if (backupInFlight) return backupInFlight;
  const run = (async (): Promise<BackupRecord> => {
    const settings = getBackupSettings();
    const filename = `secureassess-${stamp()}-${trigger}-${crypto.randomBytes(3).toString('hex')}.db`;
    const dest = path.join(settings.dir, filename);
    lastAttemptAt = Date.now();
    try {
      fs.mkdirSync(settings.dir, { recursive: true });
      // Online backup: includes everything committed in the WAL.
      await db.backup(dest);
      const { integrity } = verifyBackupFile(dest);
      if (integrity !== 'ok') throw new Error(`Integrity check failed: ${integrity}`);
      const sizeBytes = fs.statSync(dest).size;
      const saved = record({
        id: uuid(), filename, trigger, examId, status: 'success',
        sizeBytes, integrity, error: null, prunedAt: null,
        createdAt: new Date().toISOString(),
      });
      lastSuccessAt = Date.now();
      consecutiveFailures = 0;
      pruneOldBackups(settings);
      alertStaff('backup:status', { ok: true, trigger, filename, at: saved.createdAt });
      return saved;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown backup error';
      // Remove a partial file so nobody restores a half-written backup.
      try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch { /* recorded below */ }
      consecutiveFailures += 1;
      const saved = record({
        id: uuid(), filename: null, trigger, examId, status: 'failed',
        sizeBytes: null, integrity: null, error: message.slice(0, 500), prunedAt: null,
        createdAt: new Date().toISOString(),
      });
      console.error(`❌ Backup failed (${trigger}): ${message}`);
      logAudit({
        eventType: 'BACKUP_FAILED', actorId: null, actorRole: 'admin', targetUserId: null,
        metadata: { trigger, examId, error: message.slice(0, 300), consecutiveFailures },
      });
      alertStaff('backup:alert', {
        ok: false, trigger, error: message, consecutiveFailures, at: saved.createdAt,
        message: 'Backup failed. Answers are still saving on the server, but check the backup folder now.',
      });
      return saved;
    }
  })();
  backupInFlight = run;
  // Clear the mutex only after assignment: a backup that fails before its
  // first await would otherwise clear it early and wedge every later backup
  // onto the same failed result.
  void run.finally(() => { if (backupInFlight === run) backupInFlight = null; });
  return run;
}

/** Fire-and-forget trigger from exam flow; failures are recorded + alerted. */
export function triggerBackup(trigger: BackupTrigger, examId: string | null = null): void {
  if (!getBackupSettings().enabled && trigger === 'auto') return;
  void performBackup(trigger, examId).catch((err) => {
    console.error(`❌ Backup trigger ${trigger} crashed:`, err instanceof Error ? err.message : err);
  });
}

function pruneOldBackups(settings: BackupSettings): void {
  const rows = db.prepare(
    `SELECT id, filename FROM backup_history
     WHERE status='success' AND filename IS NOT NULL AND prunedAt IS NULL
     ORDER BY createdAt DESC, rowid DESC`
  ).all() as Array<{ id: string; filename: string }>;
  for (const row of rows.slice(settings.retention)) {
    try {
      const file = path.join(settings.dir, path.basename(row.filename));
      if (fs.existsSync(file)) fs.unlinkSync(file);
      db.prepare("UPDATE backup_history SET prunedAt = datetime('now') WHERE id = ?").run(row.id);
    } catch (err) {
      console.error(`⚠️ Could not prune old backup ${row.filename}:`, err instanceof Error ? err.message : err);
    }
  }
}

export function listBackups(limit = 50): BackupRecord[] {
  const dir = getBackupSettings().dir;
  const rows = db.prepare(
    'SELECT * FROM backup_history ORDER BY createdAt DESC, rowid DESC LIMIT ?'
  ).all(Math.min(200, Math.max(1, limit))) as Array<Omit<BackupRecord, 'fileExists'>>;
  return rows.map((r) => ({
    ...r,
    fileExists: !!r.filename && !r.prunedAt && fs.existsSync(path.join(dir, path.basename(r.filename))),
  }));
}

export function hasActiveExam(): boolean {
  const row = db.prepare(
    `SELECT COUNT(*) AS c FROM exams
     WHERE status='active' AND startedAt IS NOT NULL`
  ).get() as { c: number };
  return row.c > 0;
}

export function getBackupStatus() {
  const settings = getBackupSettings();
  const lastSuccess = db.prepare(
    "SELECT * FROM backup_history WHERE status='success' ORDER BY createdAt DESC, rowid DESC LIMIT 1"
  ).get() as BackupRecord | undefined;
  const lastFailure = db.prepare(
    "SELECT * FROM backup_history WHERE status='failed' ORDER BY createdAt DESC, rowid DESC LIMIT 1"
  ).get() as BackupRecord | undefined;
  const lastSuccessMs = lastSuccess ? Date.parse(lastSuccess.createdAt) : lastSuccessAt;
  return {
    enabled: settings.enabled,
    dir: settings.dir,
    intervalMinutes: settings.intervalMinutes,
    retention: settings.retention,
    sameDiskWarning: settings.sameDiskWarning,
    activeExam: hasActiveExam(),
    lastBackupAt: lastSuccess?.createdAt ?? null,
    lastBackupAgeSeconds: lastSuccessMs ? Math.max(0, Math.round((Date.now() - lastSuccessMs) / 1000)) : null,
    lastBackupFile: lastSuccess?.filename ?? null,
    lastBackupSizeBytes: lastSuccess?.sizeBytes ?? null,
    lastFailureAt: lastFailure?.createdAt ?? null,
    lastFailureError: lastFailure?.error ?? null,
    consecutiveFailures,
    nextBackupAt: nextDueAt ? new Date(nextDueAt).toISOString() : null,
    healthy: !!lastSuccess && (!lastFailure || lastSuccess.createdAt >= lastFailure.createdAt),
  };
}

/**
 * Restore a backup into the live database.
 * Safety backup of the current DB first; verify chosen file; then swap all
 * table contents in ONE transaction (audit append-only triggers are dropped
 * and recreated inside the same transaction). If anything fails, the live
 * DB is untouched.
 */
export async function restoreBackup(filename: string): Promise<{
  restoredFrom: string; safetyBackup: string | null;
  counts: Record<string, number>;
}> {
  const settings = getBackupSettings();
  const base = path.basename(String(filename || ''));
  if (!base || base !== filename || !/^secureassess-[\w-]+\.db$/.test(base)) {
    throw Object.assign(new Error('Choose a backup from the list.'), { code: 'VALIDATION_ERROR' });
  }
  const source = path.join(settings.dir, base);
  if (!fs.existsSync(source)) {
    throw Object.assign(new Error(`Backup file not found: ${base}`), { code: 'BACKUP_NOT_FOUND' });
  }
  const { integrity } = verifyBackupFile(source);
  if (integrity !== 'ok') {
    throw Object.assign(new Error(`Backup is damaged (integrity: ${integrity}). Restore refused.`),
      { code: 'BACKUP_CORRUPT' });
  }

  const safety = await performBackup('pre-restore');
  if (safety.status !== 'success') {
    throw Object.assign(
      new Error(`Safety backup before restore failed (${safety.error}). Restore stopped; live data untouched.`),
      { code: 'BACKUP_FAILED' }
    );
  }

  const counts: Record<string, number> = {};
  db.exec(`ATTACH DATABASE '${source.replace(/'/g, "''")}' AS restore_src`);
  try {
    const tables = (db.prepare(
      `SELECT name FROM restore_src.sqlite_master
       WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`
    ).all() as Array<{ name: string }>).map((r) => r.name);
    const liveTables = new Set(
      (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>)
        .map((r) => r.name)
    );
    const triggers = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type='trigger' AND sql IS NOT NULL"
    ).all() as Array<{ name: string; sql: string }>;

    db.pragma('foreign_keys = OFF');
    try {
      const swap = db.transaction(() => {
        for (const t of triggers) db.exec(`DROP TRIGGER IF EXISTS "${t.name}"`);
        for (const table of tables) {
          if (!liveTables.has(table)) continue;
          // backup_history keeps growing: never roll it back, or the
          // safety backup + this restore would vanish from history.
          if (table === 'backup_history') continue;
          const cols = (db.prepare(`PRAGMA restore_src.table_info("${table}")`).all() as Array<{ name: string }>)
            .map((c) => c.name)
            .filter((c) =>
              (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>)
                .some((lc) => lc.name === c)
            );
          if (cols.length === 0) continue;
          const colList = cols.map((c) => `"${c}"`).join(', ');
          db.exec(`DELETE FROM "${table}"`);
          db.exec(`INSERT INTO "${table}" (${colList}) SELECT ${colList} FROM restore_src."${table}"`);
          counts[table] = (db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get() as { c: number }).c;
        }
        for (const t of triggers) db.exec(t.sql);
      });
      swap();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    const violations = db.pragma('foreign_key_check') as unknown[];
    if (Array.isArray(violations) && violations.length > 0) {
      throw Object.assign(
        new Error('Restored data failed foreign-key check. Restore the safety backup to go back.'),
        { code: 'RESTORE_FK_VIOLATION' }
      );
    }
  } finally {
    db.exec('DETACH DATABASE restore_src');
  }

  logAudit({
    eventType: 'BACKUP_RESTORED', actorId: null, actorRole: 'admin', targetUserId: null,
    metadata: { restoredFrom: base, safetyBackup: safety.filename },
  });
  alertStaff('backup:status', { ok: true, trigger: 'restore', filename: base, at: new Date().toISOString() });
  return { restoredFrom: base, safetyBackup: safety.filename, counts };
}

let scheduler: NodeJS.Timeout | null = null;

/**
 * Auto backup while an exam is running. Checks every 15s; backs up when
 * the interval is due; on failure retries with backoff (30s → 5min cap).
 */
export function startBackupScheduler(): void {
  if (scheduler) return;
  const tick = async () => {
    const settings = getBackupSettings();
    if (!settings.enabled) { nextDueAt = null; return; }
    if (!hasActiveExam()) { nextDueAt = null; return; }
    const now = Date.now();
    const intervalMs = settings.intervalMinutes * 60_000;
    const base = lastSuccessAt ?? lastAttemptAt ?? 0;
    const backoffMs = consecutiveFailures > 0
      ? Math.min(5 * 60_000, 30_000 * 2 ** (consecutiveFailures - 1))
      : intervalMs;
    nextDueAt = base + (consecutiveFailures > 0 ? backoffMs : intervalMs);
    if (now >= nextDueAt) {
      const result = await performBackup('auto');
      nextDueAt = Date.now() + (result.status === 'success' ? intervalMs : backoffMs);
    }
  };
  scheduler = setInterval(() => { void tick().catch((e) => console.error('Backup scheduler error:', e)); }, 15_000);
  scheduler.unref?.();
  // Recovery point on every server start (power-cut restart included).
  triggerBackup('startup');
}

export function stopBackupScheduler(): void {
  if (scheduler) clearInterval(scheduler);
  scheduler = null;
  nextDueAt = null;
}

/** Test hook: reset in-memory scheduler state between suites. */
export function _resetBackupStateForTests(): void {
  lastSuccessAt = null;
  lastAttemptAt = null;
  consecutiveFailures = 0;
  nextDueAt = null;
}
