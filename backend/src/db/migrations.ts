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

/**
 * Phase 2B: administrator-managed network profiles. Additive only — the
 * examination tables are untouched. Profiles may narrow the environment
 * boundary (LAB_SUBNET_CIDRS) but never expand it (enforced in the service).
 */
const networkProfiles = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS network_profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      cidrs TEXT NOT NULL,
      isActive INTEGER NOT NULL DEFAULT 0,
      previousProfileId TEXT,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_network_profiles_name
      ON network_profiles(lower(name));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_network_profiles_active
      ON network_profiles(isActive) WHERE isActive = 1;
  `);
};

/**
 * Phase 2D: laboratory computer inventory. Additive only. Device credentials
 * are stored as one-way hashes and are never returned by an API.
 */
const labDevices = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lab_devices (
      id TEXT PRIMARY KEY,
      deviceId TEXT NOT NULL,
      name TEXT NOT NULL,
      labRoom TEXT NOT NULL DEFAULT '',
      assignedIp TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','revoked')),
      credentialHash TEXT NOT NULL,
      credentialVersion INTEGER NOT NULL DEFAULT 1,
      createdBy TEXT,
      approvedBy TEXT,
      approvedAt TEXT,
      revokedAt TEXT,
      lastSeenAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_lab_devices_device_id
      ON lab_devices(lower(deviceId));
  `);
};

/**
 * Phase 2E: read-only router/switch inventory and latest observation.
 * No credentials are stored: the supported probe is unauthenticated TCP
 * reachability, not an SNMP query.
 */
const networkEquipment = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS network_equipment (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('router','switch')),
      managementHost TEXT NOT NULL,
      managementPort INTEGER NOT NULL DEFAULT 161,
      vendor TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      labRoom TEXT NOT NULL DEFAULT '',
      monitoringEnabled INTEGER NOT NULL DEFAULT 1,
      observedStatus TEXT NOT NULL DEFAULT 'unknown' CHECK(observedStatus IN ('unknown','reachable','unreachable')),
      observedAt TEXT,
      lastSuccessAt TEXT,
      lastLatencyMs INTEGER,
      lastErrorCode TEXT,
      lastProbeSource TEXT,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_network_equipment_host_port
      ON network_equipment(lower(managementHost), managementPort);
  `);
};

/**
 * Phase 2F: CCTV/NVR inventory and read-only connectivity observation.
 * No credentials or stream URLs are stored; the supported probe is TCP
 * management/connectivity reachability only (no live view, snapshots, ONVIF
 * session or recording).
 */
const cctvDevices = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cctv_devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('camera','nvr','dvr')),
      vendor TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      managementHost TEXT NOT NULL,
      managementPort INTEGER NOT NULL DEFAULT 554,
      labRoom TEXT NOT NULL DEFAULT '',
      cameraLocation TEXT NOT NULL DEFAULT '',
      protocol TEXT NOT NULL DEFAULT '',
      capabilities TEXT NOT NULL DEFAULT '',
      monitoringEnabled INTEGER NOT NULL DEFAULT 1,
      observedStatus TEXT NOT NULL DEFAULT 'unknown' CHECK(observedStatus IN ('unknown','reachable','unreachable')),
      observedAt TEXT,
      lastSuccessAt TEXT,
      lastLatencyMs INTEGER,
      lastErrorCode TEXT,
      lastProbeSource TEXT,
      createdBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (createdBy) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cctv_devices_host_port
      ON cctv_devices(lower(managementHost), managementPort);
  `);
};

/**
 * Server-authoritative examination deadline. Additive: `deadlineAt` is the only
 * authority for remaining time and automatic submission. Existing active
 * sessions are backfilled from startTime + exam duration so no session can run
 * without a deadline after upgrade.
 */
