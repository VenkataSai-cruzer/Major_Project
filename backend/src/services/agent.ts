import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { randomUUID as uuid } from 'node:crypto';
import db from '../db/database';
import { hashDeviceCredential, verifyDeviceCredential } from './deviceCredential';
import { DeviceError } from '../infrastructure/services/devices';
import type { DeviceRow } from './deviceIdentity';

/**
 * SecureAssess Lab Agent (server side).
 *
 * The agent is a small program installed once on each student lab PC. It
 * holds its OWN credential outside the browser, heartbeats to this server,
 * and executes a FIXED command set only: launch the exam window, close it,
 * ping, update itself. There is no arbitrary command execution: a launch
 * command carries only an examId + a one-time browser handoff code, and the
 * agent builds the URL from its enrolled server origin allowlist.
 *
 * Teacher Launch therefore works even when the browser is closed: the
 * command is queued per PC, the agent polls (seconds), launches Chrome/Edge
 * full-window, and acks ok/error — the teacher sees per-PC truth, never a
 * silent assumption. Commands expire and carry a unique nonce; a replayed
 * or expired command is refused by both server and agent.
 */

export const AGENT_CREDENTIAL_HEADER = 'x-agent-credential';
export const AGENT_COMMAND_TYPES = ['launch', 'close', 'ping', 'update'] as const;
export type AgentCommandType = (typeof AGENT_COMMAND_TYPES)[number];

const COMMAND_TTL_MS = 10 * 60 * 1000;
const HANDOFF_TTL_MS = 10 * 60 * 1000;
/** Agent counts as online if it heartbeated within this window. */
export const AGENT_ONLINE_WINDOW_MS = 45 * 1000;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export interface AgentDeviceRow extends DeviceRow {
  agentCredentialHash: string | null;
  agentVersion: string | null;
  agentLastSeenAt: string | null;
  agentState: string | null;
  sebInstalled?: number | null;
  sebVersion?: string | null;
}

function deviceByDeviceId(deviceId: string): AgentDeviceRow | undefined {
  return db
    .prepare('SELECT * FROM lab_devices WHERE lower(deviceId) = lower(?)')
    .get(deviceId) as AgentDeviceRow | undefined;
}

/**
 * Redeem a one-time enrollment code for the AGENT credential. Same code pool
 * as browser enrollment (admin bulk-creates PCs with codes), but the issued
 * secret is separate: rotating one never breaks the other, and the browser
 * credential is re-issued fresh at every launch via handoff (below).
 */
