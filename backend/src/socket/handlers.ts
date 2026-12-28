import { Server } from 'socket.io';
import type { Socket } from 'socket.io';
import db from '../db/database';
import { ACCESS_COOKIE, readCookie, verifyAccessToken } from '../services/tokens';
import { SOCKET_EVENTS, VIOLATION_TYPES } from '../lib/socketEvents';
import { getNextQuestion, nextLevelAfterAnswer } from '../services/adaptiveEngine';
import {
  bindSessionDevice,
  claimLease,
  ensureServedQuestion,
  refreshLease,
  examControlState,
  isDuplicateViolation,
  missingDifficultyLevels,
  setServedQuestion,
  shortenLeaseOnDisconnect,
} from '../services/examGuard';
import { logAudit } from '../services/audit';
import { expireSessionIfNeeded } from '../services/examTiming';
import { applyScoreDelta, pointsForAnswer } from '../services/scoring';
import { canManageExam } from '../services/examAccess';
import { parseTimestamp } from '../services/examTiming';
import { isExamNetworkAllowed } from '../middleware/examNetwork';
import { isLabWorkstationHeaders } from '../middleware/labWorkstation';
import { normalizeIp } from '../utils/cidr';
import { checkSeatGate, moveSeatAssignment } from '../services/seating';
import {
  allPresence,
  isLaunchedNotStarted,
  launchStateForStudent,
  launchStatus,
  recordLaunchAck,
  registerPresence,
  unregisterPresence,
  updatePresenceExam,
} from '../services/launch';
import { launchBatchConfig, queueCloseForExam, queueLaunchForExam } from '../services/agent';
import { recordAnswerLatency } from '../services/healthSimple';
import {
  SEB_REQUIRED_MESSAGE,
  sebGateForExam,
  sebProofFromHeaders,
  type SebProof,
} from '../services/seb';
import { triggerBackup } from '../services/backup';
import { isEligibleStudent } from '../services/examGuard';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  isDeviceEnforcementActive,
  touchDevice,
} from '../services/deviceIdentity';

interface SocketUser {
  id: string;
  role: 'admin' | 'teacher' | 'student';
  name: string;
  rollNo: string;
  systemNo: number;
}

interface ConnectedStudent {
  userId: string;
  sessionId: string;
  examId: string;
  systemNo: number;
  name: string;
  rollNo: string;
}

const connectedStudents = new Map<string, ConnectedStudent>();

const CONTROL_ACTIONS = new Set(['launch', 'start', 'pause', 'resume', 'stop', 'force_submit']);

function socketUser(socket: { data: Record<string, unknown> }): SocketUser {
  return socket.data.user as SocketUser;
}

function forbid(socket: { emit: (event: string, payload: unknown) => void }, code = 'FORBIDDEN'): void {
  socket.emit('auth:error', { code });
}

function handshakeUserAgent(socket: Socket): string | null {
  const value = socket.handshake.headers['user-agent'];
  return typeof value === 'string' ? value.slice(0, 300) : null;
}

/**
 * Phase 5 SEB proof captured at handshake: SEB adds Config Key headers to
 * HTTP requests (polling handshake), and the student app forwards the SEB
 * JavaScript API proof in handshake auth (websocket cannot set headers).
 * Verified per exam at join/answer time against that exam's accepted keys.
 */
function handshakeSebProof(socket: Socket): SebProof {
  const headers = socket.handshake.headers as Record<string, string | string[] | undefined>;
  const host = typeof headers.host === 'string' ? headers.host : null;
  const requestUrl = host ? `http://${host}${socket.handshake.url || '/'}` : null;
  const proof = sebProofFromHeaders(headers, requestUrl);
  const auth = (socket.handshake.auth || {}) as Record<string, unknown>;
  if (!proof.pageUrl && typeof auth.sebPageUrl === 'string') proof.pageUrl = auth.sebPageUrl;
  if (!proof.pageConfigKeyHash && typeof auth.sebConfigKeyHash === 'string') {
    proof.pageConfigKeyHash = auth.sebConfigKeyHash;
  }
  return proof;
}

function sebSocketBlocked(socket: Socket, examId: string): boolean {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
  if (!exam) return false;
  const gate = sebGateForExam(exam, handshakeSebProof(socket));
  if (gate.allowed) return false;
  logAudit({
    eventType: 'DEVICE_AUTH_FAILED',
    actorId: socketUser(socket).id,
    actorRole: 'student',
    targetUserId: null,
    ip: normalizeIp(socket.handshake.address || '') || null,
    userAgent: handshakeUserAgent(socket),
    metadata: { examId, action: 'seb_required_blocked', channel: 'socket' },
  });
  socket.emit('session:error', { code: 'SEB_REQUIRED', message: SEB_REQUIRED_MESSAGE });
  return true;
}

/**
 * Socket-side student LAN gate. Mirrors the REST gate and re-evaluates the
 * effective policy on every examination event, so a policy change cannot be
 * bypassed by an already-open socket. Staff are never restricted.
 */
