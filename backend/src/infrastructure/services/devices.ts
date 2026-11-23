import { v4 as uuid } from 'uuid';
import db from '../../db/database';
import { hashPassword } from '../../services/passwords';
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

  const credentialHash = await hashPassword(credential);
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
  const credentialHash = await hashPassword(credential);

  db.prepare(
    `UPDATE lab_devices
        SET credentialHash = ?, credentialVersion = credentialVersion + 1, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(credentialHash, id);

  return getDevice(id);
}
