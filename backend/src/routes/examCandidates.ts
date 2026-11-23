import { Router, Response } from 'express';
import { v4 as uuid } from 'uuid';
import db from '../db/database';
import { authenticate, requireTeacher, AuthRequest } from '../middleware/auth';
import { logAudit, requestMeta } from '../services/audit';
import { canManageExam } from '../services/examAccess';

/**
 * Candidate assignment for an examination.
 *
 * Assignment is the only way a student becomes eligible to start an examination:
 * the start gate reads `exam_candidate_eligibilities` and never grants implicit
 * eligibility. Every route here is staff-only, and a teacher may only manage an
 * examination they created or were assigned to; administrators may manage any.
 */
const router = Router();

const MAX_BATCH = 500;

interface ExamRow {
  id: string;
  title: string;
  status: string;
  createdBy: string;
  assignedTeacherId: string | null;
}

interface StudentRow {
  id: string;
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  status: string;
  role: string;
}

function readExam(examId: string): ExamRow | undefined {
  return db
    .prepare('SELECT id, title, status, createdBy, assignedTeacherId FROM exams WHERE id = ?')
    .get(examId) as ExamRow | undefined;
}

function assignedTeacher(exam: ExamRow): { id: string; name: string; rollNo: string } | null {
  if (!exam.assignedTeacherId) return null;
  const row = db
    .prepare('SELECT id, name, rollNo FROM users WHERE id = ?')
    .get(exam.assignedTeacherId) as { id: string; name: string; rollNo: string } | undefined;
  return row ?? null;
}

function listAssigned(examId: string) {
  return db
    .prepare(
      `SELECT e.id AS assignmentId,
              e.assignedAt,
              e.assignedBy,
              u.id AS studentId,
              u.name,
              u.rollNo,
              u.email,
              u.department,
              u.systemNo,
              u.status,
              s.id AS sessionId,
              s.status AS sessionStatus
         FROM exam_candidate_eligibilities e
         JOIN users u ON u.id = e.studentId
         LEFT JOIN exam_sessions s ON s.studentId = u.id AND s.examId = e.examId
        WHERE e.examId = ?
        ORDER BY u.systemNo ASC, u.rollNo ASC`
    )
    .all(examId);
}

function listAvailable(examId: string) {
  return db
    .prepare(
      `SELECT id, name, rollNo, email, department, systemNo, status
         FROM users
        WHERE role = 'student'
          AND status = 'active'
          AND id NOT IN (SELECT studentId FROM exam_candidate_eligibilities WHERE examId = ?)
        ORDER BY systemNo ASC, rollNo ASC`
    )
    .all(examId);
}

function buildPayload(exam: ExamRow) {
  const assigned = listAssigned(exam.id);
  const available = listAvailable(exam.id);
  const teacher = assignedTeacher(exam);
  const departments = db
    .prepare(
      `SELECT department, COUNT(*) AS count
         FROM users
        WHERE role = 'student'
          AND status = 'active'
          AND department <> ''
          AND id NOT IN (SELECT studentId FROM exam_candidate_eligibilities WHERE examId = ?)
        GROUP BY department
        ORDER BY department ASC`
    )
    .all(exam.id) as Array<{ department: string; count: number }>;

  return {
    examId: exam.id,
    examTitle: exam.title,
    examStatus: exam.status,
    assignedTeacher: teacher,
    /** Students cannot start until the examination has an assigned teacher. */
    canStart: !!teacher,
    assigned,
    available,
    departments,
    summary: {
      assigned: assigned.length,
      available: available.length,
      started: assigned.filter((row: any) => !!row.sessionId).length,
    },
  };
}

function fail(res: Response, status: number, error: string, code: string): void {
  res.status(status).json({ error, code });
}

/** GET /api/exam/:examId/candidates — staff-only roster and assignable students. */
router.get(
  '/:examId/candidates',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = readExam(req.params.examId);
    if (!exam) {
      fail(res, 404, 'Exam not found.', 'NOT_FOUND');
      return;
    }
    if (!canManageExam(req.user, exam)) {
      fail(res, 403, 'You can only manage candidates for your own examinations.', 'FORBIDDEN');
      return;
    }

    res.json(buildPayload(exam));
  }
);

/**
 * POST /api/exam/:examId/candidates/batch — assign every active, unassigned
 * student in a department (optionally limited to a system-number range).
 *
 * Assignment is still explicit and audited; this is only a bulk form of it.
 */
