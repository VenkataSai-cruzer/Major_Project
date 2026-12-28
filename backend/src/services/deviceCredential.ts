import crypto from 'crypto';
import { verifyPassword } from './passwords';

/**
 * Device/agent credentials are 32-byte random tokens, not human passwords.
 * Bcrypt (rounds 12) per exam request was the load bottleneck: 120 students
 * answering at once each paid a full password-hash verification. For a
 * high-entropy token, SHA-256 is the right hash (same as enrollment and
 * handoff codes already use) — fast, and still one-way if the DB leaks.
 * Legacy bcrypt hashes keep working and are upgraded on first good verify.
 */
const PREFIX = 'sha256:';

export function hashDeviceCredential(credential: string): string {
  return PREFIX + crypto.createHash('sha256').update(credential).digest('hex');
}

export async function verifyDeviceCredential(
  secret: string,
  stored: string | null | undefined
): Promise<{ valid: boolean; legacy: boolean }> {
  if (stored && stored.startsWith(PREFIX)) {
    const expected = Buffer.from(stored.slice(PREFIX.length), 'hex');
    const actual = crypto.createHash('sha256').update(secret).digest();
    const valid = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    return { valid, legacy: false };
  }
  if (!stored) {
    // Comparable work for unknown devices (no existence probing).
    crypto.createHash('sha256').update(secret || 'missing').digest();
    return { valid: false, legacy: false };
  }
  // Legacy bcrypt hash from before this change.
  const valid = await verifyPassword(secret, stored);
  return { valid, legacy: valid };
}
