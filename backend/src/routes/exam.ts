import { Router, Response } from 'express';
import db from '../db/database';
import { authenticate, requireStudent, requireTeacher, AuthRequest } from '../middleware/auth';
import { requireStudentExamNetwork } from '../middleware/examNetwork';
import { requireLabWorkstation } from '../middleware/labWorkstation';
import { requireStudentExamDevice } from '../middleware/deviceAuth';
import { logAudit, requestMeta } from '../services/audit';
import {
  computeSessionDeadline,
  ensureSessionDeadline,
  expireSessionIfNeeded,
} from '../services/examTiming';
import { canManageExam } from '../services/examAccess';
import { bindSessionDevice, claimLease, ensureServedQuestion, sessionDeviceMismatch, examControlState, examMaxMarks, examQuestionCount, isEligibleStudent, missingDifficultyLevels, refreshLease, setServedQuestion } from '../services/examGuard';
import { getNextQuestion, nextLevelAfterAnswer } from '../services/adaptiveEngine';
import { checkSeatGate, moveSeatAssignment } from '../services/seating';
import { isLaunchedNotStarted, launchStateForStudent, launchStatus } from '../services/launch';
import { applyScoreDelta, normalizeNegativeMarking, pointsForAnswer } from '../services/scoring';
import {
  ExamSettingsError,
  examWindowState,
  normalizeInstructions,
  normalizeScheduledAt,
  validateScheduleWindow,
} from '../services/examSettings';
import {
  SEB_REQUIRED_MESSAGE,
  absoluteRequestUrl,
  generateSebConfig,
  normalizeLockMode,
  sebGateForExam,
  sebProofFromHeaders,
} from '../services/seb';

/**
 * Phase 5 strong lock gate. When the teacher set lockMode='seb' (and did not
 * allow browser fallback), session start / question fetch / answer submit
 * require valid SEB Config Key proof — Chrome and direct API calls get a
 * clear SEB_REQUIRED error, never a question.
 */
function sebBlocked(req: AuthRequest, res: Response, exam: any): boolean {
  if (!exam || req.user!.role !== 'student') return false;
  const proof = sebProofFromHeaders(
    req.headers as Record<string, string | string[] | undefined>,
    absoluteRequestUrl(req)
  );
  const gate = sebGateForExam(exam, proof);
  if (gate.allowed) return false;
  logAudit({
    eventType: 'DEVICE_AUTH_FAILED',
    actorId: req.user!.id,
    actorRole: 'student',
    targetUserId: null,
    ...requestMeta(req),
    metadata: { examId: exam.id, action: 'seb_required_blocked', path: req.path },
  });
  res.status(403).json({ error: SEB_REQUIRED_MESSAGE, code: 'SEB_REQUIRED', lockMode: 'seb' });
  return true;
}

const router = Router();

function withId(row: any): any {
  if (!row) return row;
  if (Array.isArray(row)) return row.map(withId);
  return { ...row, _id: row.id };
}

/** Students must never receive the answer key. */
function forStudent(question: any): any {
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

function canAccessSession(user: AuthRequest['user'], session: any): boolean {
  if (!user) return false;
  if (user.role === 'teacher' || user.role === 'admin') return true;
  return session.studentId === user.id;
}

// GET /api/exam — staff only; a teacher sees only their own examinations
router.get('/', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const exams =
    req.user!.role === 'admin'
      ? db.prepare('SELECT * FROM exams ORDER BY createdAt DESC').all()
      : db
          .prepare(
            'SELECT * FROM exams WHERE createdBy = ? OR assignedTeacherId = ? ORDER BY createdAt DESC'
          )
          .all(req.user!.id, req.user!.id);
  res.json(withId(exams));
});

