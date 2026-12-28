import db from '../db/database';
import { getNextQuestion } from './adaptiveEngine';

/**
 * Shared exam-security guards. REST and socket paths must use these so the
 * two channels can never disagree about what a student may do.
 *
 * Rule: the server is the boss. It remembers the one question it served to a
 * session, who holds the single-window lease, and whether the teacher has
 * paused or stopped the exam. Client claims are never trusted.
 */

export interface SessionRow {
  id: string;
  studentId: string;
  examId: string;
  currentLevel: 'easy' | 'medium' | 'hard';
  currentQuestionId: string | null;
  answeredQuestions: string;
  status: string;
  leaseAuthSessionId: string | null;
  leaseSocketId: string | null;
  leaseExpiresAt: number | null;
  [key: string]: unknown;
}

export function readSession(sessionId: string): SessionRow | undefined {
  return db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(sessionId) as
    | SessionRow
    | undefined;
}

export function answeredIds(session: { answeredQuestions?: string | null }): string[] {
  try {
    const answered = JSON.parse(session.answeredQuestions || '[]');
    return Array.isArray(answered) ? answered.map((entry: any) => entry.questionId) : [];
  } catch {
    return [];
  }
}

/**
 * Return the one question served to this session, assigning it first when the
 * session has none (new session, or a legacy session from before this column
 * existed). Refresh/reconnect therefore returns the SAME question instead of
 * a fresh random one, and answering anything else can be rejected.
 */
export function ensureServedQuestion(session: SessionRow): any | null {
  const done = new Set(answeredIds(session));

  if (session.currentQuestionId && !done.has(session.currentQuestionId)) {
    const current = db
      .prepare('SELECT * FROM questions WHERE id = ? AND examId = ?')
      .get(session.currentQuestionId, session.examId) as any;
    if (current) return { ...current, options: JSON.parse(current.options) };
  }

  const next = getNextQuestion(session.examId, session.currentLevel, [...done]);
  db.prepare('UPDATE exam_sessions SET currentQuestionId = ? WHERE id = ?').run(
    next ? next.id : null,
    session.id
  );
  session.currentQuestionId = next ? next.id : null;
  return next;
}

export function setServedQuestion(sessionId: string, questionId: string | null): void {
  db.prepare('UPDATE exam_sessions SET currentQuestionId = ? WHERE id = ?').run(questionId, sessionId);
}

/** True when the student is explicitly assigned to this exam. */
export function isEligibleStudent(examId: string, studentId: string): boolean {
  const row = db
    .prepare('SELECT 1 FROM exam_candidate_eligibilities WHERE examId = ? AND studentId = ?')
    .get(examId, studentId);
  return !!row;
}

/** Single-window lease: heartbeat (1s in the student UI) keeps it alive. */
export const LEASE_TTL_MS = 30_000;
/** After a socket drops, another login must wait this long (refresh/spare PC). */
export const LEASE_DISCONNECT_GRACE_MS = 10_000;

export type LeaseResult = { ok: true } | { ok: false; code: 'EXAM_SESSION_ACTIVE_ELSEWHERE' };

function leaseIsFresh(session: SessionRow, now = Date.now()): boolean {
  return !!session.leaseAuthSessionId && Number(session.leaseExpiresAt || 0) > now;
}

/**
 * Claim or refresh the one active window for a session.
 * - Different login while lease is fresh: blocked.
 * - Same login, different live socket: blocked (second tab/window), unless
 *   the caller proved the old socket is gone (allowSocketTakeover).
 * - No lease or expired lease: claimed. This is the crash/spare-system path.
 */
