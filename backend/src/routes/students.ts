import { Router, Response } from 'express';
import db from '../db/database';
import { authenticate, requireAdmin, requireTeacher, AuthRequest } from '../middleware/auth';
import { requireStudentExamNetwork } from '../middleware/examNetwork';
import { requireLabWorkstation } from '../middleware/labWorkstation';
import { requireStudentExamDevice } from '../middleware/deviceAuth';
import { logAudit, requestMeta } from '../services/audit';
import { applyAccountStatus, createUserRecord, findUserById, isEmailTaken, isRollNoTaken } from '../services/accounts';
import { hashPassword, validatePassword } from '../services/passwords';
import { toSafeUser } from '../lib/types';
import {
  isValidEmail,
  isValidName,
  isValidRollNo,
  normalizeDepartment,
  normalizeEmail,
  normalizeName,
  normalizeRollNo,
  parseSystemNo,
} from '../utils/validation';

const router = Router();

const withId = (row: any): any => (row ? { ...row, _id: row.id } : row);

function candidateListRow(row: any) {
  return {
    ...toSafeUser(row),
    _id: row.id,
    activated: !!row.passwordHash,
    lastLoginAt: row.lastLoginAt ?? null,
  };
}

const STUDENT_COLUMNS =
  'id,name,rollNo,email,department,systemNo,role,status,passwordHash,createdAt,lastLoginAt';

// GET /api/students — teacher/proctor candidate roster (read-only)
router.get('/', authenticate, requireTeacher, (req: AuthRequest, res: Response): void => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status : '';

  const where = ["role = 'student'"];
  const params: unknown[] = [];

  if (search) {
    where.push("(name LIKE ? OR rollNo LIKE ? OR IFNULL(email,'') LIKE ?)");
    const like = `%${search.slice(0, 120)}%`;
    params.push(like, like, like);
  }
  if (['pending', 'active', 'rejected', 'suspended'].includes(status)) {
    where.push('status = ?');
    params.push(status);
  }

  const students = db
    .prepare(`SELECT ${STUDENT_COLUMNS} FROM users WHERE ${where.join(' AND ')} ORDER BY systemNo ASC, rollNo ASC`)
    .all(...params) as any[];

  res.json(students.map(candidateListRow));
});

// POST /api/students — administrator-only account creation
router.post('/', authenticate, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
  const body = req.body || {};
  const name = normalizeName(body.name);
  const rollNo = normalizeRollNo(body.rollNo);
  const email = normalizeEmail(body.email);
  const department = normalizeDepartment(body.department);
  const systemNo = parseSystemNo(body.systemNo) ?? 0;
  const password = typeof body.password === 'string' ? body.password : '';

  if (!name || !isValidName(name)) {
    res.status(400).json({ error: 'Enter a valid full name.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (!rollNo || !isValidRollNo(rollNo)) {
    res.status(400).json({ error: 'Enter a valid roll number.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (email && !isValidEmail(email)) {
    res.status(400).json({ error: 'Enter a valid email address.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (!password) {
    res.status(400).json({
      error: 'An initial password is required. Use the administrator candidate endpoint for invitation-based activation.',
      code: 'VALIDATION_ERROR',
    });
    return;
  }

  const policyError = validatePassword(password, { rollNo, email, name });
  if (policyError) {
    res.status(400).json({ error: policyError, code: 'WEAK_PASSWORD' });
    return;
  }
  if (isRollNoTaken(rollNo)) {
    res.status(409).json({ error: 'Roll number already exists.', code: 'DUPLICATE_ROLL_NO' });
    return;
  }
  if (email && isEmailTaken(email)) {
    res.status(409).json({ error: 'Email address already exists.', code: 'DUPLICATE_EMAIL' });
    return;
  }

  const passwordHash = await hashPassword(password);
  const created = createUserRecord({
    name,
    rollNo,
    email: email || null,
    department,
    systemNo,
    role: 'student',
    status: 'active',
    passwordHash,
    mustChangePassword: true,
    createdBy: req.user!.id,
  });

  logAudit({
    eventType: 'ACCOUNT_CREATED',
    actorId: req.user!.id,
    actorRole: 'admin',
    targetUserId: created.id,
    ...requestMeta(req),
    metadata: { role: 'student', via: 'students_api' },
  });

  res.status(201).json(candidateListRow(findUserById(created.id)));
});

// GET /api/students/:id/sessions — owner or supervising staff only
router.get('/:id/sessions', authenticate, requireLabWorkstation, requireStudentExamNetwork, requireStudentExamDevice, (req: AuthRequest, res: Response): void => {
  const user = req.user!;
  if (user.role === 'student' && user.id !== req.params.id) {
    res.status(403).json({ error: 'You can only view your own examination sessions.', code: 'FORBIDDEN' });
    return;
  }

  const target = findUserById(req.params.id);
  if (!target || target.role !== 'student') {
    res.status(404).json({ error: 'Student not found.', code: 'NOT_FOUND' });
    return;
  }

  const sessions = db
    .prepare(
      `SELECT s.*, e.title as examTitle, e.duration as examDuration
       FROM exam_sessions s JOIN exams e ON s.examId = e.id
       WHERE s.studentId = ? ORDER BY s.createdAt DESC`
    )
    .all(req.params.id) as any[];

  res.json(sessions.map(withId));
});

// GET /api/students/:id — owner or staff only
router.get('/:id', authenticate, (req: AuthRequest, res: Response): void => {
  const user = req.user!;
  if (user.role === 'student' && user.id !== req.params.id) {
    res.status(403).json({ error: 'You can only view your own account.', code: 'FORBIDDEN' });
    return;
  }

  const target = findUserById(req.params.id);
  if (!target || target.role !== 'student') {
    res.status(404).json({ error: 'Student not found.', code: 'NOT_FOUND' });
    return;
  }

  res.json({ ...toSafeUser(target), _id: target.id, activated: !!target.passwordHash, lastLoginAt: target.lastLoginAt });
});

// DELETE /api/students/:id — soft suspension to preserve session/audit history
router.delete('/:id', authenticate, requireAdmin, (req: AuthRequest, res: Response): void => {
  const target = findUserById(req.params.id);
  if (!target || target.role !== 'student') {
    res.status(404).json({ error: 'Student not found.', code: 'NOT_FOUND' });
    return;
  }

  applyAccountStatus(target.id, 'suspended');
  logAudit({
    eventType: 'ACCOUNT_SUSPENDED',
    actorId: req.user!.id,
    actorRole: 'admin',
    targetUserId: target.id,
    ...requestMeta(req),
    metadata: { role: 'student', via: 'delete_endpoint', previousStatus: target.status },
  });

  res.json({ success: true, suspended: true });
});

export default router;
