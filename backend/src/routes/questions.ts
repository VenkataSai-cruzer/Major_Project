import { Router, Response } from 'express';
import { randomUUID as uuid } from 'node:crypto';
import db from '../db/database';
import { authenticate, requireTeacher, AuthRequest } from '../middleware/auth';
import { requireStudentExamNetwork } from '../middleware/examNetwork';
import { requireLabWorkstation } from '../middleware/labWorkstation';
import { requireStudentExamDevice } from '../middleware/deviceAuth';
import { getNextQuestion } from '../services/adaptiveEngine';
import { claimLease, ensureServedQuestion, sessionDeviceMismatch } from '../services/examGuard';
import { isLaunchedNotStarted } from '../services/launch';
import {
  SEB_REQUIRED_MESSAGE,
  absoluteRequestUrl,
  sebGateForExam,
  sebProofFromHeaders,
} from '../services/seb';

const router = Router();

function withId(row: any): any {
  if (!row) return row;
  if (Array.isArray(row)) return row.map(withId);
  return { ...row, _id: row.id };
}

function forStudent(question: any): any {
  return {
    _id: question.id,
    id: question.id,
    text: question.text,
    options: typeof question.options === 'string' ? JSON.parse(question.options) : question.options,
    difficulty: question.difficulty,
    topic: question.topic,
    examId: question.examId,
    points: question.points,
  };
}

// GET /api/questions/next/:sessionId — owning student or supervising staff
router.get('/next/:sessionId', authenticate, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;
  if (!session) {
    res.status(404).json({ error: 'Session not found.', code: 'NOT_FOUND' });
    return;
  }

  const user = req.user!;
  if (user.role === 'student' && session.studentId !== user.id) {
    res.status(403).json({ error: 'You can only access your own session.', code: 'FORBIDDEN' });
    return;
  }

  if (user.role === 'student') {
    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
    // Strong lock: SEB exams serve no question to Chrome / direct API.
    if (exam) {
      const gate = sebGateForExam(
        exam,
        sebProofFromHeaders(
          req.headers as Record<string, string | string[] | undefined>,
          absoluteRequestUrl(req)
        )
      );
      if (!gate.allowed) {
        res.status(403).json({ error: SEB_REQUIRED_MESSAGE, code: 'SEB_REQUIRED', lockMode: 'seb' });
        return;
      }
    }
    if (exam && isLaunchedNotStarted(exam)) {
      // Launch screen only: no question before teacher Start.
      res.status(409).json({ error: 'Your teacher has not started this examination yet. Please wait.', code: 'EXAM_NOT_STARTED' });
      return;
    }
  }
  if (user.role === 'student' && sessionDeviceMismatch(session, req.device?.id)) {
    res.status(409).json({
      error: 'This examination is bound to another lab computer. Ask your teacher to approve a PC transfer.',
      code: 'EXAM_DEVICE_MISMATCH',
    });
    return;
  }
  if (user.role === 'student') {
    const lease = claimLease(session, req.sessionId);
    if (!lease.ok) {
      res.status(409).json({
        error: 'This examination is already open in another window or login.',
        code: lease.code,
      });
      return;
    }
  }

  const answered = JSON.parse(session.answeredQuestions || '[]');
  const answeredIds = answered.map((entry: any) => entry.questionId);
  // A student always gets the same served question back; only staff may peek
  // at what would come next without changing the session.
  const question =
    user.role === 'student'
      ? ensureServedQuestion(session)
      : session.currentQuestionId
        ? db.prepare('SELECT * FROM questions WHERE id = ?').get(session.currentQuestionId)
        : getNextQuestion(session.examId, session.currentLevel, answeredIds);

  res.json({
    question: question ? (user.role === 'student' ? forStudent(question) : withId(question)) : null,
    examComplete: !question,
  });
});

// GET /api/questions/:examId — staff only (includes answer key)
router.get('/:examId', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const questions = db
    .prepare('SELECT * FROM questions WHERE examId = ? ORDER BY difficulty, createdAt')
    .all(req.params.examId) as any[];
  res.json(questions.map((q) => withId({ ...q, options: JSON.parse(q.options) })));
});

// POST /api/questions — staff only
router.post('/', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const { text, options, correctOption, difficulty, topic, examId, explanation } = req.body || {};

  if (typeof text !== 'string' || text.trim().length < 3) {
    res.status(400).json({ error: 'Question text is required.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (!Array.isArray(options) || options.length < 2 || options.length > 6 || options.some((o) => typeof o !== 'string' || !o.trim())) {
    res.status(400).json({ error: 'Provide between 2 and 6 non-empty options.', code: 'VALIDATION_ERROR' });
    return;
  }
  const correctIndex = Number(correctOption);
  if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
    res.status(400).json({ error: 'Correct option index is out of range.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (!['easy', 'medium', 'hard'].includes(difficulty)) {
    res.status(400).json({ error: 'Invalid difficulty.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (typeof examId !== 'string' || !db.prepare('SELECT id FROM exams WHERE id = ?').get(examId)) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }

  const pointsMap: Record<string, number> = { easy: 10, medium: 20, hard: 30 };
  const id = uuid();
  db.prepare(
    `INSERT INTO questions (id,text,options,correctOption,difficulty,topic,examId,points,explanation)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    text.trim().slice(0, 4000),
    JSON.stringify(options.map((option: string) => option.trim().slice(0, 500))),
    correctIndex,
    difficulty,
    typeof topic === 'string' ? topic.slice(0, 120) : 'General',
    examId,
    pointsMap[difficulty] || 10,
    typeof explanation === 'string' ? explanation.slice(0, 2000) : ''
  );

  const q = db.prepare('SELECT * FROM questions WHERE id = ?').get(id) as any;
  res.status(201).json(withId({ ...q, options: JSON.parse(q.options) }));
});

// DELETE /api/questions/:id — staff only
router.delete('/:id', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  db.prepare('DELETE FROM questions WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

export default router;
