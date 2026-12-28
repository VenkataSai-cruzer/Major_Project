/**
 * Device identity for laboratory computers.
 *
 * Identity is the device credential, never the IP address. A computer is only
 * verified when it presents a credential that matches the stored one-way hash
 * and its inventory status is approved. `assignedIp` is informational only and
 * is never used to establish identity.
 */
import db from '../db/database';
import { hashDeviceCredential, verifyDeviceCredential } from './deviceCredential';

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
  enrolledAt: string | null;
  lastIp: string | null;
  enrollmentCodeHash: string | null;
  enrollmentExpiresAt: number | null;
  deviceRole: 'student' | 'console';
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
  enrolledAt: string | null;
  lastIp: string | null;
  deviceRole: 'student' | 'console';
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
    enrolledAt: row.enrolledAt ?? null,
    lastIp: row.lastIp ?? null,
    deviceRole: row.deviceRole === 'console' ? 'console' : 'student',
    approvedAt: row.approvedAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export type DeviceEnforcementMode = 'auto' | 'on' | 'off';

export function getDeviceEnforcementMode(): DeviceEnforcementMode {
  try {
    const row = db.prepare("SELECT value FROM lab_settings WHERE key = 'deviceEnforcementMode'").get() as
      | { value: string } | undefined;
    if (row?.value === 'on' || row?.value === 'off') return row.value;
  } catch { /* pre-018 database */ }
  return 'auto';
}

export function setDeviceEnforcementMode(mode: DeviceEnforcementMode): void {
  db.prepare(
    `INSERT INTO lab_settings (key, value, updatedAt) VALUES ('deviceEnforcementMode', ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = datetime('now')`
  ).run(mode);
}

/**
 * Device verification (auto mode) activates once a computer is approved (or
 * was approved and later revoked — revoking the last computer must not
 * silently disable the check). Pending bulk-created computers do NOT activate
 * it, so an admin can create 70 PCs and enroll them before enforcement bites.
 * Admin may force 'on' (even with zero approved) or 'off' (pilot/rollback).
 */
export function isDeviceEnforcementActive(): boolean {
  const mode = getDeviceEnforcementMode();
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  return !!db.prepare("SELECT 1 AS present FROM lab_devices WHERE status IN ('approved','revoked') LIMIT 1").get();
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
    await verifyDeviceCredential(secret || 'missing-device-credential', null);
    return { ok: false, code: 'DEVICE_UNAUTHORIZED', status: 401 };
  }

  const row = db
    .prepare('SELECT * FROM lab_devices WHERE lower(deviceId) = lower(?)')
    .get(id) as DeviceRow | undefined;

  const check = await verifyDeviceCredential(secret, row?.credentialHash);
  const credentialValid = check.valid;
  if (credentialValid && check.legacy && row) {
    db.prepare('UPDATE lab_devices SET credentialHash = ? WHERE id = ?')
      .run(hashDeviceCredential(secret), row.id);
  }
  if (!row || !credentialValid) {
    return { ok: false, code: 'DEVICE_UNAUTHORIZED', status: 401 };
  }
  if (row.status !== 'approved') {
    return { ok: false, code: 'DEVICE_NOT_APPROVED', status: 403 };
  }

  return { ok: true, device: toDeviceSummary(row) };
}

/** Record successful proof-of-credential activity. Throttled: writing
 *  lastSeen on every exam request is pure WAL contention under load;
 *  once a minute per PC is plenty for the online view. */
const lastTouch = new Map<string, number>();
export function touchDevice(deviceRowId: string, ip?: string | null): void {
  const now = Date.now();
  if (now - (lastTouch.get(deviceRowId) || 0) < 60_000) return;
  lastTouch.set(deviceRowId, now);
  if (ip) {
    db.prepare("UPDATE lab_devices SET lastSeenAt = datetime('now'), lastIp = ? WHERE id = ?").run(ip.slice(0,64), deviceRowId);
  } else {
    db.prepare("UPDATE lab_devices SET lastSeenAt = datetime('now') WHERE id = ?").run(deviceRowId);
  }
}