export function claimLease(
  session: SessionRow,
  authSessionId: string | null | undefined,
  options: { socketId?: string; allowSocketTakeover?: boolean } = {}
): LeaseResult {
  if (!authSessionId) return { ok: true }; // legacy callers without auth session
  const now = Date.now();
  if (leaseIsFresh(session, now)) {
    if (session.leaseAuthSessionId !== authSessionId) {
      return { ok: false, code: 'EXAM_SESSION_ACTIVE_ELSEWHERE' };
    }
    if (
      options.socketId &&
      session.leaseSocketId &&
      session.leaseSocketId !== options.socketId &&
      !options.allowSocketTakeover
    ) {
      return { ok: false, code: 'EXAM_SESSION_ACTIVE_ELSEWHERE' };
    }
  }
  const socketId = options.socketId ?? session.leaseSocketId ?? null;
  // Skip the write when the same owner already holds a fresh lease:
  // every answer was paying a WAL write just to extend its own lease.
  const alreadyMine =
    session.leaseAuthSessionId === authSessionId &&
    session.leaseSocketId === socketId &&
    Number(session.leaseExpiresAt || 0) - now > 15_000;
  if (!alreadyMine) {
    db.prepare(
      'UPDATE exam_sessions SET leaseAuthSessionId = ?, leaseSocketId = ?, leaseExpiresAt = ? WHERE id = ?'
    ).run(authSessionId, socketId, now + LEASE_TTL_MS, session.id);
    session.leaseExpiresAt = now + LEASE_TTL_MS;
  }
  session.leaseAuthSessionId = authSessionId;
  session.leaseSocketId = socketId;
  session.leaseExpiresAt = now + LEASE_TTL_MS;
  return { ok: true };
}

/** Refresh only when this login/socket already owns the lease. */
export function refreshLease(
  sessionId: string,
  authSessionId: string | null | undefined,
  socketId?: string
): void {
  if (!authSessionId) return;
  db.prepare(
    `UPDATE exam_sessions SET leaseExpiresAt = ?
      WHERE id = ? AND leaseAuthSessionId = ? AND (? IS NULL OR leaseSocketId = ?)`
  ).run(Date.now() + LEASE_TTL_MS, sessionId, authSessionId, socketId ?? null, socketId ?? null);
}

/** On socket drop, keep a short grace so refresh can reclaim, others must wait. */
export function shortenLeaseOnDisconnect(sessionId: string, socketId: string): void {
  db.prepare(
    `UPDATE exam_sessions
        SET leaseSocketId = NULL,
            leaseExpiresAt = MIN(COALESCE(leaseExpiresAt, 0), ?)
      WHERE id = ? AND leaseSocketId = ?`
  ).run(Date.now() + LEASE_DISCONNECT_GRACE_MS, sessionId, socketId);
}

export type ExamControlState = 'running' | 'paused' | 'stopped';

export function examControlState(examId: string): ExamControlState {
  const row = db.prepare('SELECT controlState FROM exams WHERE id = ?').get(examId) as
    | { controlState: string | null }
    | undefined;
  return row?.controlState === 'paused' || row?.controlState === 'stopped'
    ? row.controlState
    : 'running';
}

/**
 * Adaptive exams need at least one question at every difficulty level,
 * otherwise a correct/wrong streak walks into an empty pool. Activation
 * (REST status change and teacher socket Start) is refused below that.
 */
export function missingDifficultyLevels(examId: string): string[] {
  const rows = db
    .prepare('SELECT difficulty, COUNT(*) AS n FROM questions WHERE examId = ? GROUP BY difficulty')
    .all(examId) as Array<{ difficulty: string; n: number }>;
  const counts = new Map(rows.map((row) => [row.difficulty, Number(row.n)]));
  return ['easy', 'medium', 'hard'].filter((level) => !counts.get(level));
}

export function examQuestionCount(examId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM questions WHERE examId = ?')
    .get(examId) as { n: number };
  return Number(row.n);
}

/**
 * Violation dedupe. One physical tab switch fires blur + visibility +
 * fullscreen-exit together; counting all three sends a student straight to
 * under_review for one incident. The DevTools size check also repeats every
 * few seconds. Rules (server-side, based on stored violation timestamps):
 * - focus-loss types within 5s of the last counted violation = same incident;
 * - the same type within 10s = repeat of the same incident.
 * Anything else is a new incident and counts normally.
 */
export const FOCUS_LOSS_TYPES = new Set([
  'TAB_SWITCH',
  'WINDOW_BLUR',
  'FULLSCREEN_EXIT',
  'ALT_TAB',
  'WINDOWS_KEY',
  'CLOSE_ATTEMPT',
]);
export const VIOLATION_INCIDENT_WINDOW_MS = 5_000;
export const VIOLATION_REPEAT_WINDOW_MS = 10_000;

