import { Router, Response, Request } from 'express';
declare module 'express' {
  interface Request {
    user?: { id: string; role?: string; };
  }
}import multer from 'multer';
import db from '../db/database';
import { authenticate, requireAdmin } from '../middleware/auth';
import { requireConsoleDevice } from '../middleware/consoleDevice';
import { logAudit, requestMeta } from '../services/audit';
import { isRollNoTaken, isEmailTaken, createUserRecord, applyAccountStatus } from '../services/accounts';
import { hashPassword } from '../services/passwords';
import { createAccountToken } from '../services/tokens';
import { importStudentsCsv } from '../services/studentImport';
import { certificateSettings, updateCertificateSettings } from '../services/results';
import type { AuthenticatedUser, AccountStatus, UserRole } from '../lib/types';

const router = Router();

const ACCOUNT_STATUSES: AccountStatus[] = ['pending', 'active', 'rejected', 'suspended'];
const ROLES: UserRole[] = ['admin', 'teacher', 'student'];

/** Shape a user row for API output without credential or revocation internals. */
function publicCandidate(user: any) {
  const { passwordHash, tokenVersion, ...rest } = user;
  return {
    ...rest,
    activated: !!passwordHash,
    approvedBy: rest.approvedBy ?? null,
    approvedAt: rest.approvedAt ?? null,
    lastLoginAt: rest.lastLoginAt ?? null,
  };
}

router.use(authenticate, requireAdmin, requireConsoleDevice);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
});

router.get('/candidates', (req: Request, res: Response): void => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const role = typeof req.query.role === 'string' ? req.query.role : '';
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);

  const where: string[] = ['1=1'];
  const params: unknown[] = [];

  if (search) {
    where.push('(name LIKE ? OR rollNo LIKE ? OR IFNULL(email,\'\') LIKE ?)');
    const like = `%${search.slice(0, 120)}%`;
    params.push(like, like, like);
  }
  if (ACCOUNT_STATUSES.includes(status as AccountStatus)) {
    where.push('status = ?');
    params.push(status);
  }
  if (ROLES.includes(role as UserRole)) {
    where.push('role = ?');
    params.push(role);
  }

  const clause = where.join(' AND ');
  const rows = db.prepare(`SELECT * FROM users WHERE ${clause} ORDER BY createdAt DESC, role ASC LIMIT ? OFFSET ?`).all(...params, limit, offset) as any[];
  const total = db.prepare(`SELECT COUNT(*) AS count FROM users WHERE ${clause}`).get(...params) as { count: number };

  res.json({ candidates: rows.map(publicCandidate), total: Number(total?.count) || 0, limit, offset });
});

router.get('/candidates/:id', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  res.json({ candidate: publicCandidate(user) });
});

