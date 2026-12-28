import { randomUUID as uuid } from 'node:crypto';
import db from '../db/database';
import type { UserRole } from '../lib/types';

export type AuditEventType =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILED'
  | 'LOGOUT'
  | 'ACCOUNT_CREATED'
  | 'REGISTRATION_SUBMITTED'
  | 'REGISTRATION_APPROVED'
  | 'REGISTRATION_REJECTED'
  | 'ACCOUNT_ACTIVATED'
  | 'ACCOUNT_SUSPENDED'
  | 'ACCOUNT_RESTORED'
  | 'ACCOUNT_ACTIVATION_TOKEN_ISSUED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_RESET_TOKEN_ISSUED'
  | 'PASSWORD_RESET_COMPLETED'
  | 'ROLE_CHANGED'
  | 'CANDIDATE_IMPORT_COMPLETED'
  | 'SESSION_REFRESHED'
  | 'SESSION_REVOKED'
  | 'EXAM_CONTROL'
  | 'EXAM_NETWORK_DENIED'
  | 'EXAM_WORKSTATION_DENIED'
  | 'EXAM_CANDIDATES_ASSIGNED'
  | 'EXAM_CANDIDATE_UNASSIGNED'
  | 'EXAM_CREATED'
  | 'EXAM_UPDATED'
  | 'EXAM_STATUS_CHANGED'
  | 'EXAM_SESSION_SUBMITTED'
  | 'EXAM_VIOLATION_RECORDED'
  | 'EXAM_RESULT_PUBLISHED'
  | 'EXAM_RESULTS_GENERATED'
  | 'EXAM_RESULTS_EXPORTED'
  | 'CERTIFICATES_ZIP_DOWNLOADED'
  | 'DEVICE_REGISTERED'
  | 'DEVICE_APPROVED'
  | 'DEVICE_REVOKED'
  | 'DEVICE_CREDENTIAL_ROTATED'
  | 'DEVICE_AUTH_FAILED'
  | 'EQUIPMENT_REGISTERED'
  | 'EQUIPMENT_UPDATED'
  | 'EQUIPMENT_POLL_COMPLETED'
  | 'CCTV_REGISTERED'
  | 'CCTV_UPDATED'
  | 'CCTV_POLL_COMPLETED'
  | 'INFRA_NETWORK_PROFILE_CREATED'
  | 'INFRA_NETWORK_PROFILE_UPDATED'
  | 'INFRA_NETWORK_PROFILE_ACTIVATED'
  | 'BACKUP_CREATED'
  | 'BACKUP_FAILED'
  | 'BACKUP_RESTORED'
  | 'INFRA_NETWORK_PROFILE_ROLLED_BACK'
  | 'INFRA_NETWORK_PROFILE_VALIDATION_FAILED'
  | 'SETUP_COMPLETE';

const SENSITIVE_KEY = /pass|secret|token|hash|cookie|authorization|otp|csrf/i;
const MAX_STRING = 500;

/**
 * Strip anything that could be a credential before it reaches persistent storage.
 * Nested objects are kept only one level deep and only for primitive values.
 */
export function sanitizeMetadata(input: unknown, depth = 0): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input) || depth > 2) return output;

  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
      output[key] = value;
    } else if (typeof value === 'string') {
      output[key] = value.slice(0, MAX_STRING);
    } else if (value && typeof value === 'object' && !Array.isArray(value) && depth < 2) {
      output[key] = sanitizeMetadata(value, depth + 1);
    } else if (Array.isArray(value) && depth === 0) {
      output[key] = value
        .filter((entry) => ['string', 'number', 'boolean'].includes(typeof entry))
        .slice(0, 20)
        .map((entry) => (typeof entry === 'string' ? entry.slice(0, MAX_STRING) : entry));
    }
  }
  return output;
}

export interface AuditEntry {
  eventType: AuditEventType;
  actorId?: string | null;
  actorRole?: UserRole | 'system' | null;
  targetUserId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Append an audit event. Audit failure must never break the request, but it is
 * surfaced on stderr so operations can notice a broken audit trail.
 */
export function logAudit(entry: AuditEntry): void {
  try {
    db.prepare(
      `INSERT INTO audit_logs (id, eventType, actorId, actorRole, targetUserId, ip, userAgent, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      uuid(),
      entry.eventType,
      entry.actorId ?? null,
      entry.actorRole ?? null,
      entry.targetUserId ?? null,
      entry.ip ? String(entry.ip).slice(0, 64) : null,
      entry.userAgent ? String(entry.userAgent).slice(0, 300) : null,
      JSON.stringify(sanitizeMetadata(entry.metadata))
    );
  } catch (error) {
    console.error('Audit log write failed:', error instanceof Error ? error.message : 'unknown error');
  }
}

export function requestMeta(req: { ip?: string; headers?: Record<string, unknown> }): {
  ip: string | null;
  userAgent: string | null;
} {
  const header = req.headers?.['user-agent'];
  return {
    ip: req.ip ? String(req.ip).slice(0, 64) : null,
    userAgent: typeof header === 'string' ? header.slice(0, 300) : null,
  };
}
