import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { authenticate, requireAdmin, requireTeacher } from '../middleware/auth';
import { requireConsoleDevice } from '../middleware/consoleDevice';
import {
  getBackupSettings,
  getBackupStatus,
  listBackups,
  performBackup,
  restoreBackup,
  updateBackupSettings,
} from '../services/backup';
import { logAudit, requestMeta } from '../services/audit';

/**
 * Phase 4 backup/recovery API.
 * - GET  /api/backup/status          teacher/admin: last backup age + health
 * - GET  /api/admin/backup           admin (console only): status + history
 * - POST /api/admin/backup/now       admin: Backup Now
 * - PATCH /api/admin/backup/settings admin: folder / interval / retention
 * - GET  /api/admin/backup/download/:filename  admin: download backup file
 * - POST /api/admin/backup/restore   admin: restore (safety backup first)
 * Every failure returns a clear coded error; nothing fails silently.
 */

export const backupStatusRouter = Router();
backupStatusRouter.use(authenticate, requireTeacher);
backupStatusRouter.get('/status', (_req: Request, res: Response): void => {
  res.json({ backup: getBackupStatus() });
});

const router = Router();
router.use(authenticate, requireAdmin, requireConsoleDevice);

router.get('/', (_req: Request, res: Response): void => {
  res.json({ backup: getBackupStatus(), history: listBackups(50) });
});

router.post('/now', async (req: Request, res: Response): Promise<void> => {
  const result = await performBackup('manual');
  if (result.status !== 'success') {
    res.status(500).json({
      error: `Backup failed: ${result.error}. Check the backup folder, then try again.`,
      code: 'BACKUP_FAILED',
      backup: getBackupStatus(),
    });
    return;
  }
  logAudit({
    eventType: 'BACKUP_CREATED',
    actorId: (req as any).user?.id ?? null, actorRole: 'admin', targetUserId: null,
    metadata: { action: 'manual-backup', filename: result.filename, ...requestMeta(req) },
  });
  res.json({ ok: true, backup: getBackupStatus(), record: result });
});

router.patch('/settings', (req: Request, res: Response): void => {
  try {
    const settings = updateBackupSettings({
      dir: typeof req.body?.dir === 'string' ? req.body.dir : undefined,
      intervalMinutes: req.body?.intervalMinutes !== undefined ? Number(req.body.intervalMinutes) : undefined,
      retention: req.body?.retention !== undefined ? Number(req.body.retention) : undefined,
      enabled: typeof req.body?.enabled === 'boolean' ? req.body.enabled : undefined,
    });
    res.json({ ok: true, settings, backup: getBackupStatus() });
  } catch (err: any) {
    res.status(400).json({
      error: err?.message || 'Could not save backup settings.',
      code: err?.code || 'VALIDATION_ERROR',
    });
  }
});

router.get('/download/:filename', (req: Request, res: Response): void => {
  const base = path.basename(String(req.params.filename || ''));
  if (!/^secureassess-[\w-]+\.db$/.test(base)) {
    res.status(400).json({ error: 'Choose a backup from the list.', code: 'VALIDATION_ERROR' });
    return;
  }
  const file = path.join(getBackupSettings().dir, base);
  if (!fs.existsSync(file)) {
    res.status(404).json({ error: `Backup file not found: ${base}`, code: 'BACKUP_NOT_FOUND' });
    return;
  }
  res.download(file, base, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: 'Download failed. Try again.', code: 'DOWNLOAD_FAILED' });
    }
  });
});

router.post('/restore', async (req: Request, res: Response): Promise<void> => {
  const filename = typeof req.body?.filename === 'string' ? req.body.filename : '';
  if (req.body?.confirm !== true) {
    res.status(400).json({
      error: 'Restore needs confirmation. Current data is safety-backed-up first.',
      code: 'CONFIRM_REQUIRED',
    });
    return;
  }
  try {
    const result = await restoreBackup(filename);
    res.json({
      ok: true,
      message: `Restored from ${result.restoredFrom}. Safety backup of previous data: ${result.safetyBackup}. Students can reconnect and resume.`,
      ...result,
      backup: getBackupStatus(),
    });
  } catch (err: any) {
    res.status(400).json({
      error: err?.message || 'Restore failed. Live data was not changed.',
      code: err?.code || 'RESTORE_FAILED',
    });
  }
});

export default router;
