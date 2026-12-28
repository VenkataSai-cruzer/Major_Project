import { randomUUID as uuid } from 'node:crypto';
import db from '../db/database';
import { normalizeEmail, normalizeRollNo } from '../utils/validation';
import { revokeAllSessions } from './tokens';
import { disconnectUserSockets } from '../socket/state';
import type { AccountStatus, UserRole, UserRow } from '../lib/types';

export interface CreateUserInput {
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  role: UserRole;
  status: AccountStatus;
  passwordHash: string | null;
  mustChangePassword?: boolean;
  createdBy?: string | null;
}

export function findUserById(userId: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
}

export function findUserByEmailOrRoll(identifier: string): UserRow | undefined {
  const email = normalizeEmail(identifier);
  const rollNo = normalizeRollNo(identifier);
  if (!email && !rollNo) return undefined;

  return db
    .prepare(
      `SELECT * FROM users
       WHERE (email IS NOT NULL AND trim(email) <> '' AND lower(email) = ?)
          OR upper(trim(rollNo)) = ?
       ORDER BY CASE WHEN upper(trim(rollNo)) = ? THEN 0 ELSE 1 END
       LIMIT 1`
    )
    .get(email, rollNo, rollNo) as UserRow | undefined;
}

export function isRollNoTaken(rollNo: string, excludeUserId?: string): boolean {
  const row = db
    .prepare('SELECT id FROM users WHERE upper(trim(rollNo)) = ? AND id <> ? LIMIT 1')
    .get(normalizeRollNo(rollNo), excludeUserId ?? '') as { id: string } | undefined;
  return !!row;
}

export function isEmailTaken(email: string, excludeUserId?: string): boolean {
  if (!email) return false;
  const row = db
    .prepare(
      "SELECT id FROM users WHERE email IS NOT NULL AND trim(email) <> '' AND lower(email) = ? AND id <> ? LIMIT 1"
    )
    .get(normalizeEmail(email), excludeUserId ?? '') as { id: string } | undefined;
  return !!row;
}

export function createUserRecord(input: CreateUserInput): UserRow {
  const id = uuid();
  db.prepare(
    `INSERT INTO users
       (id, name, rollNo, email, department, systemNo, role, status, passwordHash,
        mustChangePassword, tokenVersion, createdBy, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, datetime('now'))`
  ).run(
    id,
    input.name,
    normalizeRollNo(input.rollNo),
    input.email ? normalizeEmail(input.email) : null,
    input.department || '',
    input.systemNo || 0,
    input.role,
    input.status,
    input.passwordHash,
    input.mustChangePassword ? 1 : 0,
    input.createdBy ?? null
  );

  const created = findUserById(id);
  if (!created) throw new Error('Failed to create user record');
  return created;
}

export function bumpTokenVersion(userId: string): void {
  db.prepare('UPDATE users SET tokenVersion = tokenVersion + 1, updatedAt = datetime(\'now\') WHERE id = ?').run(userId);
}

/**
 * Applies an account lifecycle status. Admin accounts can never be changed through
 * this helper, so an administrator cannot be suspended or demoted via candidate APIs.
 */
export function applyAccountStatus(userId: string, status: AccountStatus): boolean {
  const result = db
    .prepare(
      "UPDATE users SET status = ?, updatedAt = datetime('now') WHERE id = ? AND role IN ('student','teacher')"
    )
    .run(status, userId);

  if (result.changes !== 1) return false;

  if (status !== 'active') {
    revokeAllSessions(userId);
    disconnectUserSockets(userId);
  }
  return true;
}

export function countUsers(where: string, ...params: unknown[]): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM users ${where}`).get(...params) as { count: number };
  return Number(row?.count) || 0;
}