const examServerDeadline = (db: Database.Database): void => {
  try {
    db.exec('ALTER TABLE exam_sessions ADD COLUMN deadlineAt TEXT');
  } catch {
    // Column already exists.
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_exam_sessions_deadline
      ON exam_sessions(status, deadlineAt);
  `);

  const rows = db
    .prepare(
      `SELECT s.id, s.startTime, s.createdAt, e.duration
         FROM exam_sessions s
         JOIN exams e ON e.id = s.examId
        WHERE s.deadlineAt IS NULL AND s.status = 'active'`
    )
    .all() as Array<{
    id: string;
    startTime: string | null;
    createdAt: string | null;
    duration: number;
  }>;

  const parse = (value: string | null): number | null => {
    if (!value) return null;
    const normalized = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
    const ms = Date.parse(normalized);
    return Number.isFinite(ms) ? ms : null;
  };

  for (const row of rows) {
    const duration = Number(row.duration) > 0 ? Number(row.duration) : 3600;
    const startedAt = parse(row.startTime) ?? parse(row.createdAt) ?? Date.now();
    const deadlineAt = new Date(startedAt + duration * 1000).toISOString();
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(deadlineAt, row.id);
  }
};

/**
 * Examination schedule, structured instructions and result publication state.
 * Additive only: existing examinations keep their current behaviour (no window,
 * empty instructions, results unpublished).
 */
const examSchedulingAndInstructions = (db: Database.Database): void => {
  const addColumn = (sql: string): void => {
    try {
      db.exec(sql);
    } catch {
      // Column already exists.
    }
  };

  addColumn("ALTER TABLE exams ADD COLUMN instructions TEXT NOT NULL DEFAULT ''");
  addColumn('ALTER TABLE exams ADD COLUMN scheduledStartAt TEXT');
  addColumn('ALTER TABLE exams ADD COLUMN scheduledEndAt TEXT');
  addColumn('ALTER TABLE exams ADD COLUMN resultsPublished INTEGER NOT NULL DEFAULT 0');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_exams_schedule
      ON exams(scheduledStartAt, scheduledEndAt);
  `);
};

/**
 * Optional negative marking plus report indexes. Additive: existing
 * examinations keep a 0 factor, which is exactly the previous behaviour.
 */
const examNegativeMarking = (db: Database.Database): void => {
  try {
    db.exec('ALTER TABLE exams ADD COLUMN negativeMarking REAL NOT NULL DEFAULT 0');
  } catch {
    // Column already exists.
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_exam_sessions_exam_status
      ON exam_sessions(examId, status);
  `);
};

/**
 * Phase 1 exam security state. Additive only:
 * - currentQuestionId: the one question the server served to this session.
 * - leaseAuthSessionId/leaseSocketId/leaseExpiresAt: single-window lease.
 * - controlState/controlPausedAt: teacher pause/stop persisted on the server.
 * Existing rows keep working: null served question / lease are claimed on the
 * next start/join, and controlState defaults to 'running'.
 */
const examSecurityPhase1 = (db: Database.Database): void => {
  const addColumn = (sql: string): void => {
    try {
      db.exec(sql);
    } catch {
      // Column already exists.
    }
  };

  addColumn('ALTER TABLE exam_sessions ADD COLUMN currentQuestionId TEXT');
  addColumn('ALTER TABLE exam_sessions ADD COLUMN leaseAuthSessionId TEXT');
  addColumn('ALTER TABLE exam_sessions ADD COLUMN leaseSocketId TEXT');
  addColumn('ALTER TABLE exam_sessions ADD COLUMN leaseExpiresAt INTEGER');
  addColumn("ALTER TABLE exams ADD COLUMN controlState TEXT NOT NULL DEFAULT 'running'");
  addColumn('ALTER TABLE exams ADD COLUMN controlPausedAt TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_exam_sessions_lease
      ON exam_sessions(examId, studentId, leaseExpiresAt);
  `);
};

/**
 * Phase 2 waiting-room gate. Additive only:
 * - startedAt: when the teacher pressed Start (null = activated but not
 *   started; students wait, no session/timer is created).
 * Exams already active/completed under the old rules are backfilled as
 * started so a live exam is never interrupted by the upgrade.
 */
const examStartedAt = (db: Database.Database): void => {
  try {
    db.exec('ALTER TABLE exams ADD COLUMN startedAt TEXT');
  } catch {
    // Column already exists.
  }
  db.exec(
    "UPDATE exams SET startedAt = createdAt WHERE startedAt IS NULL AND status IN ('active', 'completed')"
  );
};

/**
 * Phase 2 answer-reveal setting. Additive only: revealAnswers defaults to 0
 * (NPTEL-style graded exam — correct answer/explanation are not shown during
 * the exam unless the teacher enables practice-style reveal).
 */
