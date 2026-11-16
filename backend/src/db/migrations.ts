import type Database from 'better-sqlite3';

interface Migration {
  id: string;
  name: string;
  up: (db: Database.Database) => void;
  down?: (db: Database.Database) => void;
}

/**
 * Baseline schema as it existed before Phase 1. `IF NOT EXISTS` makes this safe for
 * both fresh databases and databases created by the previous code.
 */
const baseline = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      rollNo TEXT NOT NULL UNIQUE,
      systemNo INTEGER DEFAULT 0,
      role TEXT NOT NULL CHECK(role IN ('teacher','student')),
      passwordHash TEXT NOT NULL,
      createdAt TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exams (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      duration INTEGER DEFAULT 3600,
      createdBy TEXT NOT NULL,
      status TEXT DEFAULT 'draft' CHECK(status IN ('draft','active','completed')),
      violationThreshold INTEGER DEFAULT 3,
      pointDeductionPerViolation INTEGER DEFAULT 5,
      createdAt TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      options TEXT NOT NULL,
      correctOption INTEGER NOT NULL,
      difficulty TEXT NOT NULL CHECK(difficulty IN ('easy','medium','hard')),
      topic TEXT DEFAULT 'General',
      examId TEXT NOT NULL,
      points INTEGER DEFAULT 10,
      explanation TEXT DEFAULT '',
      createdAt TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (examId) REFERENCES exams(id)
    );

    CREATE TABLE IF NOT EXISTS exam_sessions (
      id TEXT PRIMARY KEY,
      studentId TEXT NOT NULL,
      examId TEXT NOT NULL,
      currentLevel TEXT DEFAULT 'easy',
      score INTEGER DEFAULT 0,
      answeredQuestions TEXT DEFAULT '[]',
      violations TEXT DEFAULT '[]',
      violationCount INTEGER DEFAULT 0,
      status TEXT DEFAULT 'pending',
      startTime TEXT,
      endTime TEXT,
      timeRemaining INTEGER DEFAULT 3600,
      socketId TEXT,
      certificateCode TEXT,
      createdAt TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (studentId) REFERENCES users(id),
      FOREIGN KEY (examId) REFERENCES exams(id)
    );
  `);
};

/**
 * Rebuild `users` to add the administrator role, account lifecycle status,
 * email/department, password-activation flag and token version.
 * All existing accounts are preserved and remain active; nobody is promoted.
 */
const usersIdentityRoles = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE users_new (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      rollNo TEXT NOT NULL,
      email TEXT,
      department TEXT NOT NULL DEFAULT '',
      systemNo INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL CHECK(role IN ('admin','teacher','student')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('pending','active','rejected','suspended')),
      passwordHash TEXT,
      mustChangePassword INTEGER NOT NULL DEFAULT 0,
      tokenVersion INTEGER NOT NULL DEFAULT 0,
      lastLoginAt TEXT,
      createdBy TEXT,
      approvedBy TEXT,
      approvedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );

    INSERT INTO users_new
      (id, name, rollNo, systemNo, role, status, passwordHash, createdAt, updatedAt)
    SELECT
      id,
      name,
      upper(trim(rollNo)),
      COALESCE(systemNo, 0),
      CASE WHEN role IN ('teacher','student') THEN role ELSE 'student' END,
      'active',
      passwordHash,
      COALESCE(createdAt, datetime('now')),
      datetime('now')
    FROM users;

    DROP TABLE users;
    ALTER TABLE users_new RENAME TO users;
  `);

  // Case-insensitive roll number uniqueness. Pre-check legacy duplicates and fall
  // back to a non-unique index rather than failing the migration on dirty data.
  const duplicateRoll = db
    .prepare('SELECT upper(trim(rollNo)) AS r, COUNT(*) AS c FROM users GROUP BY r HAVING c > 1 LIMIT 1')
    .get() as { r: string; c: number } | undefined;
  if (duplicateRoll) {
    console.warn(
      `⚠️  Legacy duplicate roll number "${duplicateRoll.r}" found. Enforcing uniqueness in application code only.`
    );
    db.exec('CREATE INDEX idx_users_rollNo_ci ON users(upper(trim(rollNo)))');
  } else {
    db.exec('CREATE UNIQUE INDEX idx_users_rollNo_ci ON users(upper(trim(rollNo)))');
  }

  db.exec(`
    CREATE UNIQUE INDEX idx_users_email_ci
      ON users(lower(email))
      WHERE email IS NOT NULL AND trim(email) <> '';
  `);
};

