import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { randomUUID as uuid } from 'node:crypto';
import type { Response } from 'express';
import db from '../db/database';
import { config } from '../config/env';
import type { UserRole } from '../lib/types';

export const ACCESS_COOKIE = 'proctify_at';
export const REFRESH_COOKIE = 'proctify_rt';
export const REFRESH_COOKIE_PATH = '/api/auth';

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  tv: number;
  sid: string;
}

export interface SessionRow {
  id: string;
  userId: string;
  refreshTokenHash: string;
  expiresAt: number;
  revokedAt: string | null;
  ip: string | null;
  userAgent: string | null;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

// ─── Access tokens ───────────────────────────────────────────────────────────

export function signAccessToken(
  user: { id: string; role: UserRole; tokenVersion: number },
  sessionId: string
): string {
  return jwt.sign({ role: user.role, tv: user.tokenVersion, sid: sessionId }, config.jwtSecret, {
    subject: user.id,
    expiresIn: config.accessTokenTtlSeconds,
    issuer: config.jwtIssuer,
    audience: config.jwtAudience,
    algorithm: 'HS256',
    jwtid: uuid(),
  });
}

/** Verifies signature, expiry, issuer and audience. Throws on any failure. */
export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, config.jwtSecret, {
    algorithms: ['HS256'],
    issuer: config.jwtIssuer,
    audience: config.jwtAudience,
  }) as jwt.JwtPayload;

  if (
    !decoded ||
    typeof decoded.sub !== 'string' ||
    typeof decoded.sid !== 'string' ||
    typeof decoded.tv !== 'number' ||
    typeof decoded.role !== 'string'
  ) {
    throw new Error('Malformed access token');
  }

  return {
    sub: decoded.sub,
    role: decoded.role as UserRole,
    tv: decoded.tv,
    sid: decoded.sid,
  };
}

// ─── Refresh sessions ────────────────────────────────────────────────────────

export interface SessionMeta {
  ip?: string | null;
  userAgent?: string | null;
}

export function createSession(userId: string, meta: SessionMeta = {}): {
  sessionId: string;
  refreshToken: string;
} {
  const sessionId = uuid();
  const secret = crypto.randomBytes(48).toString('base64url');
  const expiresAt = Date.now() + config.refreshTokenTtlSeconds * 1000;

  db.prepare(
    `INSERT INTO auth_sessions (id, userId, refreshTokenHash, userAgent, ip, expiresAt)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    sessionId,
    userId,
    hashToken(secret),
    meta.userAgent ? meta.userAgent.slice(0, 300) : null,
    meta.ip ? meta.ip.slice(0, 64) : null,
    expiresAt
  );

  return { sessionId, refreshToken: `${sessionId}.${secret}` };
}

function parseRefreshToken(raw: unknown): { sessionId: string; secret: string } | null {
  if (typeof raw !== 'string' || raw.length < 20 || raw.length > 300) return null;
  const separator = raw.indexOf('.');
  if (separator <= 0 || separator === raw.length - 1) return null;
  const sessionId = raw.slice(0, separator);
  const secret = raw.slice(separator + 1);
  if (!/^[0-9a-f-]{36}$/i.test(sessionId) || secret.length < 20) return null;
  return { sessionId, secret };
}

export function verifyRefreshToken(raw: unknown): { session: SessionRow; userId: string } | null {
  const parsed = parseRefreshToken(raw);
  if (!parsed) return null;

  const session = db.prepare('SELECT * FROM auth_sessions WHERE id = ?').get(parsed.sessionId) as
    | SessionRow
    | undefined;
  if (!session) return null;
  if (session.revokedAt) return null;
  if (Number(session.expiresAt) <= Date.now()) return null;
  if (!safeEqualHex(session.refreshTokenHash, hashToken(parsed.secret))) return null;

  return { session, userId: session.userId };
}

/** Rotates the refresh secret. Returns null when the presented token is not valid. */
export function rotateRefreshToken(
  raw: unknown,
  meta: SessionMeta = {}
): { userId: string; sessionId: string; refreshToken: string } | null {
  const verified = verifyRefreshToken(raw);
  if (!verified) return null;

  const secret = crypto.randomBytes(48).toString('base64url');
  const expiresAt = Date.now() + config.refreshTokenTtlSeconds * 1000;

  const result = db
    .prepare(
      `UPDATE auth_sessions
       SET refreshTokenHash = ?, expiresAt = ?, lastUsedAt = datetime('now'), ip = ?, userAgent = ?
       WHERE id = ? AND revokedAt IS NULL`
    )
    .run(
      hashToken(secret),
      expiresAt,
      meta.ip ? meta.ip.slice(0, 64) : verified.session.ip,
      meta.userAgent ? meta.userAgent.slice(0, 300) : verified.session.userAgent,
      verified.session.id
    );

  if (result.changes !== 1) return null;

  return {
    userId: verified.userId,
    sessionId: verified.session.id,
    refreshToken: `${verified.session.id}.${secret}`,
  };
}

export function revokeSession(sessionId: string): void {
  db.prepare("UPDATE auth_sessions SET revokedAt = datetime('now') WHERE id = ? AND revokedAt IS NULL").run(
    sessionId
  );
}

export function revokeAllSessions(userId: string, exceptSessionId?: string): void {
  if (exceptSessionId) {
    db.prepare(
      "UPDATE auth_sessions SET revokedAt = datetime('now') WHERE userId = ? AND id <> ? AND revokedAt IS NULL"
    ).run(userId, exceptSessionId);
  } else {
    db.prepare("UPDATE auth_sessions SET revokedAt = datetime('now') WHERE userId = ? AND revokedAt IS NULL").run(
      userId
    );
  }
}

export function isSessionActive(sessionId: string): boolean {
  const row = db
    .prepare('SELECT revokedAt, expiresAt FROM auth_sessions WHERE id = ?')
    .get(sessionId) as { revokedAt: string | null; expiresAt: number } | undefined;
  return !!row && !row.revokedAt && Number(row.expiresAt) > Date.now();
}

// ─── One-time account tokens ─────────────────────────────────────────────────

export type AccountTokenPurpose = 'invite' | 'password_reset';

export function createAccountToken(
  userId: string,
  purpose: AccountTokenPurpose,
  ttlMs: number,
  createdBy?: string | null
): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + ttlMs;

  db.transaction(() => {
    // Only one live token per purpose at a time.
    db.prepare(
      "UPDATE account_tokens SET usedAt = datetime('now') WHERE userId = ? AND purpose = ? AND usedAt IS NULL"
    ).run(userId, purpose);
    db.prepare(
      `INSERT INTO account_tokens (id, userId, tokenHash, purpose, expiresAt, createdBy)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(uuid(), userId, hashToken(token), purpose, expiresAt, createdBy ?? null);
  })();

  return { token, expiresAt };
}

