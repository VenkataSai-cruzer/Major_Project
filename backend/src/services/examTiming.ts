import db from '../db/database';
import { logAudit } from './audit';

/**
 * Server-authoritative examination timing.
 *
 * The deadline is computed and stored by the server when a session starts:
 *   deadlineAt = startTime + exam.duration
 * and it never moves. Client clocks, heartbeats, delayed requests or a closed
 * browser cannot extend it. `exam_sessions.timeRemaining` is only a display
 * cache derived from the deadline; it is never decremented by the client.
 *
 * Every read/write path that can observe a session (`start`, `answer`,
 * `GET session`, socket join/heartbeat/answer) re-derives the remaining time and
 * finalizes an expired session. A background sweeper covers sessions whose
 * client disappeared entirely, including after a server restart.
 */

export interface SessionTiming {
  deadlineAt: string;
  remainingSeconds: number;
  expired: boolean;
}

export interface ExpiredSession {
  sessionId: string;
  studentId: string;
  examId: string;
  socketId: string | null;
}

interface TimingRow {
  id: string;
  studentId: string;
  examId: string;
  status: string;
  startTime: string | null;
  createdAt: string | null;
  deadlineAt: string | null;
  socketId: string | null;
  duration: number;
  scheduledEndAt: string | null;
  controlState: string | null;
  controlPausedAt: string | null;
}

const DEFAULT_DURATION_SECONDS = 3600;

