import { Request, Response, NextFunction } from 'express';
import db from '../db/database';
import { config } from '../config/env';
import { verifyAccessToken } from '../services/tokens';
import { isExamNetworkAllowed } from './examNetwork';
import { extractClientIp } from '../utils/network';
import { logAudit, requestMeta } from '../services/audit';
import type { AccountStatus, SafeUser, UserRole } from '../lib/types';
import type { UserRow } from '../lib/types';

export interface AuthenticatedUser extends SafeUser {
  tokenVersion: number;
}

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
  sessionId?: string;
  /** Verified lab computer (Phase 3), set by requireStudentExamDevice. */
  device?: { id: string; deviceId: string; name: string; labRoom: string };
}

function readToken(req: Request): string | null {
  const cookieToken = (req as Request & { cookies?: Record<string, string> }).cookies?.['proctify_at'];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) return cookieToken;

  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    const value = header.slice(7).trim();
    if (value.length > 0) return value;
  }
  return null;
}

function loadActiveUser(userId: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
}

/**
 * Central authentication gate. The client never supplies identity: the user record,
 * role and status are always re-read from the database.
 */
export const authenticate = (req: AuthRequest, res: Response, next: NextFunction): void => {
  const token = readToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    return;
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    res.status(401).json({ error: 'Your session is invalid or has expired.', code: 'TOKEN_INVALID' });
    return;
  }

  const user = loadActiveUser(payload.sub);
  if (!user) {
    res.status(401).json({ error: 'Your session is invalid or has expired.', code: 'TOKEN_INVALID' });
    return;
  }

  if (user.status !== 'active') {
    res.status(403).json({
      error:
        user.status === 'pending'
          ? 'Your account is awaiting administrator approval.'
          : 'Your account is not active. Contact an administrator.',
      code: 'ACCOUNT_INACTIVE',
      status: user.status,
    });
    return;
  }

  // Password change / forced invalidation bumps the token version.
  if (Number(user.tokenVersion) !== payload.tv) {
    res.status(401).json({ error: 'Your session has been invalidated. Sign in again.', code: 'SESSION_INVALIDATED' });
    return;
  }

  const session = db
    .prepare('SELECT revokedAt, expiresAt FROM auth_sessions WHERE id = ?')
    .get(payload.sid) as { revokedAt: string | null; expiresAt: number } | undefined;

  if (!session || session.revokedAt || Number(session.expiresAt) <= Date.now()) {
    res.status(401).json({ error: 'Your session has been revoked. Sign in again.', code: 'SESSION_INVALIDATED' });
    return;
  }

  // Teaching staff operate the examination console from the laboratory network
  // only (a lab workstation or the lab server itself). Administrators are exempt
  // so infrastructure can be managed remotely; students are gated per-route and
  // per-socket on top of this.
  if (user.role === 'teacher') {
    const clientIp = extractClientIp(req, config.trustedProxies || []);
    if (!isExamNetworkAllowed(clientIp)) {
      logAudit({
        eventType: 'EXAM_NETWORK_DENIED',
        actorId: user.id,
        actorRole: 'teacher',
        targetUserId: null,
        ...requestMeta(req),
        metadata: { channel: 'rest', scope: 'staff', method: req.method, path: req.path },
      });
      res.status(403).json({
        error: 'Staff access is only permitted from the laboratory network.',
        code: 'EXAM_UNAUTHORIZED_NETWORK',
        detail: 'Connect from a laboratory computer or the laboratory server.',
      });
      return;
    }
  }

  // Temporary-password gate (server-side, staff/admin only): until the
  // password is changed, only self view, password change and logout are
  // reachable. Students have no login/password at all — the lobby issues
  // their session from device + seat assignment — so this never applies.
  if (user.mustChangePassword && user.role !== 'student') {
    const path = `${req.baseUrl || ''}${req.path || ''}`;
    const allowed = ['/api/auth/me', '/api/auth/password', '/api/auth/logout'];
    if (!allowed.includes(path)) {
      res.status(403).json({
        error: 'You must change your temporary password before continuing.',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
      return;
    }
  }

  req.user = {
    id: user.id,
    name: user.name,
    rollNo: user.rollNo,
    email: user.email ?? null,
    department: user.department ?? '',
    systemNo: Number(user.systemNo) || 0,
    role: user.role,
    status: user.status as AccountStatus,
    mustChangePassword: !!user.mustChangePassword,
    createdAt: user.createdAt,
    tokenVersion: Number(user.tokenVersion),
  };
  req.sessionId = payload.sid;
  next();
};

export const requireRole =
  (...roles: UserRole[]) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.', code: 'FORBIDDEN' });
      return;
    }
    next();
  };

export const requireAdmin = requireRole('admin');
export const requireTeacher = requireRole('teacher', 'admin');
export const requireStudent = requireRole('student');
export const requireTeacherOrAdmin = requireRole('teacher', 'admin');

export function isAdmin(req: AuthRequest): boolean {
  return req.user?.role === 'admin';
}
