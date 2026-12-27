import { Router, Response, Request } from 'express';
import db from '../db/database';
import { config } from '../config/env';
import { authenticate, AuthRequest } from '../middleware/auth';
import { createAttemptLimiter, clientIp, rateLimitResponse } from '../middleware/rateLimit';
import {
  createSession,
  signAccessToken,
  setAuthCookies,
  clearAuthCookies,
  rotateRefreshToken,
  revokeSession,
  revokeAllSessions,
  consumeAccountToken,
  inspectAccountToken,
  verifyAccessToken,
  REFRESH_COOKIE,
} from '../services/tokens';
import { hashPassword, verifyPassword, validatePassword, passwordNeedsRehash } from '../services/passwords';
import { logAudit, requestMeta } from '../services/audit';
import { findUserByEmailOrRoll, isEmailTaken, isRollNoTaken, createUserRecord, findUserById, bumpTokenVersion } from '../services/accounts';
import { toSafeUser } from '../lib/types';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  isDeviceEnforcementActive,
} from '../services/deviceIdentity';
import { extractClientIp } from '../utils/network';

function isLocalhostIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}
import type { UserRow } from '../lib/types';
import { validateRegistration, parseSystemNo, normalizeRollNo } from '../utils/validation';

const router = Router();

const loginLimiter = createAttemptLimiter({ windowMs: 15 * 60_000, maxFailures: 5, blockMs: 15 * 60_000 });
const loginIpLimiter = createAttemptLimiter({ windowMs: 15 * 60_000, maxFailures: 30, blockMs: 15 * 60_000 });
const registerLimiter = createAttemptLimiter({ windowMs: 60 * 60_000, maxFailures: 10, blockMs: 60 * 60_000 });
const resetLimiter = createAttemptLimiter({ windowMs: 60 * 60_000, maxFailures: 10, blockMs: 60 * 60_000 });

function wrap(handler: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response): void => {
    handler(req, res).catch((error) => {
      console.error('Auth route error:', error instanceof Error ? error.message : 'unknown');
      if (!res.headersSent) res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
    });
  };
}

function issueSession(user: UserRow, req: Request, res: Response): void {
  const meta = requestMeta(req);
  const { sessionId, refreshToken } = createSession(user.id, meta);
  const accessToken = signAccessToken({ id: user.id, role: user.role, tokenVersion: Number(user.tokenVersion) }, sessionId);
  setAuthCookies(res, { accessToken, refreshToken });
}

function safeUserResponse(user: UserRow) {
  return { ...toSafeUser(user), mustChangePassword: !!user.mustChangePassword };
}

// ─── Student self-registration ───────────────────────────────────────────────

router.post(
  '/register',
  wrap(async (req, res) => {
    const ip = clientIp(req);
    registerLimiter.recordFailure(`register:${ip}`);

    const validation = validateRegistration(req.body || {});
    if (!validation.value) {
      res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
      return;
    }
    const input = validation.value;

    const passwordError = validatePassword(input.password, { rollNo: input.rollNo, email: input.email, name: input.name });
    if (passwordError) {
      res.status(400).json({ error: passwordError, code: 'WEAK_PASSWORD' });
      return;
    }

    if (isRollNoTaken(input.rollNo)) {
      res.status(409).json({ error: 'An account with this roll number already exists.', code: 'DUPLICATE_ROLL_NO' });
      return;
    }
    if (input.email && isEmailTaken(input.email)) {
      res.status(409).json({ error: 'An account with this email already exists.', code: 'DUPLICATE_EMAIL' });
      return;
    }

    const passwordHash = await hashPassword(input.password);
    const created = createUserRecord({
      name: input.name,
      rollNo: input.rollNo,
      email: input.email,
      department: input.department,
      systemNo: 0,
      role: 'student',
      status: 'pending',
      passwordHash,
      createdBy: null,
    });

    logAudit({
      eventType: 'REGISTRATION_SUBMITTED',
      actorId: created.id,
      actorRole: 'student',
      targetUserId: created.id,
      ...requestMeta(req),
      metadata: { rollNo: created.rollNo, department: created.department },
    });

    res.status(201).json({
      success: true,
      status: 'pending',
      message: 'Registration received. An administrator must approve your account before you can sign in.',
    });
  })
);