router.post(
  '/:examId/candidates/batch',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = readExam(req.params.examId);
    if (!exam) {
      fail(res, 404, 'Exam not found.', 'NOT_FOUND');
      return;
    }
    if (!canManageExam(req.user, exam)) {
      fail(res, 403, 'You can only manage candidates for your own examinations.', 'FORBIDDEN');
      return;
    }

    const body = req.body || {};
    const department = typeof body.department === 'string' ? body.department.trim() : '';
    if (!department) {
      fail(res, 400, 'Provide a department to assign.', 'VALIDATION_ERROR');
      return;
    }

    const systemFrom = body.systemFrom === undefined || body.systemFrom === null || body.systemFrom === ''
      ? null
      : Number(body.systemFrom);
    const systemTo = body.systemTo === undefined || body.systemTo === null || body.systemTo === ''
      ? null
      : Number(body.systemTo);
    if (
      (systemFrom !== null && (!Number.isInteger(systemFrom) || systemFrom < 1)) ||
      (systemTo !== null && (!Number.isInteger(systemTo) || systemTo < 1))
    ) {
      fail(res, 400, 'System numbers must be positive integers.', 'VALIDATION_ERROR');
      return;
    }
    if (systemFrom !== null && systemTo !== null && systemFrom > systemTo) {
      fail(res, 400, 'The system-number range is reversed.', 'VALIDATION_ERROR');
      return;
    }

    const conditions = [
      "role = 'student'",
      "status = 'active'",
      'department = ?',
      'id NOT IN (SELECT studentId FROM exam_candidate_eligibilities WHERE examId = ?)',
    ];
    const params: Array<string | number> = [department, exam.id];
    if (systemFrom !== null) {
      conditions.push('systemNo >= ?');
      params.push(systemFrom);
    }
    if (systemTo !== null) {
      conditions.push('systemNo <= ?');
      params.push(systemTo);
    }

    const students = db
      .prepare(`SELECT id FROM users WHERE ${conditions.join(' AND ')} ORDER BY systemNo ASC LIMIT ?`)
      .all(...params, MAX_BATCH + 1) as Array<{ id: string }>;

    if (students.length > MAX_BATCH) {
      fail(res, 400, `That department has more than ${MAX_BATCH} unassigned students. Use a system range.`, 'VALIDATION_ERROR');
      return;
    }

    let assignedTeacherId = exam.assignedTeacherId;
    if (!assignedTeacherId && req.user!.role === 'teacher') {
      assignedTeacherId = req.user!.id;
    }

    let added = 0;
    const assign = db.transaction(() => {
      if (assignedTeacherId && assignedTeacherId !== exam.assignedTeacherId) {
        db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(assignedTeacherId, exam.id);
      }
      const statement = db.prepare(
        `INSERT OR IGNORE INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy)
         VALUES (?, ?, ?, ?)`
      );
      for (const student of students) {
        const result = statement.run(uuid(), exam.id, student.id, req.user!.id);
        if (result.changes === 1) added += 1;
      }
    });
    assign();

    const updatedExam = readExam(exam.id) ?? exam;

    logAudit({
      eventType: 'EXAM_CANDIDATES_ASSIGNED',
      actorId: req.user!.id,
      actorRole: req.user!.role,
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        examId: exam.id,
        scope: 'department',
        department,
        systemFrom,
        systemTo,
        added,
        requested: students.length,
      },
    });

    res.status(added > 0 ? 201 : 200).json({
      ...buildPayload(updatedExam),
      added,
      alreadyAssigned: students.length - added,
      scope: 'department',
      department,
    });
  }
);

/**
 * POST /api/exam/:examId/candidates — assign one or more students.
 *
 * Only active student accounts can be assigned. Existing assignments are left
 * untouched, so repeating a request is safe. An administrator may also set the
 * examination's assigned teacher when it has none, which is required before any
 * candidate can start.
 */