/** Parse both ISO timestamps and SQLite `datetime('now')` values as UTC. */
export function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;

  const normalized = trimmed.includes('T')
    ? trimmed
    : `${trimmed.replace(' ', 'T')}Z`;

  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function remainingSecondsFor(deadlineAt: string | null, now = Date.now()): number {
  const deadline = parseTimestamp(deadlineAt);
  if (deadline === null) return 0;
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function isDeadlineExpired(deadlineAt: string | null, now = Date.now()): boolean {
  const deadline = parseTimestamp(deadlineAt);
  return deadline !== null && now >= deadline;
}

/**
 * Start + duration, capped by the examination's published end time. This is the
 * single place that decides how long a session may run.
 */
export function computeSessionDeadline(
  exam: { duration: number; scheduledEndAt?: string | null },
  startMs: number
): number {
  const duration =
    Number(exam.duration) > 0 ? Number(exam.duration) : DEFAULT_DURATION_SECONDS;
  let deadlineMs = startMs + duration * 1000;

  const windowEnd = parseTimestamp(exam.scheduledEndAt ?? null);
  if (windowEnd !== null) deadlineMs = Math.min(deadlineMs, windowEnd);

  return deadlineMs;
}

function readTimingRow(sessionId: string): TimingRow | undefined {
  return db
    .prepare(
      `SELECT s.id, s.studentId, s.examId, s.status, s.startTime, s.createdAt,
              s.deadlineAt, s.socketId, e.duration, e.scheduledEndAt,
              e.controlState, e.controlPausedAt
         FROM exam_sessions s
         JOIN exams e ON e.id = s.examId
        WHERE s.id = ?`
    )
    .get(sessionId) as TimingRow | undefined;
}

/**
 * Return the session deadline, creating it for legacy sessions that predate the
 * column. Self-healing means an old session can never run without a deadline.
 */
export function ensureSessionDeadline(sessionId: string): SessionTiming | null {
  const row = readTimingRow(sessionId);
  if (!row) return null;

  if (parseTimestamp(row.deadlineAt) !== null) {
    // Teacher pause freezes the clock: remaining time is measured at the
    // pause instant and the session cannot expire while paused. On resume
    // the deadline is shifted by the pause length (see socket control).
    if (row.controlState === 'paused') {
      const pausedAt = parseTimestamp(row.controlPausedAt) ?? Date.now();
      return {
        deadlineAt: row.deadlineAt as string,
        remainingSeconds: remainingSecondsFor(row.deadlineAt, pausedAt),
        expired: false,
      };
    }
    return {
      deadlineAt: row.deadlineAt as string,
      remainingSeconds: remainingSecondsFor(row.deadlineAt),
      expired: isDeadlineExpired(row.deadlineAt),
    };
  }

  const startedAt =
    parseTimestamp(row.startTime) ?? parseTimestamp(row.createdAt) ?? Date.now();
  const deadlineAt = new Date(computeSessionDeadline(row, startedAt)).toISOString();

  db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(deadlineAt, sessionId);

  return {
    deadlineAt,
    remainingSeconds: remainingSecondsFor(deadlineAt),
    expired: isDeadlineExpired(deadlineAt),
  };
}

/** Mark an active session as submitted. Returns false when it was already ended. */
export function finalizeSession(sessionId: string, reason: 'timeout' | 'complete' | 'force'): boolean {
  const row = readTimingRow(sessionId);
  if (!row || row.status !== 'active') return false;

  const endedAt = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE exam_sessions
          SET status = 'submitted', endTime = ?, timeRemaining = 0
        WHERE id = ? AND status = 'active'`
    )
    .run(endedAt, sessionId);

  if (result.changes !== 1) return false;

  logAudit({
    eventType: 'EXAM_SESSION_SUBMITTED',
    actorId: null,
    actorRole: 'system',
    targetUserId: row.studentId,
    metadata: { examId: row.examId, sessionId, reason },
  });

  return true;
}

/**
 * Finalize the session if its server deadline has passed. Used by request paths
 * so a late request is rejected and the session is closed in the same call.
 */
export function expireSessionIfNeeded(sessionId: string, now = Date.now()): SessionTiming | null {
  const timing = ensureSessionDeadline(sessionId);
  if (!timing) return null;

  if (!timing.expired) return timing;

  finalizeSession(sessionId, 'timeout');
  return { ...timing, remainingSeconds: 0 };
}

/**
 * Background sweep: closes every active session whose deadline passed, including
 * sessions left behind by a disconnected client or a server restart.
 */
export function submitExpiredSessions(now = Date.now()): ExpiredSession[] {
  const rows = db
    .prepare(
      `SELECT s.id, s.studentId, s.examId, s.socketId, s.deadlineAt, s.startTime, s.createdAt,
              e.duration, e.scheduledEndAt
         FROM exam_sessions s
         JOIN exams e ON e.id = s.examId
        WHERE s.status = 'active' AND COALESCE(e.controlState, 'running') != 'paused'`
    )
    .all() as Array<{
    id: string;
    studentId: string;
    examId: string;
    socketId: string | null;
    deadlineAt: string | null;
    startTime: string | null;
    createdAt: string | null;
    duration: number;
    scheduledEndAt: string | null;
  }>;

  const expired: ExpiredSession[] = [];
  for (const row of rows) {
    let deadlineAt = row.deadlineAt;

    if (parseTimestamp(deadlineAt) === null) {
      const startedAt = parseTimestamp(row.startTime) ?? parseTimestamp(row.createdAt) ?? now;
      deadlineAt = new Date(computeSessionDeadline(row, startedAt)).toISOString();
      db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(deadlineAt, row.id);
    }

    if (!isDeadlineExpired(deadlineAt, now)) continue;

    if (finalizeSession(row.id, 'timeout')) {
      expired.push({
        sessionId: row.id,
        studentId: row.studentId,
        examId: row.examId,
        socketId: row.socketId,
      });
    }
  }

  return expired;
}

let sweeper: NodeJS.Timeout | null = null;

/**
 * Start the deadline sweeper. Runs once immediately so a restart closes sessions
 * that expired while the server was down, then every `intervalMs`.
 */
export function startExamDeadlineSweeper(
  onExpired?: (sessions: ExpiredSession[]) => void,
  intervalMs = 10000
): void {
  if (sweeper) return;

  const report = (sessions: ExpiredSession[]): void => {
    if (sessions.length === 0) return;
    try {
      onExpired?.(sessions);
    } catch (error) {
      console.error('Deadline notification failed:', error instanceof Error ? error.message : 'unknown');
    }
  };

  report(submitExpiredSessions());

  sweeper = setInterval(() => {
    try {
      report(submitExpiredSessions());
    } catch (error) {
      console.error('Deadline sweep failed:', error instanceof Error ? error.message : 'unknown');
    }
  }, intervalMs);

  sweeper.unref?.();
  console.log(`⏱️  Examination deadline enforcement: sweep every ${Math.round(intervalMs / 1000)}s`);
}

export function stopExamDeadlineSweeper(): void {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}
