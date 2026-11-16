import bcrypt from 'bcryptjs';
import { config } from '../config/env';

const COMMON_PASSWORDS = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'passw0rd',
  '123456789',
  '1234567890',
  '12345678910',
  'qwerty12345',
  'qwertyuiop',
  'admin123',
  'administrator',
  'administrator1',
  'letmein123',
  'welcome123',
  'changeme123',
  'proctify123',
  'secureassess',
  'student123',
  'teacher123',
]);

let dummyHash: string | null = null;

/** Constant-work comparison target used when an account does not exist. */
export function getDummyHash(): string {
  if (!dummyHash) {
    dummyHash = bcrypt.hashSync('proctify-dummy-password-never-used', config.bcryptRounds);
  }
  return dummyHash;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, config.bcryptRounds);
}

export async function verifyPassword(password: string, hash: string | null | undefined): Promise<boolean> {
  if (!hash) {
    // Burn comparable time so account existence is not revealed by timing.
    await bcrypt.compare(password, getDummyHash());
    return false;
  }
  return bcrypt.compare(password, hash);
}

export function passwordNeedsRehash(hash: string | null): boolean {
  if (!hash) return true;
  try {
    return bcrypt.getRounds(hash) < config.bcryptRounds;
  } catch {
    return true;
  }
}

export interface PasswordContext {
  rollNo?: string;
  email?: string | null;
  name?: string;
}

/** Backend password policy. Returns a human-readable error or null when acceptable. */
export function validatePassword(password: unknown, context: PasswordContext = {}): string | null {
  if (typeof password !== 'string' || password.length === 0) return 'Password is required.';
  if (password.length < 10) return 'Password must be at least 10 characters long.';
  if (password.length > 128) return 'Password must be at most 128 characters long.';
  if (password.trim().length === 0) return 'Password cannot contain only whitespace.';

  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return 'Choose a less common password.';

  const rollNo = (context.rollNo || '').toLowerCase();
  if (rollNo.length >= 4 && lower.includes(rollNo)) return 'Password must not contain your roll number.';

  const emailLocal = (context.email || '').split('@')[0]?.toLowerCase() || '';
  if (emailLocal.length >= 4 && lower.includes(emailLocal)) return 'Password must not contain your email address.';

  const nameParts = (context.name || '').toLowerCase().split(/\s+/).filter((part) => part.length >= 4);
  if (nameParts.some((part) => lower.includes(part))) return 'Password must not contain your name.';

  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must include at least one letter and one number.';
  }

  return null;
}