function guardStudentNetwork(socket: Socket, event: string): boolean {
  const user = socketUser(socket);
  if (user.role !== 'student') return true;

  const ip = normalizeIp(socket.handshake.address || '');
  if (!isExamNetworkAllowed(ip)) {
    logAudit({
      eventType: 'EXAM_NETWORK_DENIED',
      actorId: user.id,
      actorRole: 'student',
      targetUserId: null,
      ip: ip || null,
      userAgent: handshakeUserAgent(socket),
      metadata: { channel: 'socket', event },
    });

    socket.emit('auth:error', { code: 'EXAM_UNAUTHORIZED_NETWORK' });
    return false;
  }

  // Workstation gate: a phone or tablet cannot sit an examination even when it
  // reaches the laboratory network. Mirrors the REST gate.
  if (!isLabWorkstationHeaders(socket.handshake.headers as Record<string, string | string[] | undefined>)) {
    logAudit({
      eventType: 'EXAM_WORKSTATION_DENIED',
      actorId: user.id,
      actorRole: 'student',
      targetUserId: null,
      ip: ip || null,
      userAgent: handshakeUserAgent(socket),
      metadata: { channel: 'socket', event, reason: 'MOBILE_OR_TABLET' },
    });

    socket.emit('auth:error', { code: 'EXAM_WORKSTATION_REQUIRED' });
    return false;
  }

  // Device approval is an additional check on top of the LAN policy. The
  // credential was verified at handshake; the current status is re-read on each
  // event so revocation takes effect without waiting for a new connection.
  if (isDeviceEnforcementActive()) {
    const deviceDbId = typeof socket.data.deviceDbId === 'string' ? socket.data.deviceDbId : '';
    const device = deviceDbId
      ? (db.prepare('SELECT status FROM lab_devices WHERE id = ?').get(deviceDbId) as
          | { status: string }
          | undefined)
      : undefined;

    if (!device || device.status !== 'approved') {
      logAudit({
        eventType: 'DEVICE_AUTH_FAILED',
        actorId: user.id,
        actorRole: 'student',
        targetUserId: null,
        ip: ip || null,
        userAgent: handshakeUserAgent(socket),
        metadata: { channel: 'socket', event, reason: 'device_not_approved' },
      });
      socket.emit('auth:error', { code: 'EXAM_DEVICE_UNAUTHORIZED' });
      return false;
    }
  }

  return true;
}

/** Students must never receive the answer key over the real-time channel. */
function forStudentQuestion(question: any): any {
  const options = typeof question.options === 'string' ? JSON.parse(question.options) : question.options;
  return {
    _id: question.id,
    id: question.id,
    text: question.text,
    options,
    difficulty: question.difficulty,
    topic: question.topic,
    examId: question.examId,
    points: question.points,
  };
}