const examRevealAnswers = (db: Database.Database): void => {
  try {
    db.exec('ALTER TABLE exams ADD COLUMN revealAnswers INTEGER NOT NULL DEFAULT 0');
  } catch {
    // Column already exists.
  }
};

/**
 * Phase 3 lab-only lock. Additive only:
 * - lab_devices enrollment code hash/expiry, enrolledAt, lastIp (one-time
 *   browser enrollment for ~70 PCs; credential itself stays hashed).
 * - exam_sessions.deviceDbId binds one student session to one lab computer;
 *   transferApproved* records a teacher-approved move to a spare PC.
 * - lab_settings holds the device-enforcement mode (auto/on/off).
 */
const labOnlyPhase3 = (db: Database.Database): void => {
  const addColumn = (sql: string): void => {
    try { db.exec(sql); } catch { /* Column already exists. */ }
  };
  addColumn('ALTER TABLE lab_devices ADD COLUMN enrollmentCodeHash TEXT');
  addColumn('ALTER TABLE lab_devices ADD COLUMN enrollmentExpiresAt INTEGER');
  addColumn('ALTER TABLE lab_devices ADD COLUMN enrolledAt TEXT');
  addColumn('ALTER TABLE lab_devices ADD COLUMN lastIp TEXT');
  addColumn('ALTER TABLE exam_sessions ADD COLUMN deviceDbId TEXT');
  addColumn('ALTER TABLE exam_sessions ADD COLUMN transferApprovedAt TEXT');
  addColumn('ALTER TABLE exam_sessions ADD COLUMN transferApprovedBy TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS lab_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_exam_sessions_device
      ON exam_sessions(deviceDbId, status);
  `);
};

/**
 * Phase 3 anti-proxy seating. Additive only:
 * - users.photoUrl: optional invigilator ID-check photo (URL, no face recog).
 * - exam_seat_assignments: one registered student = one seat = one lab PC
 *   per exam, with invigilator identity approval before start.
 */
const antiProxySeating = (db: Database.Database): void => {
  try { db.exec('ALTER TABLE users ADD COLUMN photoUrl TEXT'); } catch { /* exists */ }
  db.exec(`
    CREATE TABLE IF NOT EXISTS exam_seat_assignments (
      id TEXT PRIMARY KEY,
      examId TEXT NOT NULL,
      studentId TEXT NOT NULL,
      deviceDbId TEXT NOT NULL,
      seatNo INTEGER NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('shuffle','roll')),
      identityApprovedAt TEXT,
      identityApprovedBy TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(examId, studentId),
      UNIQUE(examId, deviceDbId),
      UNIQUE(examId, seatNo)
    );
    CREATE INDEX IF NOT EXISTS idx_seat_assignments_exam
      ON exam_seat_assignments(examId, seatNo);
  `);
};

/**
 * Master student registry (one-time setup). Additive only:
 * - users.classYear/section: many sections share one lab by timetable.
 * - exams.timetableSlot: optional slot label chosen at exam setup.
 */
const studentRegistry = (db: Database.Database): void => {
  const add = (sql: string) => { try { db.exec(sql); } catch { /* exists */ } };
  add("ALTER TABLE users ADD COLUMN classYear TEXT NOT NULL DEFAULT ''");
  add("ALTER TABLE users ADD COLUMN section TEXT NOT NULL DEFAULT ''");
  add('ALTER TABLE exams ADD COLUMN timetableSlot TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_users_section
             ON users(role, classYear, section, rollNo);`);
};

/**
 * Device role: the lab server PC is the console (admin/teacher only, no
 * student exam); enrolled student PCs are student-only. Seating excludes
 * console devices.
 */
const deviceRole = (db: Database.Database): void => {
  try {
    db.exec("ALTER TABLE lab_devices ADD COLUMN deviceRole TEXT NOT NULL DEFAULT 'student'");
  } catch { /* exists */ }
};

/**
 * Teacher launch command. Additive only:
 * - exams.launchedAt/launchedBy: teacher pressed "Launch exam" — student PCs
 *   with the waiting page open go full-window with identity + exam details,
 *   but no session/question exists until teacher presses Start.
 * - exam_launch_acks: one row per student who acknowledged the launch screen
 *   (teacher sees launched / waiting-page-open / offline per PC).
 */