// POST /api/exam — staff only
router.post('/', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const { title, description, duration, violationThreshold, pointDeductionPerViolation } = req.body || {};
  if (!title || typeof title !== 'string') {
    res.status(400).json({ error: 'Title required', code: 'VALIDATION_ERROR' });
    return;
  }

  let instructions = '';
  let scheduledStartAt: string | null = null;
  let scheduledEndAt: string | null = null;
  let negativeMarking = 0;
  try {
    instructions = normalizeInstructions(req.body?.instructions);
    scheduledStartAt = normalizeScheduledAt(req.body?.scheduledStartAt, 'Scheduled start');
    scheduledEndAt = normalizeScheduledAt(req.body?.scheduledEndAt, 'Scheduled end');
    negativeMarking = normalizeNegativeMarking(req.body?.negativeMarking);
    validateScheduleWindow(scheduledStartAt, scheduledEndAt);
  } catch (error) {
    if (error instanceof ExamSettingsError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    throw error;
  }

  const id = crypto.randomUUID();
  // Auto-set assignedTeacherId from createdBy if the creator is a teacher.
  let assignedTeacherId: string | undefined;
  const creator = db.prepare('SELECT role FROM users WHERE id = ?').get(req.user!.id) as { role: string } | undefined;
  if (creator && creator.role === 'teacher') {
    assignedTeacherId = req.user!.id;
  }
  const lockMode = normalizeLockMode(req.body?.lockMode);
  const sebFallbackAllowed = lockMode === 'seb' && req.body?.sebFallbackAllowed ? 1 : 0;
  db.prepare(
    `INSERT INTO exams
       (id,title,description,duration,createdBy,assignedTeacherId,violationThreshold,pointDeductionPerViolation,
        instructions,scheduledStartAt,scheduledEndAt,negativeMarking,lockMode,sebFallbackAllowed)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    title.trim().slice(0, 200),
    typeof description === 'string' ? description.slice(0, 2000) : '',
    Math.min(86400, Math.max(60, Number(duration) || 3600)),
    req.user!.id,
    assignedTeacherId,
    Math.min(100, Math.max(1, Number(violationThreshold) || 3)),
    Math.min(100, Math.max(0, Number(pointDeductionPerViolation) || 5)),
    instructions,
    scheduledStartAt,
    scheduledEndAt,
    negativeMarking,
    lockMode,
    sebFallbackAllowed
  );

  logAudit({
    eventType: 'EXAM_CREATED',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: null,
    ...requestMeta(req),
    metadata: {
      examId: id,
      title: title.trim().slice(0, 200),
      scheduledStartAt,
      scheduledEndAt,
      negativeMarking,
      hasInstructions: instructions.length > 0,
      assignedTeacherId,
    },
  });

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(id);
  res.status(201).json(withId(exam));
});

// GET /api/exam/active/current — only an exam this account may actually sit/manage.
// A student must never learn about an active exam they are not assigned to.
router.get('/active/current', authenticate, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const user = req.user!;
  let exam: any;
  if (user.role === 'student') {
    exam = db
      .prepare(
        `SELECT e.* FROM exams e
           JOIN exam_candidate_eligibilities c ON c.examId = e.id AND c.studentId = ?
          WHERE e.status = 'active'
          ORDER BY e.scheduledStartAt IS NULL, e.scheduledStartAt, e.createdAt, e.id
          LIMIT 1`
      )
      .get(user.id);
  } else if (user.role === 'admin') {
    exam = db.prepare("SELECT * FROM exams WHERE status = 'active' ORDER BY createdAt LIMIT 1").get();
  } else {
    exam = db
      .prepare(
        `SELECT * FROM exams
          WHERE status = 'active' AND (createdBy = ? OR assignedTeacherId = ?)
          ORDER BY createdAt LIMIT 1`
      )
      .get(user.id, user.id);
  }
  res.json(exam ? withId(exam) : null);
});

// GET /api/exam/session/:sessionId — owner or staff
router.get('/session/:sessionId', authenticate, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  let session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;
  if (!session) {
    res.status(404).json({ error: 'Session not found.', code: 'NOT_FOUND' });
    return;
  }
  if (!canAccessSession(req.user, session)) {
    res.status(403).json({ error: 'You can only view your own examination session.', code: 'FORBIDDEN' });
    return;
  }

  // Reading a session also enforces the deadline, so a student who reloads after
  // time is up cannot see an active examination.
  const timing = expireSessionIfNeeded(session.id);
  if (timing?.expired) {
    session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(session.id) as any;
  }

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
  // Strong lock: an active SEB exam session serves no question to Chrome/API.
  if (session.status === 'active' && sebBlocked(req, res, exam)) return;
  const currentQuestion =
    req.user!.role === 'student' && session.status === 'active'
      ? ensureServedQuestion(session)
      : null;
  session.answeredQuestions = JSON.parse(session.answeredQuestions || '[]');
  session.violations = JSON.parse(session.violations || '[]');

  // Publish gate (server-side): once an attempt is final, a student must not
  // see score or answer breakdown until the teacher publishes results.
  // Staff always see the full record. The live score during an active
  // attempt is unaffected.
  const resultsPublished = !!exam?.resultsPublished;
  const hideResult =
    req.user!.role === 'student' &&
    ['submitted', 'under_review', 'disqualified'].includes(session.status) &&
    !resultsPublished;
  if (hideResult) {
    session.score = null;
    session.answeredQuestions = [];
    session.certificateCode = null;
  }

  res.json({
    ...withId(session),
    examId: exam ? withId(exam) : null,
    currentQuestion: currentQuestion ? forStudent(currentQuestion) : null,
    resultsPublished,
    maxMarks: exam ? examMaxMarks(exam.id) : 0,
    deadlineAt: timing?.deadlineAt ?? null,
    remainingSeconds: timing?.remainingSeconds ?? 0,
    serverTime: new Date().toISOString(),
  });
});

// POST /api/exam/session/:sessionId/answer — owning student only
router.post('/session/:sessionId/answer', authenticate, requireStudent, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const { questionId, selectedOption, timeTaken } = req.body || {};
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;

  if (!session || session.studentId !== req.user!.id) {
    res.status(403).json({ error: 'You can only answer your own examination session.', code: 'FORBIDDEN' });
    return;
  }
  if (session.status !== 'active') {
    res.status(400).json({ error: 'Session not active', code: 'INVALID_STATE' });
    return;
  }
  const answerExam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
  if (sebBlocked(req, res, answerExam)) return;

  if (sessionDeviceMismatch(session, req.device?.id)) {
    res.status(409).json({
      error: 'This examination is bound to another lab computer. Ask your teacher to approve a PC transfer.',
      code: 'EXAM_DEVICE_MISMATCH',
    });
    return;
  }
  const lease = claimLease(session, req.sessionId);
  if (!lease.ok) {
    res.status(409).json({
      error: 'This examination is already open in another window or login.',
      code: lease.code,
    });
    return;
  }

  const control = examControlState(session.examId);
  if (control !== 'running') {
    res.status(409).json({
      error: control === 'paused' ? 'The examination is paused by your teacher.' : 'The examination has been stopped.',
      code: control === 'paused' ? 'EXAM_PAUSED' : 'EXAM_STOPPED',
    });
    return;
  }

  // Server deadline is authoritative: a late answer is rejected and the session
  // is submitted in the same request, regardless of what the client claims.
  const timing = expireSessionIfNeeded(session.id);
  if (timing?.expired) {
    res.status(409).json({
      error: 'The examination time has expired. This answer was rejected.',
      code: 'EXAM_TIME_EXPIRED',
      submitted: true,
      deadlineAt: timing.deadlineAt,
      remainingSeconds: 0,
      serverTime: new Date().toISOString(),
    });
    return;
  }

  const answered = JSON.parse(session.answeredQuestions || '[]');
  if (answered.some((entry: any) => entry.questionId === questionId)) {
    res.status(409).json({ error: 'This question has already been answered.', code: 'ALREADY_ANSWERED' });
    return;
  }

  // Only the one question the server served may be answered. A question ID
  // supplied by the client is never trusted on its own.
  const question = ensureServedQuestion(session);
  if (!question || question.id !== questionId) {
    res.status(403).json({
      error: 'That is not the question served to you.',
      code: 'QUESTION_NOT_SERVED',
    });
    return;
  }

  const examConfig = db
    .prepare('SELECT negativeMarking, revealAnswers FROM exams WHERE id = ?')
    .get(session.examId) as { negativeMarking: number; revealAnswers: number } | undefined;

  const isCorrect = question.correctOption === Number(selectedOption);
  const pointsEarned = pointsForAnswer(
    isCorrect,
    Number(question.points) || 0,
    Number(examConfig?.negativeMarking) || 0
  );

  answered.push({
    questionId,
    selectedOption: Number(selectedOption),
    isCorrect,
    timeTaken: Math.max(0, Math.min(86400, Number(timeTaken) || 0)),
    difficulty: question.difficulty,
    pointsEarned,
  });

  const newLevel = nextLevelAfterAnswer(session.currentLevel, isCorrect);
  const newScore = applyScoreDelta(session.score, pointsEarned);

  db.prepare('UPDATE exam_sessions SET answeredQuestions=?,currentLevel=?,score=? WHERE id=?').run(
    JSON.stringify(answered),
    newLevel,
    newScore,
    session.id
  );

  const nextQ = getNextQuestion(
    session.examId,
    newLevel,
    answered.map((entry: any) => entry.questionId)
  );
  setServedQuestion(session.id, nextQ ? nextQ.id : null);
  const examComplete = !nextQ;

  // Answering the last available question ends the session here, exactly like the
  // socket path, so the REST client cannot keep answering a completed attempt.
  if (examComplete) {
    db.prepare("UPDATE exam_sessions SET status='submitted',endTime=?,timeRemaining=0 WHERE id=?").run(
      new Date().toISOString(),
      session.id
    );
    logAudit({
      eventType: 'EXAM_SESSION_SUBMITTED',
      actorId: req.user!.id,
      actorRole: 'student',
      targetUserId: null,
      metadata: { examId: session.examId, sessionId: session.id, reason: 'completed' },
    });
  }

  const revealAnswers = !!examConfig?.revealAnswers;
  res.json({
    isCorrect,
    pointsEarned,
    // Answer key only when the teacher enabled reveal (practice mode).
    revealAnswers,
    ...(revealAnswers
      ? { correctOption: question.correctOption, explanation: question.explanation }
      : {}),
    newLevel,
    newScore,
    nextQuestion: examComplete ? null : forStudent(nextQ),
    examComplete,
    deadlineAt: timing?.deadlineAt ?? null,
    remainingSeconds: timing?.remainingSeconds ?? 0,
    serverTime: new Date().toISOString(),
  });
});

// GET /api/exam/:examId/sessions — staff only
router.get('/:examId/sessions', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const sessions = db.prepare(
    `SELECT s.*, u.name as studentName, u.rollNo, u.systemNo FROM exam_sessions s JOIN users u ON s.studentId = u.id WHERE s.examId = ? ORDER BY s.createdAt DESC`
  ).all(req.params.examId);
  res.json(withId(sessions));
});

// PATCH /api/exam/:id/status — assigned staff only
router.patch('/:id/status', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const { status } = req.body || {};
  if (!['draft', 'active', 'completed'].includes(status)) {
    res.status(400).json({ error: 'Invalid exam status.', code: 'VALIDATION_ERROR' });
    return;
  }

  const existing = db
    .prepare('SELECT id, createdBy, assignedTeacherId, status FROM exams WHERE id = ?')
    .get(req.params.id) as
    | { id: string; createdBy: string; assignedTeacherId: string | null; status: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Not found.', code: 'NOT_FOUND' });
    return;
  }
  if (!canManageExam(req.user, existing)) {
    res.status(403).json({ error: 'You can only manage your own examinations.', code: 'FORBIDDEN' });
    return;
  }

  // An adaptive exam cannot go live without at least one question per level.
  if (status === 'active') {
    const missingLevels = missingDifficultyLevels(req.params.id);
    if (missingLevels.length > 0) {
      res.status(409).json({
        error: `Add at least one ${missingLevels.join(', ')} question before activating this examination.`,
        code: 'EXAM_TOO_FEW_QUESTIONS',
        missingLevels,
      });
      return;
    }
  }

  db.prepare(
    `UPDATE exams SET status = ?, controlState = ?, controlPausedAt = NULL WHERE id = ?`
  ).run(status, status === 'completed' ? 'stopped' : 'running', req.params.id);
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);

  logAudit({
    eventType: 'EXAM_STATUS_CHANGED',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: null,
    ...requestMeta(req),
    metadata: { examId: req.params.id, from: existing.status, to: status },
  });

  res.json(withId(exam));
});

// POST /api/exam/:id/session/start — the authenticated student only
// Enforce strict candidate eligibility AND laboratory network authorization.
// Students may only start examinations for which they have been explicitly assigned
// by an admin or the assigned teacher, and only from authorized laboratory computers.
// No automatic or implicit eligibility is granted.
router.post('/:id/session/start', authenticate, requireStudent, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }
  if (exam.status !== 'active') {
    res.status(400).json({ error: 'Exam is not active', code: 'INVALID_STATE' });
    return;
  }
  // Strong lock first: no session/timer/question outside SEB for SEB exams.
  if (sebBlocked(req, res, exam)) return;
  // Defence in depth: never create a stuck session for an empty exam.
  if (examQuestionCount(exam.id) === 0) {
    res.status(409).json({
      error: 'This examination has no questions yet. Ask your teacher.',
      code: 'EXAM_TOO_FEW_QUESTIONS',
      missingLevels: missingDifficultyLevels(exam.id),
    });
    return;
  }

  // The published window is enforced by the server, not by the interface.
  const window = examWindowState(exam);
  if (window.state === 'before') {
    res.status(409).json({
      error: 'This examination has not started yet.',
      code: 'EXAM_NOT_STARTED_YET',
      scheduledStartAt: window.startsAt,
      serverTime: new Date().toISOString(),
    });
    return;
  }
  if (window.state === 'after') {
    res.status(409).json({
      error: 'The scheduled examination window has closed.',
      code: 'EXAM_WINDOW_CLOSED',
      scheduledEndAt: window.endsAt,
      serverTime: new Date().toISOString(),
    });
    return;
  }

  // If the exam has an assignedTeacherId, only students with an explicit
  // exam_candidate_eligibilities record may start. No implicit eligibility.
  if (exam.assignedTeacherId) {
    const eligibility = db.prepare(
      'SELECT 1 FROM exam_candidate_eligibilities WHERE examId = ? AND studentId = ?'
    ).get(exam.id, req.user!.id) as { [key: string]: unknown } | undefined;
    if (!eligibility) {
      res.status(403).json({ error: 'You are not assigned to this examination.', code: 'EXAM_UNASSIGNED' });
      return;
    }
  } else {
    // If assignedTeacherId is NULL, no student may start without an explicit
    // eligibility record created by an admin or the assigned teacher.
    res.status(403).json({ error: 'Examination has no assigned teacher. Ask an admin or teacher to assign students.', code: 'EXAM_UNASSIGNED' });
    return;
  }

  let session = db.prepare('SELECT * FROM exam_sessions WHERE studentId = ? AND examId = ?').get(req.user!.id, req.params.id) as any;

  // Waiting-room gate: a NEW session (and its timer) starts only after the
  // teacher presses Start, or once the scheduled window opens. Resuming an
  // existing session is always allowed (crash/spare-system recovery).
  if (isLaunchedNotStarted(exam)) {
    // Teacher launched the room but has not pressed Start: identity screen
    // only. No session, no timer, no question — even if the schedule opened.
    res.status(409).json({
      error: 'Your teacher has not started this examination yet. Please wait.',
      code: 'EXAM_NOT_STARTED',
      serverTime: new Date().toISOString(),
    });
    return;
  }
  if (!session) {
    const scheduleOpen =
      !!exam.scheduledStartAt && Date.parse(exam.scheduledStartAt) <= Date.now();
    if (!exam.startedAt && !scheduleOpen) {
      res.status(409).json({
        error: 'Your teacher has not started this examination yet. Please wait.',
        code: 'EXAM_NOT_STARTED',
        serverTime: new Date().toISOString(),
      });
      return;
    }
  }

  if (!session) {
    const id = crypto.randomUUID();
    // The server fixes the deadline at start time; it never moves afterwards.
    const startedAt = new Date();
    // Duration, capped by the examination's scheduled end time.
    const deadlineAt = new Date(computeSessionDeadline(exam, startedAt.getTime())).toISOString();
    db.prepare(
      `INSERT INTO exam_sessions (id,studentId,examId,timeRemaining,status,startTime,deadlineAt) VALUES (?,?,?,?,?,?,?)`
    ).run(id, req.user!.id, req.params.id, exam.duration, 'active', startedAt.toISOString(), deadlineAt);
    session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(id);
  } else if (['submitted', 'disqualified'].includes(session.status)) {
    res.status(400).json({ error: 'Session already ended', code: 'INVALID_STATE' });
    return;
  } else if (session.status === 'under_review') {
    // Refresh/start can never release an under-review session. Only the
    // assigned teacher (or admin) can, through the release endpoint.
    res.status(409).json({
      error: 'Your examination is under review. Ask your teacher to release it.',
      code: 'SESSION_UNDER_REVIEW',
    });
    return;
  } else {
    const resumed = expireSessionIfNeeded(session.id);
    if (resumed?.expired) {
      res.status(409).json({
        error: 'The examination time has expired. Your answers have been submitted.',
        code: 'EXAM_TIME_EXPIRED',
        submitted: true,
        deadlineAt: resumed.deadlineAt,
        remainingSeconds: 0,
        serverTime: new Date().toISOString(),
      });
      return;
    }
    db.prepare("UPDATE exam_sessions SET status = 'active' WHERE id = ?").run(session.id);
    session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(session.id);
  }

  // Anti-proxy seating gate: assigned PC + invigilator approval, when a
  // seating plan exists. A teacher-approved transfer bypasses wrong-PC once
  // (the spare PC becomes the assigned PC below).
  if (!session.transferApprovedAt) {
    const seat = checkSeatGate(exam.id, req.user!.id, req.device?.id);
    if (!seat.ok) {
      logAudit({
        eventType: 'DEVICE_AUTH_FAILED',
        actorId: req.user!.id,
        actorRole: 'student',
        targetUserId: null,
        ...requestMeta(req),
        metadata: { examId: exam.id, action: 'seat_gate_blocked', reason: seat.code, sessionId: session.id },
      });
      res.status(409).json({ error: seat.error, code: seat.code });
      return;
    }
  }
  const bind = bindSessionDevice(session, req.device?.id);
  if (!bind.ok) {
    logAudit({
      eventType: 'DEVICE_AUTH_FAILED',
      actorId: req.user!.id,
      actorRole: 'student',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { examId: exam.id, action: 'device_mismatch_blocked', sessionId: session.id, deviceId: req.device?.deviceId ?? null },
    });
    res.status(409).json({
      error: 'This examination is bound to another lab computer. Ask your teacher to approve a PC transfer.',
      code: bind.code,
    });
    return;
  }
  if (bind.transferred) {
    if (req.device?.id) moveSeatAssignment(exam.id, req.user!.id, req.device.id);
    logAudit({
      eventType: 'EXAM_CONTROL',
      actorId: req.user!.id,
      actorRole: 'student',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { examId: exam.id, action: 'device_transfer_completed', sessionId: session.id, deviceId: req.device?.deviceId ?? null },
    });
  }
  const lease = claimLease(session, req.sessionId);
  if (!lease.ok) {
    logAudit({
      eventType: 'EXAM_CONTROL',
      actorId: req.user!.id,
      actorRole: req.user!.role,
      targetUserId: null,
      metadata: { examId: exam.id, action: 'double_session_blocked', sessionId: session.id },
    });
    res.status(409).json({
      error: 'This examination is already open in another window or login.',
      code: lease.code,
    });
    return;
  }

  // Log exam start for audit trail.
  logAudit({
    eventType: 'EXAM_CONTROL',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: null,
    metadata: { examId: exam.id, action: 'start' },
  });

  const servedQuestion = ensureServedQuestion(session);
  session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(session.id);
  const timing = ensureSessionDeadline(session.id);
  res.json({
    ...withId(session),
    currentQuestion: servedQuestion ? forStudent(servedQuestion) : null,
    deadlineAt: timing?.deadlineAt ?? null,
    remainingSeconds: timing?.remainingSeconds ?? 0,
    serverTime: new Date().toISOString(),
  });
});

// POST /api/exam/session/:sessionId/approve-transfer — assigned teacher/admin.
// Student PC failed: teacher approves, student logs in on a spare lab PC and
// the same session (answers + deadline) rebinds to that computer on start/join.
router.post('/session/:sessionId/approve-transfer', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;
  if (!session) {
    res.status(404).json({ error: 'Session not found.', code: 'NOT_FOUND' });
    return;
  }
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
  if (!exam || !canManageExam(req.user, exam)) {
    res.status(403).json({ error: 'You can only manage your own examinations.', code: 'FORBIDDEN' });
    return;
  }
  if (['submitted', 'disqualified'].includes(session.status)) {
    res.status(409).json({ error: 'Session already ended.', code: 'INVALID_STATE' });
    return;
  }
  db.prepare(
    `UPDATE exam_sessions SET transferApprovedAt = datetime('now'), transferApprovedBy = ?,
            leaseAuthSessionId = NULL, leaseSocketId = NULL, leaseExpiresAt = NULL
      WHERE id = ?`
  ).run(req.user!.id, session.id);
  logAudit({
    eventType: 'EXAM_CONTROL',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: session.studentId,
    ...requestMeta(req),
    metadata: { examId: session.examId, action: 'device_transfer_approved', sessionId: session.id },
  });
  res.json({ ok: true, transferApproved: true, sessionId: session.id });
});

// POST /api/exam/session/:sessionId/release — assigned teacher or admin only.
// The only way an under_review session becomes active again.
router.post('/session/:sessionId/release', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;
  if (!session) {
    res.status(404).json({ error: 'Session not found.', code: 'NOT_FOUND' });
    return;
  }
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
  if (!exam || !canManageExam(req.user, exam)) {
    res.status(403).json({ error: 'You can only manage your own examinations.', code: 'FORBIDDEN' });
    return;
  }
  if (session.status !== 'under_review') {
    res.status(409).json({ error: 'Session is not under review.', code: 'INVALID_STATE' });
    return;
  }
  // Release also clears the window lease so the student can rejoin cleanly
  // (for example on a spare system) after teacher approval.
  db.prepare(
    `UPDATE exam_sessions
        SET status = 'active', leaseAuthSessionId = NULL, leaseSocketId = NULL, leaseExpiresAt = NULL
      WHERE id = ? AND status = 'under_review'`
  ).run(session.id);
  logAudit({
    eventType: 'EXAM_CONTROL',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: session.studentId,
    ...requestMeta(req),
    metadata: { examId: session.examId, action: 'release_under_review', sessionId: session.id },
  });
  const updated = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(session.id);
  res.json(withId(updated));
});

// GET /api/exam/:id/launch-state — student identity + exam details for the
// launched full-window screen. Never contains questions; canStart is false
// until teacher Start (and identity approval, when seating exists).
router.get('/:id/launch-state', authenticate, requireStudent, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }
  if (exam.status !== 'active' || !isEligibleStudent(exam.id, req.user!.id)) {
    res.status(403).json({ error: 'You are not assigned to this examination.', code: 'EXAM_UNASSIGNED' });
    return;
  }
  const proof = sebProofFromHeaders(
    req.headers as Record<string, string | string[] | undefined>,
    absoluteRequestUrl(req)
  );
  res.json(launchStateForStudent(exam, req.user!.id, req.device?.id, proof));
});

// GET /api/exam/:id/seb-config — assigned teacher/admin downloads the
// per-exam .seb config (also registers its Config Key for the server check).
// The Lab Agent normally fetches this automatically at launch; this download
// is the manual/pilot path. Origin comes from how the teacher reached the
// server, so the start URL points at the real lab address.
router.get('/:id/seb-config', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }
  if (!canManageExam(req.user, exam)) {
    res.status(403).json({ error: 'You can only manage your own examinations.', code: 'FORBIDDEN' });
    return;
  }
  const host = req.headers.host;
  if (!host) {
    res.status(400).json({ error: 'Server address is not known. Open this page from the lab server address.', code: 'VALIDATION_ERROR' });
    return;
  }
  const origin = `${req.protocol}://${host}`;
  const generated = generateSebConfig({ origin, examId: exam.id });
  logAudit({
    eventType: 'EXAM_UPDATED',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: null,
    ...requestMeta(req),
    metadata: { examId: exam.id, action: 'seb_config_generated', origin },
  });
  res.setHeader('Content-Type', 'application/x-seb');
  res.setHeader('Content-Disposition', `attachment; filename="secureassess-${exam.id}.seb"`);
  res.send(generated.plist);
});

// GET /api/exam/:id/launch-status — teacher per-PC launch counts + rows:
// launched (acked) / waiting page open / not open or offline. A closed
// browser cannot be launched by the server, so it is reported, not assumed.
router.get('/:id/launch-status', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }
  if (!canManageExam(req.user, exam)) {
    res.status(403).json({ error: 'You can only manage your own examinations.', code: 'FORBIDDEN' });
    return;
  }
  res.json(launchStatus(exam));
});

// GET /api/exam/:id — authenticated; sanitized and active-only for students
router.get('/:id', authenticate, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }

  if (req.user!.role === 'student') {
    if (exam.status !== 'active' || !isEligibleStudent(exam.id, req.user!.id)) {
      res.status(403).json({ error: 'You are not assigned to this examination.', code: 'EXAM_UNASSIGNED' });
      return;
    }
    // Exam metadata only. A student never receives the question bank; the
    // server serves one question at a time through the session.
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM questions WHERE examId = ?')
      .get(req.params.id) as { n: number };
    res.json({ ...withId(exam), questions: [], questionCount: count.n });
    return;
  }

  if (!canManageExam(req.user, exam)) {
    res.status(403).json({ error: 'You can only view your own examinations.', code: 'FORBIDDEN' });
    return;
  }

  const questions = db.prepare('SELECT * FROM questions WHERE examId = ?').all(req.params.id) as any[];

  const parsedQuestions = questions.map((q) => withId({ ...q, options: JSON.parse(q.options) }));
  res.json({ ...withId(exam), questions: parsedQuestions });
});

export default router;