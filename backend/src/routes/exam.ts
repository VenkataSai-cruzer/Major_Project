import { Router, Response } from 'express';
import db from '../db/database';
import { authenticate, requireStudent, requireTeacher, AuthRequest } from '../middleware/auth';
import { logAudit } from '../services/audit';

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

// GET /api/exam — staff only
router.get('/', authenticate, requireTeacher, (_req: AuthRequest, res: Response): void => {
  const exams = db.prepare('SELECT * FROM exams ORDER BY createdAt DESC').all();
  res.json(withId(exams));
});

// POST /api/exam — staff only
router.post('/', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const { title, description, duration, violationThreshold, pointDeductionPerViolation } = req.body || {};
  if (!title || typeof title !== 'string') {
    res.status(400).json({ error: 'Title required', code: 'VALIDATION_ERROR' });
    return;
  }
  const id = crypto.randomUUID();
  // Auto-set assignedTeacherId from createdBy if the creator is a teacher.
  let assignedTeacherId: string | undefined;
  const creator = db.prepare('SELECT role FROM users WHERE id = ?').get(req.user!.id) as { role: string } | undefined;
  if (creator && creator.role === 'teacher') {
    assignedTeacherId = req.user!.id;
  }
  db.prepare(
    `INSERT INTO exams (id,title,description,duration,createdBy,assignedTeacherId,violationThreshold,pointDeductionPerViolation) VALUES (?,?,?,?,?,?,?,?)`
  ).run(
    id,
    title.trim().slice(0, 200),
    typeof description === 'string' ? description.slice(0, 2000) : '',
    Math.min(86400, Math.max(60, Number(duration) || 3600)),
    req.user!.id,
    assignedTeacherId,
    Math.min(100, Math.max(1, Number(violationThreshold) || 3)),
    Math.min(100, Math.max(0, Number(pointDeductionPerViolation) || 5))
  );
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(id);
  res.status(201).json(withId(exam));
});

// GET /api/exam/active/current — any authenticated account
router.get('/active/current', authenticate, (_req: AuthRequest, res: Response): void => {
  const exam = db.prepare("SELECT * FROM exams WHERE status = 'active' LIMIT 1").get() as any;
  res.json(exam ? withId(exam) : null);
});

// GET /api/exam/session/:sessionId — owner or staff
router.get('/session/:sessionId', authenticate, (req: AuthRequest, res: Response): void => {
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;
  if (!session) {
    res.status(404).json({ error: 'Session not found.', code: 'NOT_FOUND' });
    return;
  }
  if (!canAccessSession(req.user, session)) {
    res.status(403).json({ error: 'You can only view your own examination session.', code: 'FORBIDDEN' });
    return;
  }

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
  session.answeredQuestions = JSON.parse(session.answeredQuestions || '[]');
  session.violations = JSON.parse(session.violations || '[]');
  res.json({ ...withId(session), examId: exam ? withId(exam) : null });
});

// POST /api/exam/session/:sessionId/answer — owning student only
router.post('/session/:sessionId/answer', authenticate, requireStudent, (req: AuthRequest, res: Response): void => {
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

  const question = db.prepare('SELECT * FROM questions WHERE id = ?').get(questionId) as any;
  if (!question || question.examId !== session.examId) {
    res.status(404).json({ error: 'Question not found for this examination.', code: 'NOT_FOUND' });
    return;
  }

  const answered = JSON.parse(session.answeredQuestions || '[]');
  if (answered.some((entry: any) => entry.questionId === questionId)) {
    res.status(409).json({ error: 'This question has already been answered.', code: 'ALREADY_ANSWERED' });
    return;
  }

  const isCorrect = question.correctOption === Number(selectedOption);
  const pointsEarned = isCorrect ? question.points : 0;

  answered.push({
    questionId,
    selectedOption: Number(selectedOption),
    isCorrect,
    timeTaken: Math.max(0, Math.min(86400, Number(timeTaken) || 0)),
    difficulty: question.difficulty,
    pointsEarned,
  });

  let newLevel = session.currentLevel;
  const newScore = session.score + pointsEarned;
  if (isCorrect) {
    if (newLevel === 'easy') newLevel = 'medium';
    else if (newLevel === 'medium') newLevel = 'hard';
  } else {
    if (newLevel === 'hard') newLevel = 'medium';
    else if (newLevel === 'medium') newLevel = 'easy';
  }

  db.prepare('UPDATE exam_sessions SET answeredQuestions=?,currentLevel=?,score=? WHERE id=?').run(
    JSON.stringify(answered),
    newLevel,
    newScore,
    session.id
  );

  const answeredIds = answered.map((entry: any) => entry.questionId);
  const nextQ = db.prepare('SELECT * FROM questions WHERE examId = ? AND difficulty = ?').all(session.examId, newLevel) as any[];

  if (!nextQ) {
    db.prepare("UPDATE exam_sessions SET status='submitted',endTime=? WHERE id=?").run(
      new Date().toISOString(),
      session.id
    );
  }

  res.json({
    isCorrect,
    pointsEarned,
    newLevel,
    newScore,
    nextQuestion: nextQ && nextQ.length > 0 ? forStudent(nextQ[0]) : null,
    examComplete: !nextQ,
  });
});

