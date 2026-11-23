import { Router, Response } from 'express';
import db from '../db/database';
import { authenticate, requireTeacher, AuthRequest } from '../middleware/auth';
import { logAudit, requestMeta } from '../services/audit';
import { canManageExam } from '../services/examAccess';
import { toCsv } from '../utils/csv';

/**
 * Examination results, cohort summary, CSV export and result publication.
 *
 * Results are derived from the stored session records (score, answers, violations)
 * — no re-evaluation happens here. Access is limited to the owning teacher or an
 * administrator; a student only sees their own results, and only after the
 * examination's results have been published.
 */
const router = Router();

interface ExamResultsRow {
  id: string;
  title: string;
  status: string;
  duration: number;
  createdBy: string;
  assignedTeacherId: string | null;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  resultsPublished: number;
  instructions: string;
  negativeMarking: number;
}

interface ResultRow {
  studentId: string;
  name: string;
  rollNo: string;
  systemNo: number;
  department: string;
  assignedAt: string | null;
  sessionId: string | null;
  sessionStatus: string;
  score: number;
  answeredCount: number;
  correctCount: number;
  accuracy: number;
  violationCount: number;
  startedAt: string | null;
  endedAt: string | null;
  certificateCode: string | null;
}

function readExam(examId: string): ExamResultsRow | undefined {
  return db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as ExamResultsRow | undefined;
}

function examMaxMarks(examId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(points), 0) AS total FROM questions WHERE examId = ?')
    .get(examId) as { total: number } | undefined;
  return row ? Number(row.total) : 0;
}

function parseAnswered(raw: unknown): Array<{ isCorrect?: boolean }> {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function buildResultRows(examId: string): ResultRow[] {
  const assigned = db
    .prepare(
      `SELECT e.assignedAt, u.id AS studentId, u.name, u.rollNo, u.systemNo, u.department
         FROM exam_candidate_eligibilities e
         JOIN users u ON u.id = e.studentId
        WHERE e.examId = ?
        ORDER BY u.systemNo ASC, u.rollNo ASC`
    )
    .all(examId) as Array<{
    assignedAt: string | null;
    studentId: string;
    name: string;
    rollNo: string;
    systemNo: number;
    department: string;
  }>;

  const sessions = db
    .prepare(
      `SELECT s.*, u.name, u.rollNo, u.systemNo, u.department
         FROM exam_sessions s
         JOIN users u ON u.id = s.studentId
        WHERE s.examId = ?`
    )
    .all(examId) as Array<any>;

  const sessionsByStudent = new Map<string, any>();
  for (const session of sessions) sessionsByStudent.set(session.studentId, session);

  const rows: ResultRow[] = [];
  const seen = new Set<string>();

  for (const student of assigned) {
    seen.add(student.studentId);
    const session = sessionsByStudent.get(student.studentId);
    rows.push(toRow(student, session, student.assignedAt));
  }

  // Sessions for students no longer on the roster are still reported, so removing
  // an assignment never hides a completed attempt.
  for (const session of sessions) {
    if (seen.has(session.studentId)) continue;
    rows.push(
      toRow(
        {
          studentId: session.studentId,
          name: session.name,
          rollNo: session.rollNo,
          systemNo: Number(session.systemNo) || 0,
          department: session.department ?? '',
        },
        session,
        null
      )
    );
  }

  return rows;
}

function toRow(
  student: {
    studentId: string;
    name: string;
    rollNo: string;
    systemNo: number;
    department: string;
  },
  session: any | undefined,
  assignedAt: string | null
): ResultRow {
  const answered = parseAnswered(session?.answeredQuestions);
  const correctCount = answered.filter((entry) => entry.isCorrect).length;

  return {
    studentId: student.studentId,
    name: student.name,
    rollNo: student.rollNo,
    systemNo: Number(student.systemNo) || 0,
    department: student.department ?? '',
    assignedAt,
    sessionId: session?.id ?? null,
    sessionStatus: session?.status ?? 'not_started',
    score: Number(session?.score) || 0,
    answeredCount: answered.length,
    correctCount,
    accuracy: answered.length > 0 ? Math.round((correctCount / answered.length) * 100) : 0,
    violationCount: Number(session?.violationCount) || 0,
    startedAt: session?.startTime ?? null,
    endedAt: session?.endTime ?? null,
    certificateCode: session?.certificateCode ?? null,
  };
}

function buildSummary(rows: ResultRow[]) {
  const completed = rows.filter((row) =>
    ['submitted', 'under_review', 'disqualified'].includes(row.sessionStatus)
  );
  const scores = completed.map((row) => row.score);

  return {
    assigned: rows.length,
    notStarted: rows.filter((row) => row.sessionStatus === 'not_started').length,
    inProgress: rows.filter((row) => row.sessionStatus === 'active').length,
    submitted: rows.filter((row) => row.sessionStatus === 'submitted').length,
    underReview: rows.filter((row) => row.sessionStatus === 'under_review').length,
    disqualified: rows.filter((row) => row.sessionStatus === 'disqualified').length,
    withViolations: rows.filter((row) => row.violationCount > 0).length,
    averageScore: scores.length > 0 ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length) : 0,
    highestScore: scores.length > 0 ? Math.max(...scores) : 0,
  };
}