/** Validates a one-time token without consuming it (used before password policy checks). */
export function inspectAccountToken(token: unknown, purpose: AccountTokenPurpose): string | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;

  const row = db
    .prepare('SELECT userId, expiresAt, usedAt FROM account_tokens WHERE tokenHash = ? AND purpose = ?')
    .get(hashToken(token), purpose) as
    | { userId: string; expiresAt: number; usedAt: string | null }
    | undefined;

  if (!row || row.usedAt || Number(row.expiresAt) <= Date.now()) return null;
  return row.userId;
}

/** Marks a token used (single use) and returns the owning user id. */
export function consumeAccountToken(token: unknown, purpose: AccountTokenPurpose): string | null {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) return null;

  const row = db
    .prepare(
      `SELECT id, userId, expiresAt, usedAt FROM account_tokens
       WHERE tokenHash = ? AND purpose = ?`
    )
    .get(hashToken(token), purpose) as
    | { id: string; userId: string; expiresAt: number; usedAt: string | null }
    | undefined;

  if (!row || row.usedAt || Number(row.expiresAt) <= Date.now()) return null;

  const result = db
    .prepare("UPDATE account_tokens SET usedAt = datetime('now') WHERE id = ? AND usedAt IS NULL")
    .run(row.id);
  if (result.changes !== 1) return null;

  return row.userId;
}

// ─── Cookies ─────────────────────────────────────────────────────────────────

const cookieBase = () => ({
  httpOnly: true as const,
  secure: config.cookieSecure,
  sameSite: 'lax' as const,
});

export function setAuthCookies(res: Response, tokens: { accessToken: string; refreshToken: string }): void {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    ...cookieBase(),
    path: '/',
    maxAge: config.accessTokenTtlSeconds * 1000,
  });
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
    ...cookieBase(),
    path: REFRESH_COOKIE_PATH,
    maxAge: config.refreshTokenTtlSeconds * 1000,
  });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(ACCESS_COOKIE, { ...cookieBase(), path: '/' });
  res.clearCookie(REFRESH_COOKIE, { ...cookieBase(), path: REFRESH_COOKIE_PATH });
}

export function readCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
