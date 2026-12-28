import crypto from 'crypto';
import { randomUUID as uuid } from 'node:crypto';
import db from '../../db/database';
import { hashDeviceCredential } from '../../services/deviceCredential';
import { normalizeIp, parseIp } from '../../utils/cidr';
import type { DeviceRow, DeviceSummary } from '../../services/deviceIdentity';
import { toDeviceSummary } from '../../services/deviceIdentity';

export class DeviceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = 'DeviceError';
  }
}

export interface DeviceInput {
  deviceId?: unknown;
  name?: unknown;
  labRoom?: unknown;
  assignedIp?: unknown;
  credential?: unknown;
}

const DEVICE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const MIN_CREDENTIAL_LENGTH = 32;

function readRow(id: string): DeviceRow | undefined {
  return db.prepare('SELECT * FROM lab_devices WHERE id = ?').get(id) as DeviceRow | undefined;
}

function normalizeDeviceInput(input: DeviceInput): {
  deviceId: string;
  name: string;
  labRoom: string;
  assignedIp: string | null;
} {
  const deviceId = typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
  if (!DEVICE_ID_PATTERN.test(deviceId)) {
    throw new DeviceError(
      'VALIDATION_ERROR',
      'Device ID must be 3–64 characters using letters, digits, dots, dashes, underscores or colons.'
    );
  }

  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 80) {
    throw new DeviceError('VALIDATION_ERROR', 'Device name must be between 2 and 80 characters.');
  }

  const labRoom = typeof input.labRoom === 'string' ? input.labRoom.trim().slice(0, 80) : '';

  let assignedIp: string | null = null;
  if (typeof input.assignedIp === 'string' && input.assignedIp.trim()) {
    const raw = input.assignedIp.trim();
    if (raw.includes('/') || !parseIp(raw)) {
      throw new DeviceError('VALIDATION_ERROR', 'Assigned IP must be a single IPv4 or IPv6 address.');
    }
    assignedIp = normalizeIp(raw);
  }

  return { deviceId, name, labRoom, assignedIp };
}

function normalizeCredential(value: unknown): string {
  if (typeof value !== 'string' || value.length < MIN_CREDENTIAL_LENGTH || value.length > 200) {
    throw new DeviceError(
      'VALIDATION_ERROR',
      `Device credential must be between ${MIN_CREDENTIAL_LENGTH} and 200 characters.`
    );
  }
  if (value.trim().length !== value.length) {
    throw new DeviceError('VALIDATION_ERROR', 'Device credential must not begin or end with whitespace.');
  }
  return value;
}

function assertDeviceIdAvailable(deviceId: string): void {
  const existing = db
    .prepare('SELECT id FROM lab_devices WHERE lower(deviceId) = lower(?) LIMIT 1')
    .get(deviceId) as { id: string } | undefined;
  if (existing) {
    throw new DeviceError('DUPLICATE_DEVICE_ID', 'A computer with this device ID already exists.', 409);
  }
}

export function listDevices(): DeviceSummary[] {
  const rows = db
    .prepare("SELECT * FROM lab_devices ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, createdAt DESC")
    .all() as DeviceRow[];
  return rows.map(toDeviceSummary);
}

export function getDevice(id: string): DeviceSummary {
  const row = readRow(id);
  if (!row) throw new DeviceError('NOT_FOUND', 'Computer not found.', 404);
  return toDeviceSummary(row);
}

export async function createDevice(input: DeviceInput, actorId: string): Promise<DeviceSummary> {
  const value = normalizeDeviceInput(input);
  const credential = normalizeCredential(input.credential);
  assertDeviceIdAvailable(value.deviceId);

  const credentialHash = hashDeviceCredential(credential);
  const id = uuid();

  try {
    db.prepare(
      `INSERT INTO lab_devices
         (id, deviceId, name, labRoom, assignedIp, status, credentialHash, createdBy, updatedAt)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, datetime('now'))`
    ).run(id, value.deviceId, value.name, value.labRoom, value.assignedIp, credentialHash, actorId);
  } catch (error) {
    if (error instanceof Error && error.message.includes('UNIQUE')) {
      throw new DeviceError('DUPLICATE_DEVICE_ID', 'A computer with this device ID already exists.', 409);
    }
    throw error;
  }

  return getDevice(id);
}