const authSessions = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      refreshTokenHash TEXT NOT NULL,
      userAgent TEXT,
      ip TEXT,
      expiresAt INTEGER NOT NULL,
      revokedAt TEXT,
      lastUsedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_auth_sessions_user ON auth_sessions(userId);
    CREATE INDEX idx_auth_sessions_expires ON auth_sessions(expiresAt);
  `);
};

const accountTokens = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE account_tokens (
      id TEXT PRIMARY KEY,
      userId TEXT NOT NULL,
      tokenHash TEXT NOT NULL UNIQUE,
      purpose TEXT NOT NULL CHECK(purpose IN ('invite','password_reset')),
      expiresAt INTEGER NOT NULL,
      usedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      createdBy TEXT,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX idx_account_tokens_user ON account_tokens(userId, purpose);
    CREATE INDEX idx_account_tokens_expires ON account_tokens(expiresAt);
  `);
};

const auditLogs = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY,
      eventType TEXT NOT NULL,
      actorId TEXT,
      actorRole TEXT,
      targetUserId TEXT,
      ip TEXT,
      userAgent TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX idx_audit_logs_createdAt ON audit_logs(createdAt);
    CREATE INDEX idx_audit_logs_eventType ON audit_logs(eventType);
    CREATE INDEX idx_audit_logs_target ON audit_logs(targetUserId);

    CREATE TRIGGER trg_audit_logs_no_update
      BEFORE UPDATE ON audit_logs
      BEGIN SELECT RAISE(ABORT, 'audit_logs are append-only'); END;

    CREATE TRIGGER trg_audit_logs_no_delete
      BEFORE DELETE ON audit_logs
      BEGIN SELECT RAISE(ABORT, 'audit_logs are append-only'); END;
  `);
};

const queryIndexes = (db: Database.Database): void => {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_exam_sessions_student ON exam_sessions(studentId);
    CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam ON exam_sessions(examId);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
    CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
  `);
};

const examCandidateEligibility = (db: Database.Database): void => {
  // Add assignedTeacherId column to exams (nullable FK to teachers).
  try {
    db.exec('ALTER TABLE exams ADD COLUMN assignedTeacherId TEXT');
  } catch {
    // Column may already exist.
  }

  // Populate assignedTeacherId from createdBy if that user is a teacher.
  const exams = db.prepare('SELECT id, createdBy FROM exams').all() as Array<{ id: string; createdBy: string }>;
  for (const row of exams) {
    const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(row.createdBy) as { id: string; role: string } | undefined;
    if (user && user.role === 'teacher') {
      db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(user.id, row.id);
    }
  }

  // Create the exam_candidate_eligibilities join table.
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

  // Create examination_controls table for audit trail.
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
};

const examCandidateEligibilityDown = (db: Database.Database): void => {
  // Best-effort removal; SQLite does not support DROP IF EXISTS robustly everywhere.
  try { db.exec('DROP TABLE IF EXISTS exam_candidate_eligibilities'); } catch {}
  try { db.exec('DROP TABLE IF EXISTS examination_controls'); } catch {}
  try { db.exec('ALTER TABLE exams DROP COLUMN assignedTeacherId'); } catch {}
};

const MIGRATIONS: Migration[] = [
  { id: '001', name: 'baseline_schema', up: baseline },
  { id: '002', name: 'identity_roles_and_account_status', up: usersIdentityRoles },
  { id: '003', name: 'auth_sessions', up: authSessions },
  { id: '004', name: 'account_activation_tokens', up: accountTokens },
  { id: '005', name: 'append_only_audit_logs', up: auditLogs },
  { id: '006', name: 'query_indexes', up: queryIndexes },
  { id: '007', name: 'exam_candidate_eligibility', up: examCandidateEligibility, down: examCandidateEligibilityDown },
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      appliedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = new Set(
    (db.prepare('SELECT id FROM schema_migrations').all() as Array<{ id: string }>).map((row) => row.id)
  );

  const pending = MIGRATIONS.filter((migration) => !applied.has(migration.id));
  if (pending.length === 0) return;

  // Table rebuilds require foreign key enforcement to be off. It is restored and
  // verified below; migrations still run in their own transactions.
  db.pragma('foreign_keys = OFF');
  try {
    for (const migration of pending) {
      const apply = db.transaction(() => {
        migration.up(db);
        db.prepare('INSERT INTO schema_migrations (id, name) VALUES (?, ?)').run(migration.id, migration.name);
      });
      apply();
      console.log(`✅ Applied migration ${migration.id} — ${migration.name}`);
    }
  } finally {
    db.pragma('foreign_keys = ON');
  }

  const violations = db.pragma('foreign_key_check') as unknown[];
  if (Array.isArray(violations) && violations.length > 0) {
    throw new Error(`Database migration left foreign key violations: ${JSON.stringify(violations).slice(0, 500)}`);
  }
}

export const APPLIED_MIGRATION_IDS = MIGRATIONS.map((migration) => migration.id);