const examLaunch = (db: Database.Database): void => {
  const add = (sql: string) => { try { db.exec(sql); } catch { /* exists */ } };
  add('ALTER TABLE exams ADD COLUMN launchedAt TEXT');
  add('ALTER TABLE exams ADD COLUMN launchedBy TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS exam_launch_acks (
      examId TEXT NOT NULL,
      studentId TEXT NOT NULL,
      deviceDbId TEXT,
      fullscreen INTEGER NOT NULL DEFAULT 0,
      ackAt TEXT NOT NULL DEFAULT (datetime('now')),
      updatedAt TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (examId, studentId)
    );
    CREATE INDEX IF NOT EXISTS idx_launch_acks_exam ON exam_launch_acks(examId);
  `);
};

/**
 * SecureAssess Lab Agent. Additive only:
 * - lab_devices agent columns: separate agent credential hash (never the
 *   browser credential), agent version + last heartbeat.
 * - agent_commands: fixed command set queued per PC (launch/close/ping/
 *   update), nonce + expiry for replay protection, ack with error detail.
 * - device_handoffs: one-time short-lived code the agent puts in the launch
 *   URL fragment; the browser exchanges it for a fresh device credential, so
 *   a copied browser credential dies at the next launch.
 */
const labAgent = (db: Database.Database): void => {
  const add = (sql: string) => { try { db.exec(sql); } catch { /* exists */ } };
  add('ALTER TABLE lab_devices ADD COLUMN agentCredentialHash TEXT');
  add('ALTER TABLE lab_devices ADD COLUMN agentVersion TEXT');
  add('ALTER TABLE lab_devices ADD COLUMN agentLastSeenAt TEXT');
  add('ALTER TABLE lab_devices ADD COLUMN agentState TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_commands (
      id TEXT PRIMARY KEY,
      deviceDbId TEXT NOT NULL,
      examId TEXT,
      type TEXT NOT NULL CHECK(type IN ('launch','close','ping','update')),
      nonce TEXT NOT NULL UNIQUE,
      payloadJson TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending','sent','acked','failed','expired')),
      createdAt TEXT NOT NULL DEFAULT (datetime('now')),
      expiresAt INTEGER NOT NULL,
      ackAt TEXT,
      ackOk INTEGER,
      ackDetail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_agent_commands_device
      ON agent_commands(deviceDbId, status, createdAt);
    CREATE TABLE IF NOT EXISTS device_handoffs (
      id TEXT PRIMARY KEY,
      deviceDbId TEXT NOT NULL,
      examId TEXT,
      codeHash TEXT NOT NULL,
      expiresAt INTEGER NOT NULL,
      usedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_device_handoffs_device
      ON device_handoffs(deviceDbId, expiresAt);
  `);
};

/**
 * Phase 4 backup/recovery. Additive only:
 * - backup_history: every backup attempt (auto/pre-exam/manual/restore
 *   safety), success or failure, with size + integrity result. A failed
 *   backup is recorded and alerted, never silent.
 */