// GET /api/exam/:examId/sessions — staff only
router.get('/:examId/sessions', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const sessions = db
    .prepare(
      `SELECT s.*, u.name as studentName, u.rollNo, u.systemNo FROM exam_sessions s JOIN users u ON s.studentId = u.id WHERE s.examId = ? ORDER BY s.createdAt DESC`
    )
    .all(req.params.examId);
  res.json(withId(sessions));
});

// PATCH /api/exam/:id/status — staff only
router.patch('/:id/status', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const { status } = req.body || {};
  if (!['draft', 'active', 'completed'].includes(status)) {
    res.status(400).json({ error: 'Invalid exam status.', code: 'VALIDATION_ERROR' });
    return;
  }
  const result = db.prepare('UPDATE exams SET status = ? WHERE id = ?').run(status, req.params.id);
  if (result.changes !== 1) {
    res.status(404).json({ error: 'Not found.', code: 'NOT_FOUND' });
    return;
  }
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id);
  res.json(withId(exam));
});

// POST /api/exam/:id/session/start — the authenticated student only
// Enforce strict candidate eligibility: students may only start examinations
// for which they have been explicitly assigned by an admin or the assigned teacher.
// No automatic or implicit eligibility is granted.
router.post('/:id/session/start', authenticate, requireStudent, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }
  if (exam.status !== 'active') {
    res.status(400).json({ error: 'Exam is not active', code: 'INVALID_STATE' });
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

  if (!session) {
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO exam_sessions (id,studentId,examId,timeRemaining,status,startTime) VALUES (?,?,?,?,?,?)`
    ).run(id, req.user!.id, req.params.id, exam.duration, 'active', new Date().toISOString());
    session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(id);
  } else if (['submitted', 'disqualified'].includes(session.status)) {
    res.status(400).json({ error: 'Session already ended', code: 'INVALID_STATE' });
    return;
  } else {
    db.prepare("UPDATE exam_sessions SET status = 'active' WHERE id = ?").run(session.id);
    session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(session.id);
  }

  // Log exam start for audit trail.
  logAudit({
    eventType: 'EXAM_CONTROL',
    actorId: req.user!.id,
    actorRole: req.user!.role,
    targetUserId: null,
    metadata: { examId: exam.id, action: 'start' },
  });

  res.json(withId(session));
});

// GET /api/exam/:id — authenticated; sanitized and active-only for students
router.get('/:id', authenticate, (req: AuthRequest, res: Response): void => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(req.params.id) as any;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }

  const questions = db.prepare('SELECT * FROM questions WHERE examId = ?').all(req.params.id) as any[];

  if (req.user!.role === 'student') {
    if (exam.status !== 'active') {
      res.status(403).json({ error: 'This examination is not available.', code: 'FORBIDDEN' });
      return;
    }
    res.json({ ...withId(exam), questions: questions.map(forStudent) });
    return;
  }

  const parsedQuestions = questions.map((q) => withId({ ...q, options: JSON.parse(q.options) }));
  res.json({ ...withId(exam), questions: parsedQuestions });
});

export default router;