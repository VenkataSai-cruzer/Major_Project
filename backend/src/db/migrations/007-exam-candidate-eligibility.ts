import type Database from 'better-sqlite3';

export function up(db: Database.Database): void {
  // ── Add assignedTeacherId to exams (nullable FK to teachers) ────────────────
  // We add the column first; existing exams keep NULL (unassigned).
  try {
    db.exec('ALTER TABLE exams ADD COLUMN assignedTeacherId TEXT');
  } catch {
    // Column may already exist in edge cases.
  }

  // Populate assignedTeacherId from createdBy if that user is a teacher.
  const rows = db.prepare('SELECT id, createdBy FROM exams').all() as Array<{ id: string; createdBy: string }>;
  for (const row of rows) {
    const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(row.createdBy) as { id: string; role: string } | undefined;
    if (user && user.role === 'teacher') {
      db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(user.id, row.id);
    }
  }

  // ── Create exam_candidate_eligibilities join table ─────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS exam_candidate_eligibilities (
      id TEXT PRIMARY KEY,
      examId TEXT NOT NULL,
      studentId TEXT NOT NULL,
      assignedAt TEXT DEFAULT (datetime('now')),
      assignedBy TEXT,
      UNIQUE (examId, studentId),
      FOREIGN KEY (examId) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (studentId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_ec_exam ON exam_candidate_eligibilities(examId);
    CREATE INDEX IF NOT EXISTS idx_ec_student ON exam_candidate_eligibilities(studentId);
  `);

  // ── Record the authenticated actor for examination-control operations ────────
  // stored in a lightweight table so the audit log can reference it.
  db.exec(`
    CREATE TABLE IF NOT EXISTS examination_controls (
      id TEXT PRIMARY KEY,
      examId TEXT NOT NULL,
      actorId TEXT NOT NULL,
      actorRole TEXT NOT NULL,
      action TEXT NOT NULL,
      timestamp TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (examId) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (actorId) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_ec_exam_actor ON examination_controls(examId, actorId);
  `);
}

export function down(db: Database.Database): void {
  // Best-effort removal; SQLite does not support DROP IF EXISTS robustly everywhere.
  try { db.exec('DROP TABLE IF EXISTS examination_controls'); } catch {}
  try { db.exec('DROP TABLE IF EXISTS exam_candidate_eligibilities'); } catch {}
  try { db.exec('ALTER TABLE exams DROP COLUMN assignedTeacherId'); } catch {}
}