const backupRecovery = (db: Database.Database): void => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS backup_history (
      id TEXT PRIMARY KEY,
      filename TEXT,
      trigger TEXT NOT NULL CHECK(trigger IN ('auto','pre-exam','exam-finish','manual','pre-restore','startup','drill')),
      examId TEXT,
      status TEXT NOT NULL CHECK(status IN ('success','failed')),
      sizeBytes INTEGER,
      integrity TEXT,
      error TEXT,
      prunedAt TEXT,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_backup_history_created
      ON backup_history(createdAt DESC);
  `);
};

/**
 * Results generation + certificates. Additive only:
 * - exams.passPercentage: teacher-set pass mark % (default 40).
 * - exams.resultsGeneratedAt/By: last "Generate results" stamp; generation
 *   is idempotent and recomputed from stored sessions every time.
 * Institution name/signature labels live in lab_settings (no migration).
 */
const resultsCertificates = (db: Database.Database): void => {
  const add = (sql: string) => { try { db.exec(sql); } catch { /* exists */ } };
  add('ALTER TABLE exams ADD COLUMN passPercentage REAL NOT NULL DEFAULT 40');
  add('ALTER TABLE exams ADD COLUMN resultsGeneratedAt TEXT');
  add('ALTER TABLE exams ADD COLUMN resultsGeneratedBy TEXT');
};

/**
 * Phase 5 strong lock (Safe Exam Browser). Additive only:
 * - exams.lockMode: 'browser' (Chrome kiosk via Lab Agent, default) or 'seb'
 *   (Safe Exam Browser required; server verifies the SEB Config Key hash).
 * - exams.sebFallbackAllowed: teacher explicitly allows browser fallback on
 *   PCs without SEB. Default 0 — never a silent downgrade.
 * - lab_devices.sebInstalled/sebVersion: reported by the Lab Agent heartbeat
 *   so the teacher launch panel shows SEB ready/missing per PC.
 * - seb_accepted_keys: Config Keys of configs this server generated (lab-wide
 *   examId NULL, per-exam, per-PC agent launch). Server-side only; rotating
 *   the quit password clears them. Quit password hash lives in lab_settings.
 */
const strongLockSeb = (db: Database.Database): void => {
  const add = (sql: string) => { try { db.exec(sql); } catch { /* exists */ } };
  add("ALTER TABLE exams ADD COLUMN lockMode TEXT NOT NULL DEFAULT 'browser'");
  add('ALTER TABLE exams ADD COLUMN sebFallbackAllowed INTEGER NOT NULL DEFAULT 0');
  add('ALTER TABLE lab_devices ADD COLUMN sebInstalled INTEGER');
  add('ALTER TABLE lab_devices ADD COLUMN sebVersion TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS seb_accepted_keys (
      id TEXT PRIMARY KEY,
      examId TEXT,
      configKey TEXT NOT NULL,
      origin TEXT,
      expiresAt INTEGER,
      createdAt TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_seb_accepted_keys_exam
      ON seb_accepted_keys(examId, expiresAt);
  `);
};

/**
 * Load/edge pass: launch batching. agent_commands.availableAt lets the
 * server release launch commands to student PCs in batches (default 10,
 * ~1s apart) instead of all 70 in the same second. NULL = available now.
 */
const launchBatching = (db: Database.Database): void => {
  const add = (sql: string) => { try { db.exec(sql); } catch { /* exists */ } };
  add('ALTER TABLE agent_commands ADD COLUMN availableAt INTEGER');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_agent_commands_poll
    ON agent_commands(deviceDbId, status, availableAt)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_exam_sessions_student_exam
    ON exam_sessions(studentId, examId, status)`);
};

const MIGRATIONS: Migration[] = [
  { id: '001', name: 'baseline_schema', up: baseline },
  { id: '002', name: 'identity_roles_and_account_status', up: usersIdentityRoles },
  { id: '003', name: 'auth_sessions', up: authSessions },
  { id: '004', name: 'account_activation_tokens', up: accountTokens },
  { id: '005', name: 'append_only_audit_logs', up: auditLogs },
  { id: '006', name: 'query_indexes', up: queryIndexes },
  { id: '007', name: 'exam_candidate_eligibility', up: examCandidateEligibility, down: examCandidateEligibilityDown },
  { id: '008', name: 'network_profiles', up: networkProfiles },
  { id: '009', name: 'lab_devices', up: labDevices },
  { id: '010', name: 'network_equipment', up: networkEquipment },
  { id: '011', name: 'cctv_devices', up: cctvDevices },
  { id: '012', name: 'exam_server_authoritative_deadline', up: examServerDeadline },
  { id: '013', name: 'exam_schedule_instructions_results', up: examSchedulingAndInstructions },
  { id: '014', name: 'exam_negative_marking', up: examNegativeMarking },
  { id: '015', name: 'exam_security_phase1', up: examSecurityPhase1 },
  { id: '016', name: 'exam_started_at', up: examStartedAt },
  { id: '017', name: 'exam_reveal_answers', up: examRevealAnswers },
  { id: '018', name: 'lab_only_phase3', up: labOnlyPhase3 },
  { id: '019', name: 'anti_proxy_seating', up: antiProxySeating },
  { id: '020', name: 'student_registry', up: studentRegistry },
  { id: '021', name: 'device_role', up: deviceRole },
  { id: '022', name: 'exam_launch', up: examLaunch },
  { id: '023', name: 'lab_agent', up: labAgent },
  { id: '024', name: 'backup_recovery', up: backupRecovery },
  { id: '025', name: 'results_certificates', up: resultsCertificates },
  { id: '026', name: 'strong_lock_seb', up: strongLockSeb },
  { id: '027', name: 'launch_batching', up: launchBatching },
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