function fail(res: Response, status: number, error: string, code: string): void {
  res.status(status).json({ error, code });
}

/** Read an exam and verify that this staff account may manage it. */
function authorizeExam(req: AuthRequest, res: Response): ExamResultsRow | null {
  const exam = readExam(req.params.examId);
  if (!exam) {
    fail(res, 404, 'Exam not found.', 'NOT_FOUND');
    return null;
  }
  if (!canManageExam(req.user, exam)) {
    fail(res, 403, 'You can only view results for your own examinations.', 'FORBIDDEN');
    return null;
  }
  return exam;
}

/**
 * GET /api/exam/results/published — the signed-in student's published results.
 * Registered before the exam routes so `results` is not read as an exam id.
 */
router.get('/results/published', authenticate, (req: AuthRequest, res: Response): void => {
  if (req.user!.role !== 'student') {
    fail(res, 403, 'Only students have personal published results.', 'FORBIDDEN');
    return;
  }

  const results = db
    .prepare(
      `SELECT s.id AS sessionId, s.status AS sessionStatus, s.score, s.violationCount,
              s.startTime, s.endTime, s.certificateCode,
              e.id AS examId, e.title AS examTitle, e.scheduledStartAt, e.scheduledEndAt
         FROM exam_sessions s
         JOIN exams e ON e.id = s.examId
        WHERE s.studentId = ?
          AND e.resultsPublished = 1
          AND s.status IN ('submitted', 'under_review', 'disqualified')
        ORDER BY e.createdAt DESC`
    )
    .all(req.user!.id) as any[];

  res.json({
    results: results.map((row) => ({ ...row, _id: row.sessionId })),
  });
});

/** GET /api/exam/:examId/results — roster, results and cohort summary. */
router.get(
  '/:examId/results',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = authorizeExam(req, res);
    if (!exam) return;

    const rows = buildResultRows(exam.id);
    res.json({
      exam: {
        id: exam.id,
        title: exam.title,
        status: exam.status,
        resultsPublished: !!exam.resultsPublished,
        scheduledStartAt: exam.scheduledStartAt ?? null,
        scheduledEndAt: exam.scheduledEndAt ?? null,
        maxMarks: examMaxMarks(exam.id),
        negativeMarking: Number(exam.negativeMarking) || 0,
      },
      summary: buildSummary(rows),
      results: rows,
    });
  }
);

/** PATCH /api/exam/:examId/results/publish — publish or hide results. */
router.patch(
  '/:examId/results/publish',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = authorizeExam(req, res);
    if (!exam) return;

    const { published } = req.body || {};
    if (typeof published !== 'boolean') {
      fail(res, 400, 'published must be a boolean.', 'VALIDATION_ERROR');
      return;
    }

    db.prepare('UPDATE exams SET resultsPublished = ? WHERE id = ?').run(published ? 1 : 0, exam.id);

    logAudit({
      eventType: 'EXAM_RESULT_PUBLISHED',
      actorId: req.user!.id,
      actorRole: req.user!.role,
      targetUserId: null,
      ...requestMeta(req),
      metadata: { examId: exam.id, published },
    });

    res.json({ examId: exam.id, resultsPublished: published });
  }
);

/** GET /api/exam/:examId/results/export — results as CSV. */
router.get(
  '/:examId/results/export',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = authorizeExam(req, res);
    if (!exam) return;

    const rows = buildResultRows(exam.id);
    const maxMarks = examMaxMarks(exam.id);

    const csv = toCsv(
      [
        'Roll No',
        'Name',
        'System No',
        'Department',
        'Session Status',
        'Score',
        'Max Marks',
        'Answered',
        'Correct',
        'Accuracy %',
        'Violations',
        'Started At',
        'Ended At',
        'Certificate Code',
      ],
      rows.map((row) => [
        row.rollNo,
        row.name,
        row.systemNo,
        row.department,
        row.sessionStatus,
        row.score,
        maxMarks,
        row.answeredCount,
        row.correctCount,
        row.accuracy,
        row.violationCount,
        row.startedAt ?? '',
        row.endedAt ?? '',
        row.certificateCode ?? '',
      ])
    );

    const safeTitle = exam.title.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'exam';
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="results-${safeTitle}.csv"`,
    });
    res.send(csv);
  }
);

function sendCsv(res: Response, examTitle: string, prefix: string, csv: string): void {
  const safeTitle = examTitle.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 60) || 'exam';
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${prefix}-${safeTitle}.csv"`,
  });
  res.send(csv);
}