export async function redeemAgentEnrollment(
  codeValue: unknown,
  ip: string | null,
  agentVersion: unknown
): Promise<{ deviceId: string; name: string; labRoom: string; agentCredential: string }> {
  const code = typeof codeValue === 'string' ? codeValue.trim() : '';
  const dot = code.lastIndexOf('.');
  if (dot <= 0 || code.length > 120) {
    throw new DeviceError('ENROLLMENT_CODE_INVALID', 'This enrollment code is not valid. Ask your admin for a new code.', 400);
  }
  const row = deviceByDeviceId(code.slice(0, dot));
  const stored = row?.enrollmentCodeHash ?? null;
  const matches =
    !!row && !!stored &&
    crypto.timingSafeEqual(Buffer.from(sha256(code)), Buffer.from(stored.padEnd(64, '0').slice(0, 64)));
  if (!row || !matches) {
    throw new DeviceError('ENROLLMENT_CODE_INVALID', 'This enrollment code is not valid or was already used. Ask your admin for a new code.', 400);
  }
  if (row.status === 'revoked') {
    throw new DeviceError('DEVICE_NOT_APPROVED', 'This computer was revoked by the admin. The agent cannot enroll.', 403);
  }
  if (row.deviceRole === 'console') {
    throw new DeviceError('DEVICE_NOT_APPROVED', 'The server/console computer does not run the student lab agent.', 403);
  }
  if (!row.enrollmentExpiresAt || Number(row.enrollmentExpiresAt) < Date.now()) {
    throw new DeviceError('ENROLLMENT_CODE_EXPIRED', 'This enrollment code expired. Ask your admin for a new code.', 400);
  }
  const agentCredential = crypto.randomBytes(32).toString('hex');
  const agentCredentialHash = hashDeviceCredential(agentCredential);
  const version = typeof agentVersion === 'string' ? agentVersion.slice(0, 32) : null;
  db.prepare(
    `UPDATE lab_devices
        SET agentCredentialHash = ?, agentVersion = ?, agentLastSeenAt = datetime('now'),
            agentState = 'idle', status = 'approved',
            approvedAt = COALESCE(approvedAt, datetime('now')),
            enrolledAt = COALESCE(enrolledAt, datetime('now')),
            lastSeenAt = datetime('now'), lastIp = ?,
            enrollmentCodeHash = NULL, enrollmentExpiresAt = NULL, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(agentCredentialHash, version, ip ? ip.slice(0, 64) : null, row.id);
  return { deviceId: row.deviceId, name: row.name, labRoom: row.labRoom, agentCredential };
}

export type AgentAuthResult =
  | { ok: true; device: AgentDeviceRow }
  | { ok: false; code: 'AGENT_UNAUTHORIZED' | 'DEVICE_NOT_APPROVED'; status: 401 | 403 };

export async function authenticateAgent(
  deviceId: unknown,
  credential: unknown
): Promise<AgentAuthResult> {
  const id = typeof deviceId === 'string' ? deviceId.trim() : '';
  const secret = typeof credential === 'string' ? credential : '';
  if (!id || id.length > 128 || !secret || secret.length > 200) {
    await verifyDeviceCredential(secret || 'missing-agent-credential', null);
    return { ok: false, code: 'AGENT_UNAUTHORIZED', status: 401 };
  }
  const row = deviceByDeviceId(id);
  const check = await verifyDeviceCredential(secret, row?.agentCredentialHash ?? null);
  const valid = check.valid;
  if (valid && check.legacy && row) {
    // Upgrade legacy bcrypt agent credential to fast token hash.
    db.prepare('UPDATE lab_devices SET agentCredentialHash = ? WHERE id = ?')
      .run(hashDeviceCredential(secret), row.id);
  }
  if (!row || !row.agentCredentialHash || !valid) {
    return { ok: false, code: 'AGENT_UNAUTHORIZED', status: 401 };
  }
  if (row.status !== 'approved') {
    return { ok: false, code: 'DEVICE_NOT_APPROVED', status: 403 };
  }
  return { ok: true, device: row };
}

export function agentHeartbeat(
  deviceDbId: string,
  input: { agentVersion?: unknown; state?: unknown; sebInstalled?: unknown; sebVersion?: unknown },
  ip: string | null
): void {
  const version = typeof input.agentVersion === 'string' ? input.agentVersion.slice(0, 32) : null;
  const state = input.state === 'exam_open' ? 'exam_open' : 'idle';
  // Phase 5: agent reports Safe Exam Browser presence so the teacher launch
  // panel shows SEB ready/missing per PC before exam day surprises.
  const sebInstalled =
    input.sebInstalled === true ? 1 : input.sebInstalled === false ? 0 : null;
  const sebVersion =
    typeof input.sebVersion === 'string' && input.sebVersion ? input.sebVersion.slice(0, 32) : null;
  db.prepare(
    `UPDATE lab_devices
        SET agentLastSeenAt = datetime('now'), agentState = ?,
            agentVersion = COALESCE(?, agentVersion), lastIp = COALESCE(?, lastIp),
            sebInstalled = COALESCE(?, sebInstalled),
            sebVersion = COALESCE(?, sebVersion),
            updatedAt = datetime('now')
      WHERE id = ?`
  ).run(state, version, ip ? ip.slice(0, 64) : null, sebInstalled, sebVersion, deviceDbId);
}

export function isAgentOnline(row: { agentLastSeenAt?: string | null; agentCredentialHash?: string | null }): boolean {
  if (!row.agentCredentialHash || !row.agentLastSeenAt) return false;
  const seen = Date.parse(row.agentLastSeenAt.replace(' ', 'T') + 'Z');
  return Number.isFinite(seen) && Date.now() - seen <= AGENT_ONLINE_WINDOW_MS;
}

// ─── Command queue ──────────────────────────────────────────────────────────
export interface AgentCommand {
  id: string;
  type: AgentCommandType;
  examId: string | null;
  nonce: string;
  payload: Record<string, unknown>;
  expiresAt: number;
}

export function queueAgentCommand(
  deviceDbId: string,
  type: AgentCommandType,
  examId: string | null,
  payload: Record<string, unknown> = {},
  availableAt: number | null = null
): AgentCommand {
  const command: AgentCommand = {
    id: uuid(),
    type,
    examId,
    nonce: crypto.randomBytes(16).toString('hex'),
    payload,
    expiresAt: Date.now() + COMMAND_TTL_MS,
  };
  db.prepare(
    `INSERT INTO agent_commands (id, deviceDbId, examId, type, nonce, payloadJson, expiresAt, availableAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(command.id, deviceDbId, examId, type, command.nonce, JSON.stringify(payload), command.expiresAt, availableAt);
  return command;
}

/** Devices (student PCs with an agent) that should receive an exam command. */
export function agentDevicesForExam(examId: string): AgentDeviceRow[] {
  const seated = db
    .prepare(
      `SELECT d.* FROM exam_seat_assignments s JOIN lab_devices d ON d.id = s.deviceDbId
        WHERE s.examId = ? AND d.agentCredentialHash IS NOT NULL AND d.status = 'approved'
          AND d.deviceRole = 'student'
        ORDER BY s.seatNo`
    )
    .all(examId) as AgentDeviceRow[];
  if (seated.length > 0) return seated;
  // No seating yet: every approved student PC with an agent in the lab.
  return db
    .prepare(
      `SELECT * FROM lab_devices
        WHERE agentCredentialHash IS NOT NULL AND status = 'approved' AND deviceRole = 'student'`
    )
    .all() as AgentDeviceRow[];
}

/**
 * Queue a launch for every agent PC of this exam. Each command carries a
 * one-time browser handoff code so the launched browser proves the PC
 * without the long-lived credential ever sitting in web storage between
 * exams. Returns how many PCs were queued.
 */
/** Launch batching: release PCs in small groups so 70 systems do not hit
 *  the server in the same second. Teacher panel count rises batch by batch. */
export function launchBatchConfig(): { batchSize: number; gapMs: number } {
  const batchSize = Math.min(100, Math.max(1, Number(process.env.LAUNCH_BATCH_SIZE) || 10));
  const gapRaw = process.env.LAUNCH_BATCH_GAP_MS;
  const gapMs = gapRaw === undefined ? 1000 : Math.min(30000, Math.max(0, Number(gapRaw) || 0));
  return { batchSize, gapMs };
}

export interface QueueLaunchResult { queued: number; skippedAlreadyLaunched: number; batches: number }

export function queueLaunchForExamDetailed(examId: string): QueueLaunchResult {
  const exam = db
    .prepare('SELECT lockMode, sebFallbackAllowed FROM exams WHERE id = ?')
    .get(examId) as { lockMode?: string; sebFallbackAllowed?: number } | undefined;
  const mode = exam?.lockMode === 'seb' ? 'seb' : 'browser';
  const sebFallbackAllowed = mode === 'seb' && !!exam?.sebFallbackAllowed;
  const { batchSize, gapMs } = launchBatchConfig();
  const now = Date.now();
  // Idempotent Launch / Retry: a PC whose latest launch is pending, sent or
  // acked is NOT relaunched (double click safe). Retry reaches only PCs
  // whose launch failed/expired or never happened (offline at first try).
  const latest = agentLaunchStates(examId);
  const ackedDevices = new Set(
    (db.prepare(
      `SELECT a.deviceDbId AS deviceDbId FROM exam_launch_acks a
        WHERE a.examId = ? AND a.deviceDbId IS NOT NULL`
    ).all(examId) as any[]).map((r) => r.deviceDbId)
  );
  let queued = 0;
  let skipped = 0;
  for (const device of agentDevicesForExam(examId)) {
    const state = latest.get(device.id)?.status;
    if (state === 'pending' || state === 'sent' || state === 'acked' || ackedDevices.has(device.id)) {
      skipped += 1;
      continue;
    }
    const batchIndex = Math.floor(queued / batchSize);
    const availableAt = batchIndex === 0 ? null : now + batchIndex * gapMs;
    const handoffCode = createDeviceHandoff(device.id, examId);
    queueAgentCommand(device.id, 'launch', examId, {
      examId,
      handoffCode,
      mode,
      sebFallbackAllowed,
    }, availableAt);
    queued += 1;
  }
  return { queued, skippedAlreadyLaunched: skipped, batches: queued ? Math.ceil(queued / batchSize) : 0 };
}

export function queueLaunchForExam(examId: string): number {
  return queueLaunchForExamDetailed(examId).queued;
}

export function queueCloseForExam(examId: string): number {
  let queued = 0;
  for (const device of agentDevicesForExam(examId)) {
    queueAgentCommand(device.id, 'close', examId, { examId });
    queued += 1;
  }
  return queued;
}

/** Poll: hand the agent its pending commands exactly once (mark sent). */
export function pollAgentCommands(deviceDbId: string): AgentCommand[] {
  const now = Date.now();
  // A poll proves the agent is alive right now: refresh last-seen so the
  // teacher panel's online state never depends on heartbeat timing alone.
  db.prepare("UPDATE lab_devices SET agentLastSeenAt = datetime('now') WHERE id = ?").run(deviceDbId);
  db.prepare(
    "UPDATE agent_commands SET status = 'expired' WHERE deviceDbId = ? AND status IN ('pending','sent') AND expiresAt < ?"
  ).run(deviceDbId, now);
  const rows = db
    .prepare(
      `SELECT * FROM agent_commands
        WHERE deviceDbId = ? AND status = 'pending' AND expiresAt >= ? AND (availableAt IS NULL OR availableAt <= ?)
        ORDER BY createdAt, rowid`
    )
    .all(deviceDbId, now, now) as any[];
  const mark = db.prepare("UPDATE agent_commands SET status = 'sent' WHERE id = ? AND status = 'pending'");
  const commands: AgentCommand[] = [];
  for (const row of rows) {
    if (mark.run(row.id).changes === 1) {
      commands.push({
        id: row.id,
        type: row.type,
        examId: row.examId,
        nonce: row.nonce,
        payload: JSON.parse(row.payloadJson || '{}'),
        expiresAt: Number(row.expiresAt),
      });
    }
  }
  return commands;
}

export function ackAgentCommand(
  deviceDbId: string,
  commandId: string,
  ok: boolean,
  detail: unknown
): boolean {
  const result = db
    .prepare(
      `UPDATE agent_commands
          SET status = ?, ackAt = datetime('now'), ackOk = ?, ackDetail = ?
        WHERE id = ? AND deviceDbId = ? AND status IN ('pending','sent')`
    )
    .run(
      ok ? 'acked' : 'failed',
      ok ? 1 : 0,
      typeof detail === 'string' ? detail.slice(0, 300) : null,
      commandId,
      deviceDbId
    );
  if (result.changes === 1) {
    // An ack also proves the agent is alive right now (see poll).
    db.prepare("UPDATE lab_devices SET agentLastSeenAt = datetime('now') WHERE id = ?").run(deviceDbId);
  }
  return result.changes === 1;
}

/** Latest launch-command state per device for one exam (teacher panel). */
export function agentLaunchStates(examId: string): Map<string, { status: string; detail: string | null }> {
  const rows = db
    .prepare(
      `SELECT deviceDbId, status, ackDetail, createdAt FROM agent_commands
        WHERE examId = ? AND type = 'launch' ORDER BY createdAt, rowid`
    )
    .all(examId) as any[];
  const map = new Map<string, { status: string; detail: string | null }>();
  for (const row of rows) map.set(row.deviceDbId, { status: row.status, detail: row.ackDetail ?? null });
  return map;
}

// ─── Browser handoff ────────────────────────────────────────────────────────
export function createDeviceHandoff(deviceDbId: string, examId: string | null): string {
  const code = crypto.randomBytes(24).toString('hex');
  db.prepare(
    'INSERT INTO device_handoffs (id, deviceDbId, examId, codeHash, expiresAt) VALUES (?, ?, ?, ?, ?)'
  ).run(uuid(), deviceDbId, examId, sha256(code), Date.now() + HANDOFF_TTL_MS);
  return code;
}

/**
 * Browser exchanges the one-time handoff code for a FRESH device credential
 * (rotated here). Any credential copied from web storage before this launch
 * stops working. The agent credential is untouched.
 */
export async function redeemDeviceHandoff(
  codeValue: unknown,
  ip: string | null
): Promise<{ deviceId: string; name: string; labRoom: string; credential: string }> {
  const code = typeof codeValue === 'string' ? codeValue.trim() : '';
  if (!code || code.length > 120) {
    throw new DeviceError('HANDOFF_INVALID', 'This exam window link is not valid. Ask your teacher to launch again.', 400);
  }
  const handoff = db
    .prepare('SELECT * FROM device_handoffs WHERE codeHash = ?')
    .get(sha256(code)) as any;
  if (!handoff || handoff.usedAt) {
    throw new DeviceError('HANDOFF_INVALID', 'This exam window link was already used. Ask your teacher to launch again.', 400);
  }
  if (Number(handoff.expiresAt) < Date.now()) {
    throw new DeviceError('HANDOFF_EXPIRED', 'This exam window link expired. Ask your teacher to launch again.', 400);
  }
  const device = db.prepare('SELECT * FROM lab_devices WHERE id = ?').get(handoff.deviceDbId) as
    | AgentDeviceRow | undefined;
  if (!device || device.status !== 'approved') {
    throw new DeviceError('DEVICE_NOT_APPROVED', 'This computer is not approved for exams. Ask your admin.', 403);
  }
  const credential = crypto.randomBytes(32).toString('hex');
  const credentialHash = hashDeviceCredential(credential);
  const claim = db
    .prepare("UPDATE device_handoffs SET usedAt = datetime('now') WHERE id = ? AND usedAt IS NULL")
    .run(handoff.id);
  if (claim.changes !== 1) {
    throw new DeviceError('HANDOFF_INVALID', 'This exam window link was already used. Ask your teacher to launch again.', 400);
  }
  db.prepare(
    `UPDATE lab_devices
        SET credentialHash = ?, credentialVersion = credentialVersion + 1,
            lastSeenAt = datetime('now'), lastIp = ?, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(credentialHash, ip ? ip.slice(0, 64) : null, device.id);
  return { deviceId: device.deviceId, name: device.name, labRoom: device.labRoom, credential };
}

// ─── Agent update package (served by the lab server only) ──────────────────
const AGENT_FILES = [
  'package.json',
  'src/cli.js',
  'src/agent.js',
  'src/config.js',
  'src/launcher.js',
  'src/update.js',
  'src/commands.js',
];

export function agentPackageDir(): string {
  // backend/dist/services -> repo root/agent ; backend/src/services in dev.
  const candidates = [
    path.join(__dirname, '../../../agent'),
    path.join(__dirname, '../../agent'),
    path.join(process.cwd(), 'agent'),
    path.join(process.cwd(), '../agent'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return candidates[0];
}

export interface AgentPackage {
  version: string;
  /** SHA-256 of the canonical files JSON; detects corruption in transit. */
  sha256: string;
  files: Record<string, string>;
}

export function readAgentPackage(): AgentPackage | null {
  const dir = agentPackageDir();
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const files: Record<string, string> = {};
    for (const rel of AGENT_FILES) {
      files[rel] = fs.readFileSync(path.join(dir, rel), 'utf8');
    }
    return {
      version: String(pkg.version || '0.0.0'),
      sha256: sha256(JSON.stringify(files)),
      files,
    };
  } catch {
    return null;
  }
}