export function setupSocketHandlers(io: Server): void {
  // ─── Connection authentication ────────────────────────────────────────────
  // Only the HttpOnly access cookie is accepted. Client-supplied tokens, user IDs
  // and roles are ignored entirely.
  io.use((socket, next) => {
    const token = readCookie(socket.handshake.headers.cookie, ACCESS_COOKIE);
    if (!token) {
      next(new Error('UNAUTHENTICATED'));
      return;
    }

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      next(new Error('UNAUTHENTICATED'));
      return;
    }

    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub) as any;
    if (!row) {
      next(new Error('UNAUTHENTICATED'));
      return;
    }
    if (row.status !== 'active') {
      next(new Error('ACCOUNT_INACTIVE'));
      return;
    }
    if (row.mustChangePassword && row.role !== 'student') {
      next(new Error('PASSWORD_CHANGE_REQUIRED'));
      return;
    }
    if (Number(row.tokenVersion) !== payload.tv) {
      next(new Error('SESSION_INVALIDATED'));
      return;
    }

    const session = db
      .prepare('SELECT revokedAt, expiresAt FROM auth_sessions WHERE id = ?')
      .get(payload.sid) as { revokedAt: string | null; expiresAt: number } | undefined;
    if (!session || session.revokedAt || Number(session.expiresAt) <= Date.now()) {
      next(new Error('SESSION_INVALIDATED'));
      return;
    }

    socket.data.authSessionId = payload.sid;
    socket.data.user = {
      id: row.id,
      role: row.role,
      name: row.name,
      rollNo: row.rollNo,
      systemNo: Number(row.systemNo) || 0,
    };

    // Students and teaching staff may only open a socket from an authorized
    // laboratory network: the exam paper and the supervision console both belong
    // to the lab. Administrators are exempt so infrastructure can be managed
    // remotely.
    if (row.role === 'student' || row.role === 'teacher') {
      const ip = normalizeIp(socket.handshake.address || '');
      if (!isExamNetworkAllowed(ip)) {
        logAudit({
          eventType: 'EXAM_NETWORK_DENIED',
          actorId: row.id,
          actorRole: row.role,
          targetUserId: null,
          ip: ip || null,
          userAgent: handshakeUserAgent(socket),
          metadata: { channel: 'socket', event: 'handshake' },
        });
        next(new Error('NETWORK_UNAUTHORIZED'));
        return;
      }
    }

    const hasDeviceProof = !!(socket.handshake.headers[DEVICE_ID_HEADER] || socket.handshake.auth?.deviceId);
    if ((row.role === 'student' && isDeviceEnforcementActive()) || (row.role !== 'student' && hasDeviceProof)) {
      // Browsers cannot set headers on a WebSocket handshake, so the student
      // app also sends device proof in handshake auth; headers win if present.
      authenticateDeviceCredentials(
        socket.handshake.headers[DEVICE_ID_HEADER] || socket.handshake.auth?.deviceId,
        socket.handshake.headers[DEVICE_CREDENTIAL_HEADER] || socket.handshake.auth?.deviceCredential
      )
        .then((result) => {
          if (!result.ok) {
            logAudit({
              eventType: 'DEVICE_AUTH_FAILED',
              actorId: row.id,
              actorRole: 'student',
              targetUserId: null,
              ip: normalizeIp(socket.handshake.address || '') || null,
              userAgent: handshakeUserAgent(socket),
              metadata: { channel: 'socket', event: 'handshake', reason: result.code },
            });
            next(new Error(result.code === 'DEVICE_NOT_APPROVED' ? 'DEVICE_NOT_APPROVED' : 'DEVICE_UNAUTHORIZED'));
            return;
          }

          if (row.role === 'student' && result.device.deviceRole === 'console') {
            next(new Error('EXAM_CONSOLE_DEVICE_BLOCKED'));
            return;
          }
          if (row.role !== 'student' && result.device.deviceRole === 'student') {
            next(new Error('STAFF_ON_STUDENT_PC'));
            return;
          }
          socket.data.deviceDbId = result.device.id;
          socket.data.deviceId = result.device.deviceId;
          touchDevice(result.device.id, normalizeIp(socket.handshake.address || '') || null);
          next();
        })
        .catch(() => next(new Error('DEVICE_UNAUTHORIZED')));
      return;
    }

    next();
  });

  io.on('connection', (socket) => {
    const user = socketUser(socket);

    // ─── TEACHER / ADMIN ────────────────────────────────────────────────────
    if (user.role === 'teacher' || user.role === 'admin') {
      socket.join('teachers');
      console.log('👨‍🏫 Staff socket connected');

      const sendCurrentStudents = () => {
        const current = Array.from(connectedStudents.entries()).map(([sid, data]) => ({ socketId: sid, ...data }));
        socket.emit('teacher:current_students', current);
      };
      sendCurrentStudents();

      socket.on(SOCKET_EVENTS.TEACHER_JOIN, () => {
        socket.join('teachers');
        sendCurrentStudents();
      });

      socket.on(SOCKET_EVENTS.EXAM_CONTROL, (data: any) => {
        if (user.role !== 'teacher' && user.role !== 'admin') {
          forbid(socket);
          return;
        }

        const action = typeof data?.action === 'string' ? data.action : '';
        const examId = typeof data?.examId === 'string' ? data.examId : '';
        if (!CONTROL_ACTIONS.has(action) || !examId) {
          socket.emit('control:error', { code: 'INVALID_REQUEST' });
          return;
        }

        // Every control action: only the assigned/creating teacher or admin.
        const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
        if (!exam) {
          socket.emit('control:error', { code: 'EXAM_NOT_FOUND' });
          return;
        }
        if (!canManageExam(user as any, exam)) {
          socket.emit('control:error', { code: 'TEACHER_NOT_ASSIGNED' });
          return;
        }

        const emitToExamStudents = (event: string, payload: unknown) => {
          for (const [sid, connected] of connectedStudents.entries()) {
            if (connected.examId === examId) io.to(sid).emit(event, payload);
          }
        };

        if (action === 'launch') {
          // Teacher launch command: student PCs with the waiting page open
          // go full-window with identity + exam details. No session and no
          // question exists until Start; PCs without the page open are
          // reported as not-open/offline, never assumed launched.
          if (exam.status === 'completed') {
            socket.emit('control:error', { code: 'EXAM_NOT_ACTIVE' });
            return;
          }
          if (exam.startedAt) {
            socket.emit('control:error', { code: 'EXAM_ALREADY_STARTED' });
            return;
          }
          const missingLevels = missingDifficultyLevels(examId);
          if (missingLevels.length > 0) {
            socket.emit('control:error', { code: 'EXAM_TOO_FEW_QUESTIONS', missingLevels });
            return;
          }
          // Launch also activates a draft exam (room opens, exam not started).
          db.prepare(
            `UPDATE exams SET status = 'active', launchedAt = COALESCE(launchedAt, ?), launchedBy = ? WHERE id = ?`
          ).run(new Date().toISOString(), user.id, examId);
          const launchedExam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
          // Batched + idempotent: open pages are released in small groups
          // (default 10, ~1s apart) so 70 PCs do not hit the server in the
          // same second. PCs that already acked are skipped, so a double
          // Launch click / Retry only reaches PCs not yet launched.
          const acked = new Set(
            (db.prepare('SELECT studentId FROM exam_launch_acks WHERE examId = ?').all(examId) as any[])
              .map((r) => r.studentId)
          );
          const targets = allPresence().filter(
            (entry) => isEligibleStudent(examId, entry.userId) && !acked.has(entry.userId)
          );
          const { batchSize, gapMs } = launchBatchConfig();
          let sent = 0;
          targets.forEach((entry, index) => {
            const delay = Math.floor(index / batchSize) * gapMs;
            const send = () => {
              io.to(entry.socketId).emit(
                SOCKET_EVENTS.EXAM_LAUNCH,
                launchStateForStudent(launchedExam, entry.userId, entry.deviceDbId)
              );
              io.to('teachers').emit(SOCKET_EVENTS.LAUNCH_STATUS, launchStatus(launchedExam));
            };
            if (delay === 0) send(); else setTimeout(send, delay).unref?.();
            sent += 1;
          });
          // Lab Agent PCs get a queued launch command too, so the exam
          // window opens even when the browser was closed. Acks/errors come
          // back per PC in launch status; nothing is assumed launched.
          triggerBackup('pre-exam', examId);
          const agentQueued = queueLaunchForExam(examId);
          io.to('teachers').emit(SOCKET_EVENTS.LAUNCH_STATUS, launchStatus(launchedExam));
          console.log(`🚀 Exam ${examId} launch sent to ${sent} open student page(s), queued for ${agentQueued} agent PC(s)`);
        } else if (action === 'start') {
          const missingLevels = missingDifficultyLevels(examId);
          if (missingLevels.length > 0) {
            socket.emit('control:error', { code: 'EXAM_TOO_FEW_QUESTIONS', missingLevels });
            return;
          }
          db.prepare(
            `UPDATE exams SET status='active', controlState='running', controlPausedAt=NULL,
                    startedAt = COALESCE(startedAt, ?)
              WHERE id=?`
          ).run(new Date().toISOString(), examId);
          triggerBackup('pre-exam', examId);
          io.to('students').emit(SOCKET_EVENTS.EXAM_START, { examId });
          console.log(`▶️  Exam ${examId} started`);
        } else if (action === 'pause') {
          // Persisted on the server: answers are rejected and the clock is
          // frozen until resume, even for students who reconnect.
          if (exam.controlState !== 'paused') {
            db.prepare(
              "UPDATE exams SET controlState='paused', controlPausedAt=? WHERE id=?"
            ).run(new Date().toISOString(), examId);
          }
          emitToExamStudents(SOCKET_EVENTS.EXAM_PAUSE, { examId });
        } else if (action === 'resume') {
          if (exam.controlState === 'paused') {
            const pausedAt = parseTimestamp(exam.controlPausedAt) ?? Date.now();
            const shiftMs = Math.max(0, Date.now() - pausedAt);
            const windowEnd = parseTimestamp(exam.scheduledEndAt);
            const sessions = db
              .prepare(
                "SELECT id, deadlineAt FROM exam_sessions WHERE examId = ? AND status IN ('active','under_review')"
              )
              .all(examId) as Array<{ id: string; deadlineAt: string | null }>;
            for (const row of sessions) {
              const deadline = parseTimestamp(row.deadlineAt);
              if (deadline === null) continue;
              // Pause time is given back, but never past the published window end.
              const shifted = windowEnd !== null
                ? Math.min(deadline + shiftMs, windowEnd)
                : deadline + shiftMs;
              db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(
                new Date(shifted).toISOString(),
                row.id
              );
            }
          }
          db.prepare(
            "UPDATE exams SET controlState='running', controlPausedAt=NULL WHERE id=?"
          ).run(examId);
          emitToExamStudents(SOCKET_EVENTS.EXAM_RESUME, { examId });
        } else if (action === 'stop') {
          db.prepare(
            "UPDATE exams SET status='completed', controlState='stopped', controlPausedAt=NULL WHERE id=?"
          ).run(examId);
          db.prepare(
            `UPDATE exam_sessions SET status='submitted', endTime=?, timeRemaining=0
              WHERE examId=? AND status IN ('active','under_review','pending')`
          ).run(new Date().toISOString(), examId);
          emitToExamStudents(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'stopped' });
          // Lab Agent closes the exam window and returns PCs to the desktop.
          queueCloseForExam(examId);
          triggerBackup('exam-finish', examId);
        } else if (action === 'force_submit') {
          const targetStudentId = typeof data?.targetStudentId === 'string' ? data.targetStudentId : '';
          if (!targetStudentId) {
            socket.emit('control:error', { code: 'INVALID_REQUEST' });
            return;
          }
          // Finalize on the server whether or not the student is connected.
          db.prepare(
            `UPDATE exam_sessions SET status='submitted', endTime=?, timeRemaining=0
              WHERE examId=? AND studentId=? AND status IN ('active','under_review','pending')`
          ).run(new Date().toISOString(), examId, targetStudentId);
          for (const [sid, connected] of connectedStudents.entries()) {
            if (connected.userId === targetStudentId && connected.examId === examId) {
              io.to(sid).emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'force' });
            }
          }
        }

        // Log examination control action for audit trail.
        const actorRole = user.role === 'admin' ? 'admin' : 'teacher';
        logAudit({
          eventType: 'EXAM_CONTROL',
          actorId: user.id,
          actorRole,
          targetUserId: null,
          metadata: { examId, action }
        });

        io.to('teachers').emit('teacher:control_ack', { action, success: true });
      });

      socket.on('disconnect', () => console.log('👨‍🏫 Staff socket disconnected'));
      return;
    }

    // ─── STUDENT ────────────────────────────────────────────────────────────
    if (user.role === 'student') {
      socket.join('students');
      registerPresence({
        socketId: socket.id,
        userId: user.id,
        deviceDbId: (socket.data.deviceDbId as string | undefined) ?? null,
        examId: null,
        connectedAt: Date.now(),
      });

      // Waiting/listener page announces itself. If the teacher already
      // launched, this PC gets the launch screen immediately (late join /
      // refresh / retry), still with no Start until teacher Start.
      socket.on(SOCKET_EVENTS.WAITING_JOIN, (data: any) => {
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.WAITING_JOIN)) return;
        const examId = typeof data?.examId === 'string' ? data.examId : '';
        if (!examId || !isEligibleStudent(examId, user.id)) return;
        updatePresenceExam(socket.id, examId);
        const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
        if (exam?.launchedAt && !exam.startedAt) {
          socket.emit(
            SOCKET_EVENTS.EXAM_LAUNCH,
            launchStateForStudent(exam, user.id, socket.data.deviceDbId as string | undefined)
          );
        }
        if (exam) io.to('teachers').emit(SOCKET_EVENTS.LAUNCH_STATUS, launchStatus(exam));
      });

      socket.on(SOCKET_EVENTS.LAUNCH_ACK, (data: any) => {
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.LAUNCH_ACK)) return;
        const examId = typeof data?.examId === 'string' ? data.examId : '';
        if (!examId) return;
        const ok = recordLaunchAck(
          examId,
          user.id,
          socket.data.deviceDbId as string | undefined,
          data?.fullscreen === true
        );
        if (!ok) {
          socket.emit('launch:error', { code: 'EXAM_NOT_LAUNCHED' });
          return;
        }
        socket.emit('exam:launch_ack_ok', { examId });
        const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
        if (exam) io.to('teachers').emit(SOCKET_EVENTS.LAUNCH_STATUS, launchStatus(exam));
      });

      // A student socket may never perform staff actions.
      socket.on(SOCKET_EVENTS.EXAM_CONTROL, () => forbid(socket));
      socket.on(SOCKET_EVENTS.TEACHER_JOIN, () => forbid(socket));

      socket.on(SOCKET_EVENTS.STUDENT_JOIN, (data: { sessionId?: unknown }) => {
        if (socketUser(socket).role !== 'student') {
          forbid(socket);
          return;
        }
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.STUDENT_JOIN)) return;

        const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
        if (!sessionId) {
          socket.emit('session:error', { code: 'INVALID_REQUEST' });
          return;
        }

        // Ownership is enforced in SQL: another student's session simply does not exist.
        const session = db
          .prepare('SELECT * FROM exam_sessions WHERE id = ? AND studentId = ?')
          .get(sessionId, user.id) as any;

        if (!session) {
          forbid(socket);
          return;
        }
        const joinExam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
        if (sebSocketBlocked(socket, session.examId)) return;
        if (joinExam && isLaunchedNotStarted(joinExam)) {
          // Launched screen only: no question is served before teacher Start.
          socket.emit('session:error', { code: 'EXAM_NOT_STARTED' });
          return;
        }
        if (['submitted', 'disqualified'].includes(session.status)) {
          socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'complete' });
          return;
        }
        if (session.status === 'under_review') {
          // Joining/refreshing never releases an under-review session.
          socket.emit('exam:warning', {
            message: 'Your examination is under review. Ask your teacher to release it.',
          });
          socket.emit('session:error', { code: 'SESSION_UNDER_REVIEW' });
          return;
        }

        // Joining cannot revive an expired session.
        const joinedTiming = expireSessionIfNeeded(session.id);
        if (joinedTiming?.expired) {
          socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'timeout' });
          return;
        }

        if (!session.transferApprovedAt) {
          const seat = checkSeatGate(session.examId, user.id, socket.data.deviceDbId as string | undefined);
          if (!seat.ok) {
            socket.emit('session:error', { code: seat.code, message: seat.error });
            return;
          }
        }
        const bind = bindSessionDevice(session, socket.data.deviceDbId as string | undefined);
        if (!bind.ok) {
          logAudit({
            eventType: 'DEVICE_AUTH_FAILED',
            actorId: user.id,
            actorRole: 'student',
            targetUserId: null,
            ip: normalizeIp(socket.handshake.address || '') || null,
            userAgent: handshakeUserAgent(socket),
            metadata: { channel: 'socket', event: 'join', reason: 'device_mismatch', sessionId: session.id },
          });
          io.to('teachers').emit('teacher:security_alert', {
            type: 'DEVICE_MISMATCH',
            studentId: user.id,
            studentName: user.name,
            rollNo: user.rollNo,
            sessionId: session.id,
            examId: session.examId,
            timestamp: new Date().toISOString(),
          });
          socket.emit('session:error', { code: bind.code });
          return;
        }
        if (bind.transferred) {
          if (socket.data.deviceDbId) moveSeatAssignment(session.examId, user.id, socket.data.deviceDbId as string);
          logAudit({
            eventType: 'EXAM_CONTROL',
            actorId: user.id,
            actorRole: 'student',
            targetUserId: null,
            ip: normalizeIp(socket.handshake.address || '') || null,
            userAgent: handshakeUserAgent(socket),
            metadata: { examId: session.examId, action: 'device_transfer_completed', sessionId: session.id },
          });
        }
        const oldSocketLive = !!(
          session.leaseSocketId && connectedStudents.has(session.leaseSocketId)
        );
        const lease = claimLease(session, socket.data.authSessionId as string, {
          socketId: socket.id,
          allowSocketTakeover: !oldSocketLive,
        });
        if (!lease.ok) {
          logAudit({
            eventType: 'EXAM_CONTROL',
            actorId: user.id,
            actorRole: 'student',
            targetUserId: null,
            ip: normalizeIp(socket.handshake.address || '') || null,
            userAgent: handshakeUserAgent(socket),
            metadata: { examId: session.examId, action: 'double_session_blocked', sessionId: session.id },
          });
          io.to('teachers').emit('teacher:security_alert', {
            type: 'DOUBLE_SESSION',
            studentId: user.id,
            studentName: user.name,
            rollNo: user.rollNo,
            sessionId: session.id,
            examId: session.examId,
            timestamp: new Date().toISOString(),
          });
          socket.emit('session:error', { code: lease.code });
          return;
        }

        db.prepare('UPDATE exam_sessions SET socketId=?,status=?,timeRemaining=? WHERE id=?').run(
          socket.id,
          'active',
          joinedTiming?.remainingSeconds ?? session.timeRemaining,
          session.id
        );

        connectedStudents.set(socket.id, {
          userId: user.id,
          sessionId: session.id,
          examId: session.examId,
          systemNo: user.systemNo,
          name: user.name,
          rollNo: user.rollNo,
        });

        console.log(`🎓 Student socket joined session ${session.id}`);

        io.to('teachers').emit(SOCKET_EVENTS.STUDENT_JOINED, {
          socketId: socket.id,
          userId: user.id,
          sessionId: session.id,
          systemNo: user.systemNo,
          name: user.name,
          rollNo: user.rollNo,
          currentLevel: session.currentLevel,
          score: session.score,
          violationCount: session.violationCount,
          status: session.status,
        });

        // Authoritative time snapshot for the student display.
        socket.emit(SOCKET_EVENTS.TIME_UPDATE, {
          timeRemaining: joinedTiming?.remainingSeconds ?? 0,
          remainingSeconds: joinedTiming?.remainingSeconds ?? 0,
          deadlineAt: joinedTiming?.deadlineAt ?? null,
          serverTime: new Date().toISOString(),
        });

        // Authoritative warning count: refresh must not reset it to zero.
        socket.emit('exam:violation_count', {
          violationCount: session.violationCount,
          counted: false,
        });

        if (examControlState(session.examId) === 'paused') {
          socket.emit(SOCKET_EVENTS.EXAM_PAUSE, { examId: session.examId });
        }
        const question = ensureServedQuestion(session);
        if (question) socket.emit(SOCKET_EVENTS.NEXT_QUESTION, { question: forStudentQuestion(question) });
        else socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'complete' });
      });

      socket.on(SOCKET_EVENTS.VIOLATION, (data: any) => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.VIOLATION)) return;

        const violationType = typeof data?.violationType === 'string' ? data.violationType : '';
        if (!VIOLATION_TYPES.has(violationType)) {
          socket.emit('violation:error', { code: 'INVALID_VIOLATION' });
          return;
        }
        const details = typeof data?.details === 'string' ? data.details.slice(0, 200) : undefined;
        const incidentId =
          typeof data?.incidentId === 'string' && data.incidentId.length <= 64
            ? data.incidentId
            : undefined;

        const session = db.prepare('SELECT * FROM exam_sessions WHERE id=?').get(sdata.sessionId) as any;
        if (!session || session.status !== 'active') return;
        if (sebSocketBlocked(socket, session.examId)) {
          socket.emit('answer:error', { code: 'SEB_REQUIRED' });
          return;
        }
        if (examControlState(session.examId) !== 'running') return;
        const exam = db.prepare('SELECT * FROM exams WHERE id=?').get(session.examId) as any;
        if (!exam) return;

        const timestamp = new Date().toISOString();
        // Identity fields come exclusively from the authenticated socket.
        const violation = {
          studentId: user.id,
          studentName: sdata.name,
          rollNo: sdata.rollNo,
          systemNo: sdata.systemNo,
          violationType,
          timestamp,
          details,
          incidentId,
          sessionId: sdata.sessionId,
        };

        const violations = JSON.parse(session.violations || '[]');

        // One incident = one violation/penalty, however many browser events
        // it fired. The student screen is told the server count either way.
        if (isDuplicateViolation(violations, violationType, Date.now(), incidentId)) {
          socket.emit('exam:violation_count', {
            violationCount: session.violationCount,
            counted: false,
            deduped: true,
            violationType,
          });
          return;
        }

        violations.push(violation);
        const newCount = session.violationCount + 1;
        const newScore = Math.max(0, session.score - (exam.pointDeductionPerViolation || 5));
        const newStatus = newCount >= exam.violationThreshold ? 'under_review' : session.status;

        db.prepare("UPDATE exam_sessions SET violations=?,violationCount=?,score=?,status=? WHERE id=? AND status='active'").run(
          JSON.stringify(violations),
          newCount,
          newScore,
          newStatus,
          session.id
        );

        io.to('teachers').emit(SOCKET_EVENTS.VIOLATION_ALERT, {
          ...violation,
          examId: session.examId,
          newViolationCount: newCount,
          newScore,
          status: newStatus,
        });

        logAudit({
          eventType: 'EXAM_VIOLATION_RECORDED',
          actorId: user.id,
          actorRole: 'student',
          targetUserId: null,
          ip: normalizeIp(socket.handshake.address || '') || null,
          userAgent: handshakeUserAgent(socket),
          metadata: {
            examId: session.examId,
            sessionId: session.id,
            violationType,
            violationCount: newCount,
            status: newStatus,
          },
        });

        socket.emit('exam:violation_count', {
          violationCount: newCount,
          counted: true,
          violationType,
        });

        if (newStatus === 'under_review') {
          socket.emit('exam:warning', {
            message: `⚠️ You have ${newCount} violations. Your exam is under review.`,
          });
        }

        broadcastProgress(io, sdata, {
          ...session,
          violationCount: newCount,
          score: newScore,
          status: newStatus,
        });
      });

      socket.on(SOCKET_EVENTS.ANSWER_SUBMIT, (data: any) => {
        const answerStartedAt = Date.now();
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.ANSWER_SUBMIT)) return;

        const session = db.prepare('SELECT * FROM exam_sessions WHERE id=?').get(sdata.sessionId) as any;
        if (!session || session.status !== 'active') return;
        if (sebSocketBlocked(socket, session.examId)) {
          socket.emit('answer:error', { code: 'SEB_REQUIRED' });
          return;
        }

        const control = examControlState(session.examId);
        if (control !== 'running') {
          socket.emit('answer:error', { code: control === 'paused' ? 'EXAM_PAUSED' : 'EXAM_STOPPED' });
          return;
        }

        // Answers after the server deadline are never accepted.
        const answerTiming = expireSessionIfNeeded(session.id);
        if (answerTiming?.expired) {
          socket.emit('answer:error', { code: 'EXAM_TIME_EXPIRED' });
          socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'timeout' });
          return;
        }

        const questionId = typeof data?.questionId === 'string' ? data.questionId : '';
        const answered = JSON.parse(session.answeredQuestions || '[]');
        if (answered.some((entry: any) => entry.questionId === questionId)) {
          socket.emit('answer:error', { code: 'ALREADY_ANSWERED' });
          return;
        }

        // Only the one question the server served may be answered.
        const question = ensureServedQuestion(session);
        if (!question || question.id !== questionId) {
          socket.emit('answer:error', { code: 'QUESTION_NOT_SERVED' });
          return;
        }

        const examConfig = db
          .prepare('SELECT negativeMarking, revealAnswers FROM exams WHERE id = ?')
          .get(session.examId) as { negativeMarking: number; revealAnswers: number } | undefined;

        const isCorrect = question.correctOption === Number(data?.selectedOption);
        const pointsEarned = pointsForAnswer(
          isCorrect,
          Number(question.points) || 0,
          Number(examConfig?.negativeMarking) || 0
        );

        answered.push({
          questionId,
          selectedOption: Number(data?.selectedOption),
          isCorrect,
          timeTaken: Math.max(0, Math.min(86400, Number(data?.timeTaken) || 0)),
          difficulty: question.difficulty,
          pointsEarned,
        });

        const newLevel = nextLevelAfterAnswer(session.currentLevel, isCorrect);

        const newScore = applyScoreDelta(session.score, pointsEarned);
        refreshLease(session.id, socket.data.authSessionId as string, socket.id);
        db.prepare('UPDATE exam_sessions SET answeredQuestions=?,currentLevel=?,score=? WHERE id=?').run(
          JSON.stringify(answered),
          newLevel,
          newScore,
          session.id
        );

        recordAnswerLatency(Date.now() - answerStartedAt);
        const revealAnswers = !!examConfig?.revealAnswers;
        socket.emit('exam:answer_result', {
          isCorrect,
          pointsEarned,
          revealAnswers,
          // Answer key only when the teacher enabled reveal (practice mode).
          ...(revealAnswers
            ? { correctOption: question.correctOption, explanation: question.explanation }
            : {}),
          newLevel,
          newScore,
        });

        const answeredIds = answered.map((entry: any) => entry.questionId);
        const nextQ = getNextQuestion(session.examId, newLevel, answeredIds);
        setServedQuestion(session.id, nextQ ? nextQ.id : null);
        if (nextQ) {
          setTimeout(() => socket.emit(SOCKET_EVENTS.NEXT_QUESTION, { question: forStudentQuestion(nextQ) }), 1500);
        } else {
          db.prepare("UPDATE exam_sessions SET status='submitted',endTime=?,timeRemaining=0 WHERE id=? AND status='active'").run(
            new Date().toISOString(),
            session.id
          );
          logAudit({
            eventType: 'EXAM_SESSION_SUBMITTED',
            actorId: user.id,
            actorRole: 'student',
            targetUserId: null,
            metadata: { examId: session.examId, sessionId: session.id, reason: 'completed' },
          });
          setTimeout(() => socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'complete' }), 1500);
        }

        broadcastProgress(io, sdata, {
          ...session,
          currentLevel: newLevel,
          score: newScore,
          answeredQuestions: JSON.stringify(answered),
        });
      });

      socket.on(SOCKET_EVENTS.HEARTBEAT, () => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.HEARTBEAT)) return;
        const session = db.prepare('SELECT * FROM exam_sessions WHERE id=?').get(sdata.sessionId) as any;
        if (!session || session.status !== 'active') return;
        if (sebSocketBlocked(socket, session.examId)) {
          socket.emit('answer:error', { code: 'SEB_REQUIRED' });
          return;
        }

        refreshLease(session.id, socket.data.authSessionId as string, socket.id);
        // A heartbeat cannot create time: it only reports the server deadline.
        const timing = expireSessionIfNeeded(session.id);
        if (!timing) return;

        if (!timing.expired) {
          db.prepare('UPDATE exam_sessions SET timeRemaining=? WHERE id=?').run(
            timing.remainingSeconds,
            session.id
          );
        }

        socket.emit(SOCKET_EVENTS.TIME_UPDATE, {
          timeRemaining: timing.remainingSeconds,
          remainingSeconds: timing.remainingSeconds,
          deadlineAt: timing.deadlineAt,
          serverTime: new Date().toISOString(),
        });

        if (timing.expired) {
          socket.emit(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, { reason: 'timeout' });
        }
      });

      socket.on(SOCKET_EVENTS.EXAM_COMPLETE, () => {
        const sdata = connectedStudents.get(socket.id);
        if (!sdata) return;
        if (!guardStudentNetwork(socket, SOCKET_EVENTS.EXAM_COMPLETE)) return;

        const session = db
          .prepare('SELECT examId, status FROM exam_sessions WHERE id = ? AND studentId = ?')
          .get(sdata.sessionId, user.id) as { examId: string; status: string } | undefined;
        if (!session) return;

        // Final-state guard: complete only ends a live attempt. A second
        // complete, or complete from under_review/disqualified/submitted,
        // must not move status or endTime.
        if (session.status !== 'active' && session.status !== 'pending') return;

        const finalized = db
          .prepare(
            "UPDATE exam_sessions SET status='submitted',endTime=?,timeRemaining=0 WHERE id=? AND status IN ('active','pending')"
          )
          .run(new Date().toISOString(), sdata.sessionId);
        if (finalized.changes === 0) return;

        logAudit({
          eventType: 'EXAM_SESSION_SUBMITTED',
          actorId: user.id,
          actorRole: 'student',
          targetUserId: null,
          metadata: { examId: session.examId, sessionId: sdata.sessionId, reason: 'student' },
        });

        io.to('teachers').emit('teacher:exam_complete', {
          studentId: user.id,
          sessionId: sdata.sessionId,
        });
      });

      socket.on('disconnect', () => {
        unregisterPresence(socket.id);
        const sdata = connectedStudents.get(socket.id);
        if (sdata) {
          shortenLeaseOnDisconnect(sdata.sessionId, socket.id);
          connectedStudents.delete(socket.id);
          io.to('teachers').emit(SOCKET_EVENTS.STUDENT_DISCONNECTED, {
            socketId: socket.id,
            userId: sdata.userId,
            name: sdata.name,
          });
        }
        console.log('🎓 Student socket disconnected');
      });
    }
  });
}

function broadcastProgress(io: Server, sdata: ConnectedStudent, session: any): void {
  const answered = JSON.parse(session.answeredQuestions || '[]');
  io.to('teachers').emit(SOCKET_EVENTS.STUDENT_PROGRESS, {
    studentId: sdata.userId,
    studentName: sdata.name,
    rollNo: sdata.rollNo,
    systemNo: sdata.systemNo,
    currentLevel: session.currentLevel,
    score: session.score,
    questionsAnswered: answered.length,
    violationCount: session.violationCount,
    examStatus: session.status,
    sessionId: sdata.sessionId,
  });
}