export function approveDevice(id: string, actorId: string): DeviceSummary {
  const row = readRow(id);
  if (!row) throw new DeviceError('NOT_FOUND', 'Computer not found.', 404);
  if (row.status !== 'pending') {
    throw new DeviceError('INVALID_STATE', 'Only pending computers can be approved.', 409);
  }

  db.prepare(
    `UPDATE lab_devices
        SET status = 'approved', approvedBy = ?, approvedAt = datetime('now'), updatedAt = datetime('now')
      WHERE id = ?`
  ).run(actorId, id);

  return getDevice(id);
}

export function revokeDevice(id: string, _actorId: string): DeviceSummary {
  const row = readRow(id);
  if (!row) throw new DeviceError('NOT_FOUND', 'Computer not found.', 404);
  if (row.status === 'revoked') {
    throw new DeviceError('INVALID_STATE', 'Computer is already revoked.', 409);
  }

  db.prepare(
    `UPDATE lab_devices
        SET status = 'revoked', revokedAt = datetime('now'), updatedAt = datetime('now')
      WHERE id = ?`
  ).run(id);

  return getDevice(id);
}

/**
 * Rotate the credential. The old credential stops working immediately; the
 * device keeps its current status (rotation never restores a revoked device).
 */
export async function rotateDeviceCredential(id: string, input: DeviceInput): Promise<DeviceSummary> {
  const row = readRow(id);
  if (!row) throw new DeviceError('NOT_FOUND', 'Computer not found.', 404);

  const credential = normalizeCredential(input.credential);
  const credentialHash = hashDeviceCredential(credential);

  db.prepare(
    `UPDATE lab_devices
        SET credentialHash = ?, credentialVersion = credentialVersion + 1, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(credentialHash, id);

  return getDevice(id);
}

/**
 * Phase 3 browser enrollment. Admin bulk-creates the lab's computers; each gets
 * a one-time enrollment code (shown once, stored only as a SHA-256 hash).
 * Opening the enroll link on that PC redeems the code exactly once and the
 * server issues the long device credential to that browser. Re-issuing a code
 * and re-enrolling rotates the credential, killing any copied old one.
 * Honest limit: a browser-stored credential can be copied by a determined
 * student with devtools; session device-binding + one-window lease + audit
 * contain that, and the lab agent (docs/LAB-SETUP.md) is the stronger end state.
 */
const ENROLLMENT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function randomCode(length = 16): string {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export interface EnrollmentIssue {
  device: DeviceSummary;
  enrollmentCode: string;
  enrollPath: string;
  expiresAt: string;
}

function issueCodeForRow(row: DeviceRow): EnrollmentIssue {
  const secret = randomCode(16);
  const code = `${row.deviceId}.${secret}`;
  const expiresAt = Date.now() + ENROLLMENT_TTL_MS;
  db.prepare(
    "UPDATE lab_devices SET enrollmentCodeHash = ?, enrollmentExpiresAt = ?, updatedAt = datetime('now') WHERE id = ?"
  ).run(sha256(code), expiresAt, row.id);
  return {
    device: getDevice(row.id),
    enrollmentCode: code,
    enrollPath: `/device-enroll#code=${encodeURIComponent(code)}`,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export function issueEnrollmentCode(id: string): EnrollmentIssue {
  const row = readRow(id);
  if (!row) throw new DeviceError('NOT_FOUND', 'Computer not found.', 404);
  if (row.status === 'revoked') {
    throw new DeviceError('INVALID_STATE', 'Computer is revoked. Approve a new computer instead.', 409);
  }
  return issueCodeForRow(row);
}

export interface BulkCreateResult {
  devices: Array<DeviceSummary & { enrollmentCode: string; enrollPath: string; expiresAt: string }>;
  skipped: string[];
}

/** Bulk-create a lab (default 70 PCs): LAB1-001 .. LAB1-070, each with a code. */
export async function bulkCreateDevices(input: any, actorId: string): Promise<BulkCreateResult> {
  const labRoom = typeof input?.labRoom === 'string' ? input.labRoom.trim().slice(0, 80) : '';
  const prefixRaw = typeof input?.prefix === 'string' ? input.prefix.trim().toUpperCase() : '';
  const prefix = prefixRaw.replace(/-+$/, '') || (labRoom ? labRoom.toUpperCase().replace(/[^A-Z0-9]+/g, '-') : 'LAB');
  if (!/^[A-Z0-9][A-Z0-9-]{1,30}$/.test(prefix)) {
    throw new DeviceError('VALIDATION_ERROR', 'Prefix must use letters, digits and dashes (e.g. LAB1).');
  }
  const count = Number(input?.count ?? 70);
  const startAt = Number(input?.startAt ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 200) {
    throw new DeviceError('VALIDATION_ERROR', 'Count must be between 1 and 200 computers.');
  }
  if (!Number.isInteger(startAt) || startAt < 1 || startAt > 999) {
    throw new DeviceError('VALIDATION_ERROR', 'Start number must be between 1 and 999.');
  }

  const devices: BulkCreateResult['devices'] = [];
  const skipped: string[] = [];
  for (let n = startAt; n < startAt + count; n += 1) {
    const deviceId = `${prefix}-${String(n).padStart(3, '0')}`;
    const existing = db
      .prepare('SELECT * FROM lab_devices WHERE lower(deviceId) = lower(?)')
      .get(deviceId) as DeviceRow | undefined;
    if (existing) {
      skipped.push(deviceId);
      continue;
    }
    // Placeholder credential nobody knows; enrollment replaces it.
    const placeholder = crypto.randomBytes(32).toString('hex');
    const created = await createDevice(
      { deviceId, name: `${prefix} PC ${n}`, labRoom, credential: placeholder },
      actorId
    );
    const issued = issueCodeForRow(readRow(created.id)!);
    devices.push({ ...issued.device, enrollmentCode: issued.enrollmentCode, enrollPath: issued.enrollPath, expiresAt: issued.expiresAt });
  }
  return { devices, skipped };
}

export interface RedeemedDevice {
  deviceId: string;
  name: string;
  labRoom: string;
  credential: string;
}

/** Redeem a one-time enrollment code. The code dies here, whatever happens next. */
export async function redeemEnrollmentCode(codeValue: unknown, ip: string | null): Promise<RedeemedDevice> {
  const code = typeof codeValue === 'string' ? codeValue.trim() : '';
  const dot = code.lastIndexOf('.');
  if (dot <= 0 || code.length > 120) {
    throw new DeviceError('ENROLLMENT_CODE_INVALID', 'This enrollment code is not valid. Ask your admin for a new link.', 400);
  }
  const deviceId = code.slice(0, dot);
  const row = db
    .prepare('SELECT * FROM lab_devices WHERE lower(deviceId) = lower(?)')
    .get(deviceId) as DeviceRow | undefined;
  const stored = (row as any)?.enrollmentCodeHash as string | null | undefined;
  const matches =
    !!row && !!stored &&
    crypto.timingSafeEqual(Buffer.from(sha256(code)), Buffer.from(stored.padEnd(64, '0').slice(0, 64)));
  if (!row || !matches) {
    throw new DeviceError('ENROLLMENT_CODE_INVALID', 'This enrollment code is not valid or was already used. Ask your admin for a new link.', 400);
  }
  if (row.status === 'revoked') {
    throw new DeviceError('DEVICE_NOT_APPROVED', 'This computer was revoked by the admin. It cannot enroll.', 403);
  }
  if (!row.enrollmentExpiresAt || Number(row.enrollmentExpiresAt) < Date.now()) {
    throw new DeviceError('ENROLLMENT_CODE_EXPIRED', 'This enrollment link expired. Ask your admin for a new link.', 400);
  }

  const credential = crypto.randomBytes(32).toString('hex');
  const credentialHash = hashDeviceCredential(credential);
  db.prepare(
    `UPDATE lab_devices
        SET credentialHash = ?, credentialVersion = credentialVersion + 1,
            status = 'approved', approvedAt = COALESCE(approvedAt, datetime('now')),
            enrolledAt = datetime('now'), lastSeenAt = datetime('now'), lastIp = ?,
            enrollmentCodeHash = NULL, enrollmentExpiresAt = NULL, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(credentialHash, ip ? ip.slice(0, 64) : null, row.id);

  return { deviceId: row.deviceId, name: row.name, labRoom: row.labRoom, credential };
}


/** Mark a computer as student PC or server/console (admin/teacher only). */
export function setDeviceRole(id: string, role: 'student' | 'console'): DeviceSummary {
  const row = readRow(id);
  if (!row) throw new DeviceError('NOT_FOUND', 'Computer not found.', 404);
  db.prepare("UPDATE lab_devices SET deviceRole = ?, updatedAt = datetime('now') WHERE id = ?").run(role, id);
  return getDevice(id);
}
