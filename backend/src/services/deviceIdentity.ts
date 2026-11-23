/**
 * Device identity for laboratory computers.
 *
 * Identity is the device credential, never the IP address. A computer is only
 * verified when it presents a credential that matches the stored one-way hash
 * and its inventory status is approved. `assignedIp` is informational only and
 * is never used to establish identity.
 */
import db from '../db/database';
import { verifyPassword } from './passwords';

export type DeviceStatus = 'pending' | 'approved' | 'revoked';

export const DEVICE_ID_HEADER = 'x-device-id';
export const DEVICE_CREDENTIAL_HEADER = 'x-device-credential';

export interface DeviceRow {
  id: string;
  deviceId: string;
  name: string;
  labRoom: string;
  assignedIp: string | null;
  status: DeviceStatus;
  credentialHash: string;
  credentialVersion: number;
  createdBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  revokedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** API-safe projection: never includes the credential hash. */
export interface DeviceSummary {
  id: string;
  deviceId: string;
  name: string;
  labRoom: string;
  assignedIp: string | null;
  status: DeviceStatus;
  credentialVersion: number;
  lastSeenAt: string | null;
  approvedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toDeviceSummary(row: DeviceRow): DeviceSummary {
  return {
    id: row.id,
    deviceId: row.deviceId,
    name: row.name,
    labRoom: row.labRoom,
    assignedIp: row.assignedIp,
    status: row.status,
    credentialVersion: Number(row.credentialVersion) || 1,
    lastSeenAt: row.lastSeenAt ?? null,
    approvedAt: row.approvedAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Device verification is active once any computer exists in the inventory.
 * Revoked records are retained, so revoking the last approved computer cannot
 * silently disable the check.
 */
export function isDeviceEnforcementActive(): boolean {
  return !!db.prepare('SELECT 1 AS present FROM lab_devices LIMIT 1').get();
}

export type DeviceAuthResult =
  | { ok: true; device: DeviceSummary }
  | { ok: false; code: 'DEVICE_UNAUTHORIZED' | 'DEVICE_NOT_APPROVED'; status: 401 | 403 };

/**
 * Verify a device credential. Missing, unknown and wrong credentials return the
 * same unauthorized result (with comparable hashing work) so callers cannot
 * probe which device IDs exist.
 */
export async function authenticateDeviceCredentials(
  deviceId: unknown,
  credential: unknown
): Promise<DeviceAuthResult> {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  const secret = typeof credential === 'string' ? credential : '';

  if (!id || id.length > 128 || secret.length === 0 || secret.length > 200) {
    await verifyPassword(secret || 'missing-device-credential', null);
    return { ok: false, code: 'DEVICE_UNAUTHORIZED', status: 401 };
  }

  const row = db
    .prepare('SELECT * FROM lab_devices WHERE lower(deviceId) = lower(?)')
    .get(id) as DeviceRow | undefined;

  const credentialValid = await verifyPassword(secret, row?.credentialHash);
  if (!row || !credentialValid) {
    return { ok: false, code: 'DEVICE_UNAUTHORIZED', status: 401 };
  }
  if (row.status !== 'approved') {
    return { ok: false, code: 'DEVICE_NOT_APPROVED', status: 403 };
  }

  return { ok: true, device: toDeviceSummary(row) };
}

/** Record successful proof-of-credential activity. */
export function touchDevice(deviceRowId: string): void {
  db.prepare("UPDATE lab_devices SET lastSeenAt = datetime('now') WHERE id = ?").run(deviceRowId);
}
