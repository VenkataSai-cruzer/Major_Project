import './setup';
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedSession, seedUser } from './helpers';
import {
  _resetBackupStateForTests,
  getBackupStatus,
  listBackups,
  performBackup,
  restoreBackup,
  updateBackupSettings,
  verifyBackupFile,
} from '../src/services/backup';

const app = createApp();
const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-backups-'));

before(() => {
  updateBackupSettings({ dir: backupDir, intervalMinutes: 2, retention: 100, enabled: true });
  _resetBackupStateForTests();
});

describe('Phase 4 backup/recovery', () => {
  it('backup includes latest WAL answers and passes integrity', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id);
    const sessionId = seedSession(student.id, examId);
    const deadline = new Date(Date.now() + 30 * 60_000).toISOString();
    // Fresh write stays in the WAL; a plain .db copy would miss it.
    db.prepare(
      'UPDATE exam_sessions SET score = 42, answeredQuestions = ?, deadlineAt = ? WHERE id = ?'
    ).run(JSON.stringify([{ questionId: 'q1', correct: true }]), deadline, sessionId);

    const record = await performBackup('manual', examId);
    assert.equal(record.status, 'success');
    assert.equal(record.integrity, 'ok');
    assert.ok(record.filename && record.sizeBytes && record.sizeBytes > 0);

    const file = path.join(backupDir, record.filename!);
    assert.equal(verifyBackupFile(file).integrity, 'ok');
    const copy = new Database(file, { readonly: true });
    const row = copy.prepare('SELECT score, deadlineAt FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { score: number; deadlineAt: string };
    copy.close();
    assert.equal(row.score, 42);
    assert.equal(row.deadlineAt, deadline);
  });

  it('restore drill: wipe answers -> restore -> same session, score, deadline', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id);
    const sessionId = seedSession(student.id, examId);
    const deadline = new Date(Date.now() + 25 * 60_000).toISOString();
    db.prepare('UPDATE exam_sessions SET score = 77, deadlineAt = ?, violationCount = 1 WHERE id = ?')
      .run(deadline, sessionId);

    const backup = await performBackup('drill', examId);
    assert.equal(backup.status, 'success');

    // Simulate damage/loss after the backup.
    db.prepare("UPDATE exam_sessions SET score = 0, deadlineAt = NULL, status = 'submitted' WHERE id = ?")
      .run(sessionId);

    const result = await restoreBackup(backup.filename!);
    assert.equal(result.restoredFrom, backup.filename);
    assert.ok(result.safetyBackup, 'safety backup of damaged state must exist');
    const row = db.prepare('SELECT score, deadlineAt, status, violationCount FROM exam_sessions WHERE id = ?')
      .get(sessionId) as any;
    assert.equal(row.score, 77);
    assert.equal(row.deadlineAt, deadline);
    assert.equal(row.status, 'active');
    assert.equal(row.violationCount, 1);
    // History survived the restore (safety backup still listed).
    assert.ok(listBackups().some((b) => b.filename === result.safetyBackup));
  });

  it('restore refuses corrupt / unknown / path-traversal files, live data untouched', async () => {
    const corrupt = 'secureassess-20990101-000000-manual-deadbe.db';
    fs.writeFileSync(path.join(backupDir, corrupt), 'not a database');
    await assert.rejects(() => restoreBackup(corrupt), /damaged|not a database|file is not/i);
    await assert.rejects(() => restoreBackup('../secureassess-x.db'), /Choose a backup/);
    await assert.rejects(
      () => restoreBackup('secureassess-20990101-000000-manual-abcdef.db'),
      /not found/
    );
  });

  it('backup failure is recorded + audited, never silent; status shows it', async () => {
    // Point backups at a path that cannot be created (file in the way).
    const blocker = path.join(backupDir, 'blocker-file');
    fs.writeFileSync(blocker, 'x');
    // updateBackupSettings proves writability, so set the bad dir directly
    // (simulates a NAS/second disk that disappears after setup):
    db.prepare("UPDATE lab_settings SET value = ? WHERE key = 'backupDir'")
      .run(path.join(blocker, 'sub'));
    try {
      const failed = await performBackup('auto');
      assert.equal(failed.status, 'failed');
      assert.ok(failed.error);
      const audit = db.prepare(
        "SELECT COUNT(*) AS c FROM audit_logs WHERE eventType = 'BACKUP_FAILED'"
      ).get() as { c: number };
      assert.ok(audit.c >= 1);
      const status = getBackupStatus();
      assert.equal(status.healthy, false);
      assert.ok(status.lastFailureError);
    } finally {
      updateBackupSettings({ dir: backupDir });
    }
    const recovered = await performBackup('manual');
    assert.equal(recovered.status, 'success');
    assert.equal(getBackupStatus().healthy, true);
  });

  it('rotation keeps only N backups and marks pruned rows', async () => {
    updateBackupSettings({ retention: 5 });
    for (let i = 0; i < 7; i++) {
      const r = await performBackup('manual');
      assert.equal(r.status, 'success');
    }
    const live = listBackups(100).filter((b) => b.status === 'success' && b.fileExists);
    assert.ok(live.length <= 5, `expected <=5 live backups, got ${live.length}`);
    assert.ok(listBackups(100).some((b) => b.prunedAt));
    updateBackupSettings({ retention: 100 });
  });

  it('settings validation: unwritable folder refused with clear error', () => {
    const blocker = path.join(backupDir, 'blocker2');
    fs.writeFileSync(blocker, 'x');
    assert.throws(
      () => updateBackupSettings({ dir: path.join(blocker, 'sub') }),
      /not writable/
    );
    const s = updateBackupSettings({ intervalMinutes: 99 });
    assert.equal(s.intervalMinutes, 5, 'interval clamps to 5 minutes max');
    updateBackupSettings({ intervalMinutes: 2 });
  });

  it('API: admin backup-now/status/download/restore; teacher status only; student blocked', async () => {
    const admin = await seedUser({ role: 'admin' });
    const { agent: adminAgent } = await loginAgent(app, admin.rollNo, admin.password);

    const now = await adminAgent.post('/api/admin/backup/now').send({});
    assert.equal(now.status, 200, JSON.stringify(now.body));
    assert.equal(now.body.ok, true);
    const filename = now.body.record.filename as string;

    const list = await adminAgent.get('/api/admin/backup');
    assert.equal(list.status, 200);
    assert.ok(list.body.history.length >= 1);
    assert.ok(list.body.backup.lastBackupAgeSeconds !== null);

    const download = await adminAgent.get(`/api/admin/backup/download/${filename}`);
    assert.equal(download.status, 200);

    const noConfirm = await adminAgent.post('/api/admin/backup/restore').send({ filename });
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.body.code, 'CONFIRM_REQUIRED');

    const restored = await adminAgent.post('/api/admin/backup/restore')
      .send({ filename, confirm: true });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.ok(restored.body.safetyBackup);

    const teacher = await seedUser({ role: 'teacher' });
    const { agent: teacherAgent } = await loginAgent(app, teacher.rollNo, teacher.password);
    const tStatus = await teacherAgent.get('/api/backup/status');
    assert.equal(tStatus.status, 200);
    assert.ok('lastBackupAgeSeconds' in tStatus.body.backup);
    assert.equal((await teacherAgent.post('/api/admin/backup/now').send({})).status, 403);

    const student = await seedUser();
    const { agent: studentAgent } = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentAgent.get('/api/backup/status')).status, 403);
    assert.equal((await request(app).get('/api/backup/status')).status, 401);

    const health = await request(app).get('/api/health');
    assert.equal(health.status, 200);
    assert.ok(health.body.backup, 'health carries backup age');
    assert.ok(health.body.backup.lastBackupAgeSeconds !== null);
  });
});