router.post('/candidates', async (req: Request, res: Response): Promise<void> => {
  const body = req.body || {};
  const role = body.role;
  if (role !== 'teacher' && role !== 'student') {
    res.status(400).json({ error: 'Role must be teacher or student.', code: 'VALIDATION_ERROR' });
    return;
  }

  const name = body.name ? body.name.trim() : '';
  const rollNo = body.rollNo ? body.rollNo.trim() : '';
  const email = body.email ? body.email.trim() : '';
  const department = body.department || '';
  const systemNo = Number(body.systemNo) || 0;
  const password = body.password || '';

  if (!name) {
    res.status(400).json({ error: 'Enter a valid full name.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (!rollNo) {
    res.status(400).json({ error: 'Enter a valid roll number / employee ID.', code: 'VALIDATION_ERROR' });
    return;
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Enter a valid email address.', code: 'VALIDATION_ERROR' });
    return;
  }

  if (isRollNoTaken(rollNo)) {
    res.status(409).json({ error: 'An account with this roll number already exists.', code: 'DUPLICATE_ROLL_NO' });
    return;
  }
  if (email && isEmailTaken(email)) {
    res.status(409).json({ error: 'An account with this email already exists.', code: 'DUPLICATE_EMAIL' });
    return;
  }

  const passwordHash = password ? await hashPassword(password) : null;
  // Accounts created directly by an administrator are approved on creation;
  // self-registrations stay pending until an administrator approves them.
  const created = createUserRecord({ name, rollNo, email: email || null, department, systemNo, role, status: 'active', passwordHash, mustChangePassword: !!passwordHash, createdBy: req.user!.id });

  const token = createAccountToken(created.id, 'invite', 7 * 24 * 60 * 60 * 1000, req.user!.id);

  logAudit({ eventType: 'ACCOUNT_CREATED', actorId: req.user!.id, actorRole: 'admin', targetUserId: created.id, ...requestMeta(req), metadata: { role, via: 'admin_api' } });

  res.status(201).json({
    success: true,
    candidate: publicCandidate(created),
    activationToken: token.token,
    expiresAt: token.expiresAt,
  });
});

router.post('/candidates/:id/approve', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  if (user.status !== 'pending') {
    res.status(409).json({ error: 'Only pending registrations can be approved.', code: 'INVALID_STATE' });
    return;
  }
  if (!applyAccountStatus(user.id, 'active')) {
    res.status(400).json({ error: 'Approval failed.', code: 'INVALID_STATE' });
    return;
  }
  db.prepare("UPDATE users SET approvedBy = ?, approvedAt = datetime('now') WHERE id = ?").run(req.user!.id, user.id);

  logAudit({ eventType: 'REGISTRATION_APPROVED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { role: user.role, rollNo: user.rollNo } });

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as any;
  res.json({ success: true, candidate: publicCandidate(updated) });
});

router.post('/candidates/:id/reject', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  applyAccountStatus(user.id, 'rejected');

  logAudit({ eventType: 'REGISTRATION_REJECTED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { role: user.role, rollNo: user.rollNo, reason: (req.body?.reason || '').slice(0, 200) } });

  res.json({ success: true, candidate: publicCandidate({ ...user, status: 'rejected' }) });
});

router.post('/candidates/:id/suspend', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  if (user.status === 'suspended') {
    res.status(409).json({ error: 'Account is already suspended.', code: 'INVALID_STATE' });
    return;
  }
  const statusChanged = applyAccountStatus(user.id, 'suspended');
  if (!statusChanged) {
    res.status(403).json({ error: 'Cannot modify administrator accounts.', code: 'FORBIDDEN' });
    return;
  }

  logAudit({ eventType: 'ACCOUNT_SUSPENDED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { role: user.role, rollNo: user.rollNo, previousStatus: user.status } });

  res.json({ success: true, candidate: publicCandidate({ ...user, status: 'suspended' }) });
});

router.post('/candidates/:id/activate', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  if (user.status !== 'suspended' && user.status !== 'rejected') {
    res.status(409).json({ error: 'Only suspended or rejected accounts can be restored.', code: 'INVALID_STATE' });
    return;
  }
  applyAccountStatus(user.id, 'active');

  logAudit({ eventType: 'ACCOUNT_RESTORED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { role: user.role, rollNo: user.rollNo, previousStatus: user.status } });

  res.json({ success: true, candidate: publicCandidate({ ...user, status: 'active' }) });
});

router.post('/candidates/:id/invite', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  if (user.status === 'rejected' || user.status === 'suspended') {
    res.status(409).json({ error: 'Restore the account before issuing an activation link.', code: 'INVALID_STATE' });
    return;
  }
  const token = createAccountToken(user.id, 'invite', 7 * 24 * 60 * 60 * 1000, req.user!.id);

  logAudit({ eventType: 'ACCOUNT_ACTIVATION_TOKEN_ISSUED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { role: user.role, purpose: 'invite' } });

  res.json({ success: true, activationToken: token.token, expiresAt: token.expiresAt });
});

router.post('/candidates/:id/password-reset-token', (req: Request, res: Response): void => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Candidate not found.', code: 'NOT_FOUND' });
    return;
  }
  const token = createAccountToken(user.id, 'password_reset', 60 * 60 * 1000, req.user!.id);

  logAudit({ eventType: 'PASSWORD_RESET_TOKEN_ISSUED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { role: user.role, purpose: 'password_reset' } });

  res.json({ success: true, resetToken: token.token, expiresAt: token.expiresAt });
});

router.post('/candidates/import', upload.single('file'), (req: Request, res: Response): void => {
  const csvText = req.file ? req.file.buffer.toString('utf8') : '';
  if (!csvText.trim()) {
    res.status(400).json({ error: 'Provide a CSV file or CSV text.', code: 'VALIDATION_ERROR' });
    return;
  }

  // CSV parsing — the header row determines which column holds which field.
  const lines = csvText.split(/\r?\n/).filter((line) => line.trim());
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());

  // Reject CSV imports that try to introduce privileged columns.
  const privilegedHeaders = ['role', 'passwordhash', 'tokenversion', 'approvedby', 'approvedat', 'lastloginat'];
  for (const header of headers) {
    if (privilegedHeaders.includes(header)) {
      res.status(400).json({ error: 'CSV contains privileged columns.', code: 'INVALID_CSV_HEADERS' });
      return;
    }
  }

  const columnIndex = (name: string): number => headers.indexOf(name.toLowerCase());
  const idxName = columnIndex('name');
  const idxRollNo = columnIndex('rollNo');
  const idxEmail = columnIndex('email');
  const idxDepartment = columnIndex('department');
  const idxSystemNo = columnIndex('systemNo');

  if (idxName === -1 || idxRollNo === -1) {
    res.status(400).json({ error: 'CSV must include name and rollNo columns.', code: 'INVALID_CSV_HEADERS' });
    return;
  }

  const rows = lines.slice(1).map((line, index) => ({
    cells: line.split(',').map((v) => v.trim()),
    line: index + 2,
  }));

  const created: any[] = [];
  const rejected: any[] = [];
  const seenRollNos = new Set<string>();

  for (const row of rows) {
    const cell = (idx: number): string => (idx >= 0 ? row.cells[idx] || '' : '');
    const name = cell(idxName);
    const rollNo = cell(idxRollNo);
    const email = cell(idxEmail);
    const department = cell(idxDepartment);
    const systemNoRaw = cell(idxSystemNo);

    if (!name || !rollNo) {
      rejected.push({ row: row.line, rollNo, reason: 'Missing name or roll number.' });
      continue;
    }

    const normalizedRoll = rollNo.toUpperCase();
    if (seenRollNos.has(normalizedRoll) || isRollNoTaken(rollNo)) {
      rejected.push({ row: row.line, rollNo, reason: 'Roll number already exists.' });
      continue;
    }

    let systemNo = 0;
    if (systemNoRaw) {
      systemNo = Number(systemNoRaw);
      if (!Number.isInteger(systemNo) || systemNo < 0) {
        rejected.push({ row: row.line, rollNo, reason: 'Invalid system number.' });
        continue;
      }
    }

    try {
      const user = createUserRecord({ name, rollNo, email: email || null, department, systemNo, role: 'student', status: 'pending', passwordHash: null, createdBy: req.user!.id });
      seenRollNos.add(normalizedRoll);
      const token = createAccountToken(user.id, 'invite', 7 * 24 * 60 * 60 * 1000, req.user!.id);
      created.push({ user, activationToken: token.token });
    } catch {
      rejected.push({ row: row.line, rollNo, reason: 'Could not create the candidate record.' });
    }
  }

  logAudit({ eventType: 'CANDIDATE_IMPORT_COMPLETED', actorId: req.user!.id, actorRole: 'admin', ...requestMeta(req), metadata: { totalRows: rows.length, created: created.length, rejected: rejected.length } });

  res.status(created.length > 0 ? 201 : 200).json({
    success: true,
    summary: { totalRows: rows.length, created: created.length, rejected: rejected.length },
    rejected,
    activationLinks: created.map((entry) => ({ rollNo: entry.user.rollNo, activationToken: entry.activationToken })),
  });
});


/**
 * Master student registry (one-time setup). Import once with registered
 * number + class/year + section; re-import upserts, never duplicates.
 * Exams then pull section(s) from the registry by timetable.
 */
router.post('/students/import-registry', upload.single('file'), async (req: Request, res: Response): Promise<void> => {
  const csvText = req.file ? req.file.buffer.toString('utf8') : String(req.body?.csvText || '');
  if (!csvText.trim()) {
    res.status(400).json({ error: 'Provide a CSV file or csvText.', code: 'VALIDATION_ERROR' });
    return;
  }
  try {
    const result = await importStudentsCsv(csvText, req.user!.id);
    logAudit({ eventType: 'CANDIDATE_IMPORT_COMPLETED', actorId: req.user!.id, actorRole: 'admin', targetUserId: null, ...requestMeta(req), metadata: { registry: true, ...result.summary } });
    res.status(201).json(result);
  } catch (error: any) {
    res.status(error?.status || 400).json({ error: error?.message || 'Import failed.', code: error?.code || 'VALIDATION_ERROR' });
  }
});

router.get('/students/registry', (req: Request, res: Response): void => {
  const search = String(req.query.search || '').trim();
  const classYear = String(req.query.classYear || '').trim();
  const section = String(req.query.section || '').trim().toUpperCase();
  const where = ["role = 'student'"];
  const params: unknown[] = [];
  if (search) { where.push("(name LIKE ? OR rollNo LIKE ?)"); params.push(`%${search}%`, `%${search}%`); }
  if (classYear) { where.push('classYear = ?'); params.push(classYear); }
  if (section) { where.push('section = ?'); params.push(section); }
  const students = db.prepare(
    `SELECT id, rollNo, name, email, department, classYear, section, photoUrl, status
       FROM users WHERE ${where.join(' AND ')}
      ORDER BY classYear, section, rollNo LIMIT 1000`
  ).all(...params);
  const sections = db.prepare(
    `SELECT classYear, section, COUNT(*) AS count FROM users
      WHERE role = 'student' AND status = 'active'
      GROUP BY classYear, section ORDER BY classYear, section`
  ).all();
  res.json({ students, sections });
});

/** Edit / move section / deactivate a registry student. */
router.patch('/candidates/:id', (req: Request, res: Response): void => {
  const user = db.prepare("SELECT * FROM users WHERE id = ? AND role = 'student'").get(req.params.id) as any;
  if (!user) {
    res.status(404).json({ error: 'Student not found.', code: 'NOT_FOUND' });
    return;
  }
  const body = req.body || {};
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : user.name;
  const classYear = typeof body.classYear === 'string' ? body.classYear.trim().slice(0, 40) : user.classYear;
  const section = typeof body.section === 'string' ? body.section.trim().toUpperCase().slice(0, 40) : user.section;
  const department = typeof body.department === 'string' ? body.department.trim().slice(0, 80) : user.department;
  const photoUrl = typeof body.photoUrl === 'string' ? (body.photoUrl.trim().slice(0, 500) || null) : user.photoUrl;
  const status = body.status === 'active' || body.status === 'suspended' ? body.status : user.status;
  db.prepare('UPDATE users SET name = ?, classYear = ?, section = ?, department = ?, photoUrl = ?, status = ? WHERE id = ?')
    .run(name, classYear, section, department, photoUrl, status, user.id);
  if (status !== user.status) applyAccountStatus(user.id, status);
  logAudit({ eventType: 'CANDIDATE_IMPORT_COMPLETED', actorId: req.user!.id, actorRole: 'admin', targetUserId: user.id, ...requestMeta(req), metadata: { action: 'registry_edit', rollNo: user.rollNo, classYear, section, status } });
  const student = db.prepare(
    'SELECT id, rollNo, name, email, department, classYear, section, photoUrl, status FROM users WHERE id = ?'
  ).get(user.id);
  res.json({ student });
});

router.get('/audit-logs', (req: Request, res: Response): void => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const eventType = req.query.eventType || '';

  const where = eventType ? 'WHERE eventType = ?' : '';
  const params = eventType ? [eventType] : [];

  const rows = db.prepare(`SELECT * FROM audit_logs ${where} ORDER BY createdAt DESC, rowid DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as any[];
  const total = db.prepare(`SELECT COUNT(*) AS count FROM audit_logs ${where}`).get(...params) as { count: number };

  res.json({ logs: rows.map((row: any) => ({ id: row.id, eventType: row.eventType, actorId: row.actorId, actorRole: row.actorRole, targetUserId: row.targetUserId, ip: row.ip, createdAt: row.createdAt, metadata: JSON.parse(row.metadata || '{}') })), total: Number(total?.count) || 0, limit, offset });
});


/** Institution name / signature labels printed on certificates and PDFs. */
router.get('/certificate-settings', (_req: Request, res: Response): void => {
  res.json({ settings: certificateSettings() });
});

router.patch('/certificate-settings', (req: Request, res: Response): void => {
  try {
    const settings = updateCertificateSettings(req.body || {});
    res.json({ settings });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid certificate settings.',
      code: 'VALIDATION_ERROR',
    });
  }
});

export default router;