/** Attendance state derived from the stored session, never from client claims. */
function attendanceState(sessionStatus: string): string {
  if (sessionStatus === 'not_started') return 'Absent';
  if (sessionStatus === 'active') return 'In progress';
  return 'Present';
}

/** GET /api/exam/:examId/reports/attendance — attendance register as CSV. */
router.get(
  '/:examId/reports/attendance',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = authorizeExam(req, res);
    if (!exam) return;

    const rows = buildResultRows(exam.id);
    const csv = toCsv(
      [
        'Roll No',
        'Name',
        'Department',
        'System No',
        'Attendance',
        'Session Status',
        'Started At',
        'Ended At',
        'Duration Minutes',
        'Violations',
      ],
      rows.map((row) => {
        const duration =
          row.startedAt && row.endedAt
            ? Math.max(0, Math.round((Date.parse(row.endedAt) - Date.parse(row.startedAt)) / 60_000))
            : '';
        return [
          row.rollNo,
          row.name,
          row.department,
          row.systemNo,
          attendanceState(row.sessionStatus),
          row.sessionStatus,
          row.startedAt ?? '',
          row.endedAt ?? '',
          duration,
          row.violationCount,
        ];
      })
    );

    sendCsv(res, exam.title, 'attendance', csv);
  }
);

/** GET /api/exam/:examId/reports/violations — integrity incidents as CSV. */
router.get(
  '/:examId/reports/violations',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = authorizeExam(req, res);
    if (!exam) return;

    const sessions = db
      .prepare(
        `SELECT s.*, u.name, u.rollNo, u.systemNo
           FROM exam_sessions s
           JOIN users u ON u.id = s.studentId
          WHERE s.examId = ? AND s.violationCount > 0
          ORDER BY u.systemNo ASC, u.rollNo ASC`
      )
      .all(exam.id) as Array<any>;

    const csv = toCsv(
      [
        'Roll No',
        'Name',
        'System No',
        'Session Status',
        'Violation Count',
        'Violation Types',
        'First Violation',
        'Last Violation',
        'Score',
      ],
      sessions.map((session) => {
        const parsed = parseAnswered(session.violations) as unknown as Array<{
          violationType?: string;
          timestamp?: string;
        }>;
        const counts = new Map<string, number>();
        let first = '';
        let last = '';
        for (const violation of parsed) {
          const type = violation.violationType || 'unknown';
          counts.set(type, (counts.get(type) ?? 0) + 1);
          const timestamp = violation.timestamp ?? '';
          if (timestamp && (!first || timestamp < first)) first = timestamp;
          if (timestamp && (!last || timestamp > last)) last = timestamp;
        }
        const types = Array.from(counts.entries())
          .map(([type, count]) => `${type} x${count}`)
          .join('; ');

        return [
          session.rollNo,
          session.name,
          Number(session.systemNo) || 0,
          session.status,
          session.violationCount,
          types,
          first,
          last,
          Number(session.score) || 0,
        ];
      })
    );

    sendCsv(res, exam.title, 'violations', csv);
  }
);

/** GET /api/exam/:examId/audit — examination lifecycle events for this exam. */
router.get(
  '/:examId/audit',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = authorizeExam(req, res);
    if (!exam) return;

    const rows = db
      .prepare(
        `SELECT id, eventType, actorRole, createdAt, metadata
           FROM audit_logs
          WHERE (eventType LIKE 'EXAM_%')
            AND metadata LIKE ?
          ORDER BY createdAt DESC, rowid DESC
          LIMIT 100`
      )
      .all(`%${exam.id}%`) as Array<{
      id: string;
      eventType: string;
      actorRole: string | null;
      createdAt: string;
      metadata: string;
    }>;

    res.json({
      events: rows.map((row) => {
        let metadata: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(row.metadata);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed;
        } catch {
          metadata = {};
        }
        return {
          id: row.id,
          eventType: row.eventType,
          actorRole: row.actorRole ?? null,
          createdAt: row.createdAt,
          metadata,
        };
      }),
    });
  }
);

export default router;