router.post(
  '/:examId/candidates',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = readExam(req.params.examId);
    if (!exam) {
      fail(res, 404, 'Exam not found.', 'NOT_FOUND');
      return;
    }
    if (!canManageExam(req.user, exam)) {
      fail(res, 403, 'You can only manage candidates for your own examinations.', 'FORBIDDEN');
      return;
    }

    const body = req.body || {};
    const rawIds = body.studentIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      fail(res, 400, 'Provide a non-empty studentIds array.', 'VALIDATION_ERROR');
      return;
    }
    if (rawIds.length > MAX_BATCH) {
      fail(res, 400, `Assign at most ${MAX_BATCH} students per request.`, 'VALIDATION_ERROR');
      return;
    }
    if (!rawIds.every((value) => typeof value === 'string' && value.trim().length > 0)) {
      fail(res, 400, 'Every student id must be a non-empty string.', 'VALIDATION_ERROR');
      return;
    }

    const studentIds = Array.from(new Set(rawIds.map((value: string) => value.trim())));

    const placeholders = studentIds.map(() => '?').join(', ');
    const students = db
      .prepare(
        `SELECT id, name, rollNo, email, department, systemNo, status, role
           FROM users WHERE id IN (${placeholders})`
      )
      .all(...studentIds) as StudentRow[];

    if (students.length !== studentIds.length) {
      fail(res, 400, 'One or more student ids do not exist.', 'UNKNOWN_STUDENT');
      return;
    }

    const notStudents = students.filter((student) => student.role !== 'student');
    if (notStudents.length > 0) {
      fail(res, 400, 'Only student accounts can be assigned to an examination.', 'NOT_A_STUDENT');
      return;
    }

    const inactive = students.filter((student) => student.status !== 'active');
    if (inactive.length > 0) {
      const labels = inactive.map((student) => `${student.rollNo} (${student.status})`).join(', ');
      fail(res, 400, `Inactive accounts cannot be assigned: ${labels}.`, 'STUDENT_NOT_ACTIVE');
      return;
    }

    // Setting the assigned teacher is required before candidates can start.
    let assignedTeacherId = exam.assignedTeacherId;
    if (typeof body.teacherId === 'string' && body.teacherId.trim()) {
      if (req.user!.role !== 'admin') {
        fail(res, 403, 'Only an administrator can assign the teacher for an examination.', 'FORBIDDEN');
        return;
      }
      if (assignedTeacherId && assignedTeacherId !== body.teacherId.trim()) {
        fail(res, 409, 'This examination already has an assigned teacher.', 'EXAM_TEACHER_ALREADY_ASSIGNED');
        return;
      }
      const teacher = db
        .prepare("SELECT id, role, status FROM users WHERE id = ?")
        .get(body.teacherId.trim()) as { id: string; role: string; status: string } | undefined;
      if (!teacher || teacher.role !== 'teacher' || teacher.status !== 'active') {
        fail(res, 400, 'Choose an active teacher account for this examination.', 'INVALID_TEACHER');
        return;
      }
      assignedTeacherId = teacher.id;
    }

    if (!assignedTeacherId && req.user!.role === 'teacher') {
      // A teacher managing an exam without an assigned teacher (created by an
      // administrator) becomes its assigned teacher, so candidates can start.
      assignedTeacherId = req.user!.id;
    }

    let added = 0;
    const assign = db.transaction(() => {
      if (assignedTeacherId && assignedTeacherId !== exam.assignedTeacherId) {
        db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(assignedTeacherId, exam.id);
      }
      const statement = db.prepare(
        `INSERT OR IGNORE INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy)
         VALUES (?, ?, ?, ?)`
      );
      for (const studentId of studentIds) {
        const result = statement.run(uuid(), exam.id, studentId, req.user!.id);
        if (result.changes === 1) added += 1;
      }
    });
    assign();

    const updatedExam = readExam(exam.id) ?? exam;

    logAudit({
      eventType: 'EXAM_CANDIDATES_ASSIGNED',
      actorId: req.user!.id,
      actorRole: req.user!.role,
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        examId: exam.id,
        added,
        requested: studentIds.length,
        assignedTeacherSet: !!assignedTeacherId && assignedTeacherId !== exam.assignedTeacherId,
        studentIds,
      },
    });

    res.status(added > 0 ? 201 : 200).json({
      ...buildPayload(updatedExam),
      added,
      alreadyAssigned: studentIds.length - added,
    });
  }
);

/**
 * DELETE /api/exam/:examId/candidates/:studentId — remove an assignment.
 *
 * Removing an assignment prevents any further start or resume, because the
 * start gate re-checks eligibility every time. The session row itself is kept and
 * an examination already open in the browser can continue until submission or
 * the deadline; only re-entry requires a new assignment.
 */
router.delete(
  '/:examId/candidates/:studentId',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = readExam(req.params.examId);
    if (!exam) {
      fail(res, 404, 'Exam not found.', 'NOT_FOUND');
      return;
    }
    if (!canManageExam(req.user, exam)) {
      fail(res, 403, 'You can only manage candidates for your own examinations.', 'FORBIDDEN');
      return;
    }

    const result = db
      .prepare('DELETE FROM exam_candidate_eligibilities WHERE examId = ? AND studentId = ?')
      .run(exam.id, req.params.studentId);

    if (result.changes === 0) {
      fail(res, 404, 'That student is not assigned to this examination.', 'NOT_ASSIGNED');
      return;
    }

    const session = db
      .prepare('SELECT status FROM exam_sessions WHERE examId = ? AND studentId = ?')
      .get(exam.id, req.params.studentId) as { status: string } | undefined;

    logAudit({
      eventType: 'EXAM_CANDIDATE_UNASSIGNED',
      actorId: req.user!.id,
      actorRole: req.user!.role,
      targetUserId: req.params.studentId,
      ...requestMeta(req),
      metadata: {
        examId: exam.id,
        studentId: req.params.studentId,
        sessionStatus: session?.status ?? null,
      },
    });

    res.json({
      removed: true,
      examId: exam.id,
      studentId: req.params.studentId,
      sessionStatus: session?.status ?? null,
      activeSessionContinues: session ? !['submitted', 'disqualified'].includes(session.status) : false,
      reentryRequiresAssignment: true,
    });
  }
);

export default router;