export function isDuplicateViolation(
  violations: Array<{ violationType?: string; timestamp?: string; incidentId?: string }>,
  violationType: string,
  now = Date.now(),
  incidentId?: string
): boolean {
  // One physical incident (e.g. one tab switch firing blur + visibility +
  // fullscreen) carries one client incidentId. Dedupe on it regardless of
  // network/server spacing: on a slow lab network those events can arrive
  // more than the time window apart and must still count once.
  if (incidentId && violations.some((v) => v.incidentId === incidentId)) return true;
  // A different incidentId is a different physical incident (e.g. Windows
  // key, then Alt+Tab a second later): the time-window fallback below must
  // not merge it into the previous one.
  if (incidentId) return false;
  const last = violations[violations.length - 1];
  if (!last?.timestamp) return false;
  const lastAt = Date.parse(last.timestamp);
  if (!Number.isFinite(lastAt)) return false;
  const age = now - lastAt;
  if (age < 0) return false;
  if (
    age <= VIOLATION_INCIDENT_WINDOW_MS &&
    FOCUS_LOSS_TYPES.has(violationType) &&
    !!last.violationType &&
    FOCUS_LOSS_TYPES.has(last.violationType)
  ) {
    return true;
  }
  if (age <= VIOLATION_REPEAT_WINDOW_MS && last.violationType === violationType) {
    return true;
  }
  return false;
}

/** Full exam maximum: every question's points, answered or not. */
export function examMaxMarks(examId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(points), 0) AS total FROM questions WHERE examId = ?')
    .get(examId) as { total: number };
  return Number(row.total) || 0;
}

/**
 * Phase 3 device binding: one student session = one lab computer.
 * - Unbound session binds to the presenting approved computer.
 * - Same computer: crash/refresh resume.
 * - Different computer: blocked (EXAM_DEVICE_MISMATCH) unless a teacher has
 *   approved a transfer, in which case the session rebinds, the old window
 *   lease is killed, and answers/deadline are untouched (spare-PC path).
 * When device enforcement is off / no device presented (legacy), no binding.
 */
export type DeviceBindResult =
  | { ok: true; transferred: boolean }
  | { ok: false; code: 'EXAM_DEVICE_MISMATCH' };

export function bindSessionDevice(session: SessionRow, deviceDbId: string | null | undefined): DeviceBindResult {
  if (!deviceDbId) return { ok: true, transferred: false };
  // Copied-credential containment: one computer cannot host two live exam
  // sessions at once. A second student presenting the same device proof
  // while the first session's lease is fresh is blocked.
  const otherLive = db
    .prepare(
      `SELECT id FROM exam_sessions
        WHERE deviceDbId = ? AND id != ? AND status = 'active'
          AND leaseExpiresAt IS NOT NULL AND leaseExpiresAt > ? LIMIT 1`
    )
    .get(deviceDbId, session.id, Date.now()) as { id: string } | undefined;
  if (otherLive) return { ok: false, code: 'EXAM_DEVICE_MISMATCH' };
  const bound = (session as any).deviceDbId as string | null | undefined;
  if (!bound) {
    db.prepare('UPDATE exam_sessions SET deviceDbId = ? WHERE id = ?').run(deviceDbId, session.id);
    (session as any).deviceDbId = deviceDbId;
    return { ok: true, transferred: false };
  }
  if (bound === deviceDbId) return { ok: true, transferred: false };
  if ((session as any).transferApprovedAt) {
    db.prepare(
      `UPDATE exam_sessions
          SET deviceDbId = ?, transferApprovedAt = NULL, transferApprovedBy = NULL,
              leaseAuthSessionId = NULL, leaseSocketId = NULL, leaseExpiresAt = NULL
        WHERE id = ?`
    ).run(deviceDbId, session.id);
    (session as any).deviceDbId = deviceDbId;
    (session as any).transferApprovedAt = null;
    session.leaseAuthSessionId = null;
    session.leaseSocketId = null;
    session.leaseExpiresAt = null;
    return { ok: true, transferred: true };
  }
  return { ok: false, code: 'EXAM_DEVICE_MISMATCH' };
}

/** Read-only check for answer/session paths: bound session, wrong computer. */
export function sessionDeviceMismatch(session: { deviceDbId?: string | null }, deviceDbId: string | null | undefined): boolean {
  return !!deviceDbId && !!session.deviceDbId && session.deviceDbId !== deviceDbId;
}