// ─── Login ───────────────────────────────────────────────────────────────────

router.post(
  '/login',
  wrap(async (req, res) => {
    const identifierRaw =
      typeof req.body?.identifier === 'string'
        ? req.body.identifier
        : typeof req.body?.rollNo === 'string'
          ? req.body.rollNo
          : '';
    const identifier = identifierRaw.trim();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const portalRaw = typeof req.body?.portal === 'string' ? req.body.portal.trim().toLowerCase() : '';

    const PORTAL_ROLES: Record<string, string> = { admin: 'admin', staff: 'teacher', student: 'student' };
    if (portalRaw && !(portalRaw in PORTAL_ROLES)) {
      res.status(400).json({ error: 'Invalid sign-in portal.', code: 'VALIDATION_ERROR' });
      return;
    }

    if (!identifier || !password) {
      res.status(400).json({ error: 'Account identifier and password are required.', code: 'VALIDATION_ERROR' });
      return;
    }

    const ip = clientIp(req);
    const identifierKey = `login:${ip}:${identifier.toLowerCase()}`;
    const ipKey = `login-ip:${ip}`;

    const identifierBlocked = loginLimiter.isBlocked(identifierKey);
    const ipBlocked = loginIpLimiter.isBlocked(ipKey);
    if (identifierBlocked.blocked || ipBlocked.blocked) {
      rateLimitResponse(
        res,
        Math.max(identifierBlocked.retryAfterSeconds, ipBlocked.retryAfterSeconds, 1)
      );
      return;
    }

    const user = findUserByEmailOrRoll(identifier);
    const passwordValid = await verifyPassword(password, user?.passwordHash);

    if (!user || !passwordValid) {
      loginLimiter.recordFailure(identifierKey);
      loginIpLimiter.recordFailure(ipKey);
      logAudit({
        eventType: 'LOGIN_FAILED',
        actorId: user?.id ?? null,
        actorRole: user?.role ?? null,
        targetUserId: user?.id ?? null,
        ...requestMeta(req),
        metadata: { reason: 'invalid_credentials', identifier: identifier.slice(0, 120), portal: portalRaw || null },
      });
      res.status(401).json({ error: 'Invalid credentials.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    // Portal separation: credentials valid for the account but not for this portal
    // must not authenticate. Return a generic authentication error to avoid
    // confirming account existence or role across portals.
    if (portalRaw && user.role !== PORTAL_ROLES[portalRaw]) {
      loginLimiter.recordFailure(identifierKey);
      logAudit({
        eventType: 'LOGIN_FAILED',
        actorId: user.id,
        actorRole: user.role,
        targetUserId: user.id,
        ...requestMeta(req),
        metadata: { reason: 'portal_forbidden', portal: portalRaw },
      });
      res.status(401).json({ error: 'Invalid credentials.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    if (user.status !== 'active') {
      loginLimiter.recordFailure(identifierKey);
      logAudit({
        eventType: 'LOGIN_FAILED',
        actorId: user.id,
        actorRole: user.role,
        targetUserId: user.id,
        ...requestMeta(req),
        metadata: { reason: `account_${user.status}` },
      });
      const messages: Record<string, string> = {
        pending: 'Your account is awaiting administrator approval.',
        rejected: 'Your registration was rejected. Contact an administrator.',
        suspended: 'Your account is suspended. Contact an administrator.',
      };
      res.status(403).json({
        error: messages[user.status] || 'Your account is not active.',
        code: 'ACCOUNT_INACTIVE',
        status: user.status,
      });
      return;
    }

    // Device-role gate (hiding /admin URL is not security; password +
    // console device + lockout is):
    // - Admin login only from console/server device or localhost.
    // - Teacher/admin login blocked on enrolled student PCs.
    // - Student login blocked on console device.
    if (isDeviceEnforcementActive() || user.role === 'admin') {
      const hasDeviceProof = !!req.headers[DEVICE_ID_HEADER];
      const deviceResult = hasDeviceProof
        ? await authenticateDeviceCredentials(req.headers[DEVICE_ID_HEADER], req.headers[DEVICE_CREDENTIAL_HEADER])
        : null;
      const deviceRole = deviceResult?.ok ? deviceResult.device.deviceRole : null;
      const local = isLocalhostIp(extractClientIp(req, config.trustedProxies || []) || ip);
      let block: { error: string; code: string } | null = null;
      if (user.role === 'admin' && isDeviceEnforcementActive() && !local && deviceRole !== 'console') {
        block = { error: 'Admin login is allowed only on the server/console computer.', code: 'ADMIN_CONSOLE_ONLY' };
      } else if ((user.role === 'teacher' || user.role === 'admin') && deviceRole === 'student') {
        block = { error: 'Staff login is not allowed on a student PC. Use the server/console computer.', code: 'STAFF_ON_STUDENT_PC' };
      } else if (user.role === 'student' && deviceRole === 'console') {
        block = { error: 'This is the server/console computer. Students cannot write the exam here.', code: 'EXAM_CONSOLE_DEVICE_BLOCKED' };
      }
      if (block) {
        logAudit({
          eventType: 'LOGIN_FAILED',
          actorId: user.id,
          actorRole: user.role,
          targetUserId: user.id,
          ...requestMeta(req),
          metadata: { reason: block.code, portal: portalRaw || null },
        });
        res.status(403).json(block);
        return;
      }
    }

    loginLimiter.reset(identifierKey);

    // Opportunistic rehash if the stored hash uses outdated parameters.
    if (passwordNeedsRehash(user.passwordHash)) {
      const rehashed = await hashPassword(password);
      db.prepare("UPDATE users SET passwordHash = ?, updatedAt = datetime('now') WHERE id = ?").run(rehashed, user.id);
      user.passwordHash = rehashed;
    }

    if (user.role === 'student') {
      const systemNo = parseSystemNo(req.body?.systemNo);
      if (systemNo && systemNo !== Number(user.systemNo)) {
        db.prepare("UPDATE users SET systemNo = ?, updatedAt = datetime('now') WHERE id = ?").run(systemNo, user.id);
        user.systemNo = systemNo;
      }
    }

    db.prepare("UPDATE users SET lastLoginAt = datetime('now') WHERE id = ?").run(user.id);

    issueSession(user, req, res);

    logAudit({
      eventType: 'LOGIN_SUCCESS',
      actorId: user.id,
      actorRole: user.role,
      targetUserId: user.id,
      ...requestMeta(req),
      metadata: { role: user.role, portal: portalRaw || null },
    });

    res.json({ success: true, user: safeUserResponse(user) });
  })
);
// ─── Refresh / logout / me ───────────────────────────────────────────────────

router.post(
  '/refresh',
  wrap(async (req, res) => {
    const rotated = rotateRefreshToken(req.cookies?.[REFRESH_COOKIE], requestMeta(req));
    if (!rotated) {
      clearAuthCookies(res);
      res.status(401).json({ error: 'Session expired. Sign in again.', code: 'SESSION_INVALIDATED' });
      return;
    }

    const user = findUserById(rotated.userId);
    if (!user || user.status !== 'active') {
      revokeSession(rotated.sessionId);
      clearAuthCookies(res);
      res.status(401).json({ error: 'Session is no longer valid.', code: 'SESSION_INVALIDATED' });
      return;
    }

    const accessToken = signAccessToken(
      { id: user.id, role: user.role, tokenVersion: Number(user.tokenVersion) },
      rotated.sessionId
    );
    setAuthCookies(res, { accessToken, refreshToken: rotated.refreshToken });

    res.json({ success: true, user: safeUserResponse(user) });
  })
);

router.post('/logout', (req: Request, res: Response): void => {
  const token = req.cookies?.['proctify_at'];

  // Logout is intentionally idempotent: invalid or expired cookies still clear locally.
  if (token) {
    try {
      const payload = verifyAccessToken(token);
      revokeSession(payload.sid);
      const user = findUserById(payload.sub);
      logAudit({
        eventType: 'LOGOUT',
        actorId: payload.sub,
        actorRole: user?.role ?? null,
        targetUserId: payload.sub,
        ...requestMeta(req),
      });
    } catch {
      // Expired/invalid token: nothing server-side to revoke.
    }
  }

  clearAuthCookies(res);
  res.json({ success: true });
});

router.get('/me', authenticate, (req: Request, res: Response): void => {
  const user = (req as AuthRequest).user;
  if (!user) {
    res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    return;
  }
  const { tokenVersion: _tokenVersion, ...safe } = user;
  res.json({ user: safe });
});

// ─── Password change ─────────────────────────────────────────────────────────

router.post(
  '/password',
  authenticate,
  wrap(async (req, res) => {
    const user = (req as AuthRequest).user!;
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (!currentPassword || !newPassword) {
      res.status(400).json({ error: 'Current and new password are required.', code: 'VALIDATION_ERROR' });
      return;
    }

    const row = findUserById(user.id);
    const currentValid = await verifyPassword(currentPassword, row?.passwordHash);
    if (!row || !currentValid) {
      logAudit({
        eventType: 'PASSWORD_CHANGED',
        actorId: user.id,
        actorRole: user.role,
        targetUserId: user.id,
        ...requestMeta(req),
        metadata: { success: false, reason: 'invalid_current_password' },
      });
      res.status(401).json({ error: 'Current password is incorrect.', code: 'INVALID_CREDENTIALS' });
      return;
    }

    const policyError = validatePassword(newPassword, {
      rollNo: row.rollNo,
      email: row.email,
      name: row.name,
    });
    if (policyError) {
      res.status(400).json({ error: policyError, code: 'WEAK_PASSWORD' });
      return;
    }
    if (await verifyPassword(newPassword, row.passwordHash)) {
      res.status(400).json({ error: 'New password must differ from the current password.', code: 'PASSWORD_REUSED' });
      return;
    }

    const newHash = await hashPassword(newPassword);
    db.prepare(
      "UPDATE users SET passwordHash = ?, mustChangePassword = 0, tokenVersion = tokenVersion + 1, updatedAt = datetime('now') WHERE id = ?"
    ).run(newHash, row.id);

    // Invalidate every existing session, then issue a fresh one for this device.
    revokeAllSessions(row.id);
    const refreshed = findUserById(row.id)!;
    issueSession(refreshed, req, res);

    logAudit({
      eventType: 'PASSWORD_CHANGED',
      actorId: row.id,
      actorRole: row.role,
      targetUserId: row.id,
      ...requestMeta(req),
      metadata: { success: true, sessionsRevoked: true },
    });

    res.json({ success: true, message: 'Password updated. Other sessions were signed out.' });
  })
);

// ─── Account activation (admin-imported candidates) ──────────────────────────

router.post(
  '/activate',
  wrap(async (req, res) => {
    const token = req.body?.token;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    const userId = inspectAccountToken(token, 'invite');
    if (!userId) {
      res.status(400).json({ error: 'This activation link is invalid or has expired.', code: 'INVALID_TOKEN' });
      return;
    }

    const user = findUserById(userId);
    // Administrator accounts can never be activated through an invite token.
    if (!user || user.role === 'admin') {
      res.status(400).json({ error: 'This activation link is invalid or has expired.', code: 'INVALID_TOKEN' });
      return;
    }
    if (user.status === 'suspended' || user.status === 'rejected') {
      res.status(403).json({ error: 'This account is not eligible for activation.', code: 'ACCOUNT_INACTIVE' });
      return;
    }

    const policyError = validatePassword(password, { rollNo: user.rollNo, email: user.email, name: user.name });
    if (policyError) {
      // Token is only consumed after the password passes policy.
      res.status(400).json({ error: policyError, code: 'WEAK_PASSWORD' });
      return;
    }

    if (consumeAccountToken(token, 'invite') !== user.id) {
      res.status(400).json({ error: 'This activation link is invalid or has expired.', code: 'INVALID_TOKEN' });
      return;
    }

    const newHash = await hashPassword(password);
    db.prepare(
      "UPDATE users SET passwordHash = ?, mustChangePassword = 0, updatedAt = datetime('now') WHERE id = ?"
    ).run(newHash, user.id);

    logAudit({
      eventType: 'ACCOUNT_ACTIVATED',
      actorId: user.id,
      actorRole: 'student',
      targetUserId: user.id,
      ...requestMeta(req),
      metadata: { status: user.status },
    });

    res.json({
      success: true,
      status: user.status,
      message:
        user.status === 'active'
          ? 'Account activated. You can sign in now.'
          : 'Password set. Your account is still awaiting administrator approval.',
    });
  })
);

// ─── Password reset (administrator-mediated) ─────────────────────────────────

router.post(
  '/password-reset/request',
  wrap(async (req, res) => {
    const ip = clientIp(req);
    resetLimiter.recordFailure(`reset:${ip}`);

    const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
    if (!identifier) {
      res.status(400).json({ error: 'Enter your roll number or email.', code: 'VALIDATION_ERROR' });
      return;
    }

    const user = findUserByEmailOrRoll(identifier);
    if (user) {
      // No email transport is configured in Phase 1. The request is recorded so an
      // administrator can issue a one-time reset token from the admin dashboard.
      logAudit({
        eventType: 'PASSWORD_RESET_REQUESTED',
        actorId: user.id,
        actorRole: user.role,
        targetUserId: user.id,
        ...requestMeta(req),
        metadata: { delivery: 'administrator' },
      });
    }

    // Always the same response — does not reveal whether the account exists.
    res.json({
      success: true,
      message: 'Request received. Contact your examination administrator to receive a one-time reset link.',
    });
  })
);

router.post(
  '/password-reset/confirm',
  wrap(async (req, res) => {
    const token = req.body?.token;
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    const userId = inspectAccountToken(token, 'password_reset');
    if (!userId) {
      res.status(400).json({ error: 'This reset link is invalid or has expired.', code: 'INVALID_TOKEN' });
      return;
    }

    const user = findUserById(userId);
    if (!user) {
      res.status(400).json({ error: 'This reset link is invalid or has expired.', code: 'INVALID_TOKEN' });
      return;
    }

    const policyError = validatePassword(newPassword, { rollNo: user.rollNo, email: user.email, name: user.name });
    if (policyError) {
      res.status(400).json({ error: policyError, code: 'WEAK_PASSWORD' });
      return;
    }

    if (consumeAccountToken(token, 'password_reset') !== user.id) {
      res.status(400).json({ error: 'This reset link is invalid or has expired.', code: 'INVALID_TOKEN' });
      return;
    }

    const newHash = await hashPassword(newPassword);
    db.prepare(
      "UPDATE users SET passwordHash = ?, mustChangePassword = 0, tokenVersion = tokenVersion + 1, updatedAt = datetime('now') WHERE id = ?"
    ).run(newHash, user.id);
    revokeAllSessions(user.id);

    logAudit({
      eventType: 'PASSWORD_RESET_COMPLETED',
      actorId: user.id,
      actorRole: user.role,
      targetUserId: user.id,
      ...requestMeta(req),
      metadata: { sessionsRevoked: true },
    });

    res.json({ success: true, message: 'Password reset. Sign in with your new password.' });
  })
);

export default router;
