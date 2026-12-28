import { Router, Request, Response } from 'express';
import db from '../db/database';
import { config } from '../config/env';
import { logAudit, requestMeta } from '../services/audit';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  touchDevice,
} from '../services/deviceIdentity';
import { launchStateForStudent, recordLaunchAck } from '../services/launch';
import { sebProofFromHeaders } from '../services/seb';
import { isExamNetworkAllowed } from '../middleware/examNetwork';
import { extractClientIp } from '../utils/network';
import { createSession, signAccessToken, setAuthCookies } from '../services/tokens';
import { toSafeUser, type UserRow } from '../lib/types';

/**
 * Passwordless student lobby (Venky's exam-day flow).
 *
 * There is NO student login and NO password. The enrolled lab PC's device
 * credential + the seat assignment identify the student server-side:
 * the lobby shows that student's details and the exam, with Start OFF
 * ("Waiting for teacher to start") until the teacher presses Start and
 * the invigilator has approved identity. Only then does POST /start issue
 * a normal student session (cookies) bound to this PC/seat — every later
 * exam API/socket gate (device, seat, SEB, lease) is unchanged.
 *
 * A request without a valid enrolled-device credential, from the console
 * PC, or off the lab network gets nothing: no student name, no exam.
 */
const router = Router();

interface LobbyContext {
  device: { id: string; deviceId: string; name: string; labRoom: string };
  exam: any | null;
  studentId: string | null;
}

async function resolveLobby(req: Request, res: Response): Promise<LobbyContext | null> {
  const clientIp = extractClientIp(req, config.trustedProxies || []);
  if (!isExamNetworkAllowed(clientIp)) {
    res.status(403).json({
      error: 'Examination access is only permitted from authorized laboratory computers.',
      code: 'EXAM_UNAUTHORIZED_NETWORK',
    });
    return null;
  }
  const result = await authenticateDeviceCredentials(
    req.headers[DEVICE_ID_HEADER],
    req.headers[DEVICE_CREDENTIAL_HEADER]
  );
  if (!result.ok) {
    res.status(403).json({
      error: 'This computer is not enrolled for examinations. Call the invigilator.',
      code: result.code === 'DEVICE_NOT_APPROVED' ? 'EXAM_DEVICE_NOT_APPROVED' : 'EXAM_DEVICE_UNAUTHORIZED',
    });
    return null;
  }
  if (result.device.deviceRole === 'console') {
    res.status(403).json({
      error: 'This is the server/console computer. Students cannot write the exam here.',
      code: 'EXAM_CONSOLE_DEVICE_BLOCKED',
    });
    return null;
  }
  touchDevice(result.device.id, clientIp);
  const device = {
    id: result.device.id,
    deviceId: result.device.deviceId,
    name: result.device.name,
    labRoom: result.device.labRoom,
  };
  // Current exam for THIS pc: seat assignment on an active exam. Launched /
  // started exams first, then earliest scheduled — deterministic.
  const row = db
    .prepare(
      `SELECT a.studentId, e.* FROM exam_seat_assignments a
         JOIN exams e ON e.id = a.examId
        WHERE a.deviceDbId = ? AND e.status = 'active'
        ORDER BY (e.startedAt IS NOT NULL) DESC, (e.launchedAt IS NOT NULL) DESC,
                 e.scheduledStartAt ASC, e.createdAt ASC
        LIMIT 1`
    )
    .get(device.id) as any;
  if (!row) return { device, exam: null, studentId: null };
  const { studentId, ...exam } = row;
  return { device, exam, studentId };
}

function absoluteRequestUrl(req: Request): string {
  return `${req.protocol}://${req.headers.host}${req.originalUrl}`;
}

// GET /api/lobby — who sits at this PC, which exam, may Start be enabled?
router.get('/', async (req: Request, res: Response): Promise<void> => {
  const ctx = await resolveLobby(req, res);
  if (!ctx) return;
  if (!ctx.exam || !ctx.studentId) {
    res.json({
      state: 'unassigned',
      device: ctx.device,
      message: 'Waiting for seat assignment. Please call the invigilator.',
    });
    return;
  }
  const proof = sebProofFromHeaders(
    req.headers as Record<string, string | string[] | undefined>,
    absoluteRequestUrl(req)
  );
  const state = launchStateForStudent(ctx.exam, ctx.studentId, ctx.device.id, proof);
  // Lobby poll = this PC received the launch: teacher panel counts it.
  if (state.launched) recordLaunchAck(ctx.exam.id, ctx.studentId, ctx.device.id, false);
  res.json({
    state: state.canStart ? 'ready' : 'waiting',
    device: ctx.device,
    ...state,
    message: state.canStart
      ? 'Your teacher has started the exam. Press Start when the invigilator tells you.'
      : !state.started
        ? 'Waiting for teacher to start'
        : !state.identityApproved
          ? 'Waiting for invigilator identity check. Show your ID card.'
          : 'Waiting for teacher to start',
  });
});

// POST /api/lobby/start — issue the student session for this PC/seat only.
// Gates (all server-side): enrolled device, seat assignment on this PC,
// teacher Start, invigilator identity approval, SEB proof when required,
// student account active. No password is asked or accepted.
router.post('/start', async (req: Request, res: Response): Promise<void> => {
  const ctx = await resolveLobby(req, res);
  if (!ctx) return;
  if (!ctx.exam || !ctx.studentId) {
    res.status(409).json({
      error: 'No seat is assigned to this computer yet. Please call the invigilator.',
      code: 'SEAT_NOT_ASSIGNED',
    });
    return;
  }
  const proof = sebProofFromHeaders(
    req.headers as Record<string, string | string[] | undefined>,
    absoluteRequestUrl(req)
  );
  const state = launchStateForStudent(ctx.exam, ctx.studentId, ctx.device.id, proof);
  if (!state.started) {
    res.status(409).json({ error: 'Waiting for teacher to start', code: 'EXAM_NOT_STARTED' });
    return;
  }
  if (!state.identityApproved) {
    res.status(409).json({
      error: 'Waiting for invigilator identity check. Show your ID card.',
      code: 'IDENTITY_NOT_APPROVED',
    });
    return;
  }
  if (state.sebRequired && !state.sebVerified && !state.sebFallbackAllowed) {
    res.status(403).json({
      error: 'This exam needs Safe Exam Browser. Please call the invigilator.',
      code: 'SEB_REQUIRED',
    });
    return;
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(ctx.studentId) as UserRow | undefined;
  if (!user || user.role !== 'student' || user.status !== 'active') {
    res.status(403).json({ error: 'This seat assignment is not active. Please call the invigilator.', code: 'ACCOUNT_INACTIVE' });
    return;
  }
  const meta = requestMeta(req);
  const { sessionId, refreshToken } = createSession(user.id, meta);
  const accessToken = signAccessToken(
    { id: user.id, role: user.role, tokenVersion: Number(user.tokenVersion) },
    sessionId
  );
  setAuthCookies(res, { accessToken, refreshToken });
  logAudit({
    eventType: 'LOGIN_SUCCESS',
    actorId: user.id,
    actorRole: 'student',
    targetUserId: null,
    ...meta,
    metadata: { action: 'lobby_start', examId: ctx.exam.id, deviceId: ctx.device.deviceId, seatNo: state.student.seatNo },
  });
  res.json({ ok: true, examId: ctx.exam.id, user: { ...toSafeUser(user), mustChangePassword: false } });
});

export default router;
