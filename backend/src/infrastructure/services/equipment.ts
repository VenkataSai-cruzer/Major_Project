import { randomUUID as uuid } from 'node:crypto';
import db from '../../db/database';
import { config } from '../../config/env';
import { normalizeIp, parseIp } from '../../utils/cidr';
import {
  type EquipmentMonitorAdapter,
  type EquipmentProbeResult,
  resolveEquipmentAdapter,
} from '../monitoring/adapters';

export type EquipmentType = 'router' | 'switch';
export type ObservedStatus = 'unknown' | 'reachable' | 'unreachable';

export class EquipmentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = 'EquipmentError';
  }
}

interface EquipmentRow {
  id: string;
  name: string;
  type: EquipmentType;
  managementHost: string;
  managementPort: number;
  vendor: string;
  model: string;
  labRoom: string;
  monitoringEnabled: number;
  observedStatus: ObservedStatus;
  observedAt: string | null;
  lastSuccessAt: string | null;
  lastLatencyMs: number | null;
  lastErrorCode: string | null;
  lastProbeSource: 'tcp' | 'mock' | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EquipmentObservation {
  status: ObservedStatus;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  latencyMs: number | null;
  errorCode: string | null;
  source: 'tcp' | 'mock' | null;
  mock: boolean;
  note: string;
}

export interface EquipmentView {
  id: string;
  name: string;
  type: EquipmentType;
  managementHost: string;
  managementPort: number;
  vendor: string;
  model: string;
  labRoom: string;
  monitoringEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  observation: EquipmentObservation;
}

export interface EquipmentInput {
  name?: unknown;
  type?: unknown;
  managementHost?: unknown;
  managementPort?: unknown;
  vendor?: unknown;
  model?: unknown;
  labRoom?: unknown;
  monitoringEnabled?: unknown;
}

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

function readRow(id: string): EquipmentRow | undefined {
  return db.prepare('SELECT * FROM network_equipment WHERE id = ?').get(id) as EquipmentRow | undefined;
}

function observationNote(row: EquipmentRow): string {
  if (!row.monitoringEnabled) return 'Monitoring is disabled for this equipment.';
  if (!row.lastProbeSource) return 'No monitoring check has run yet.';
  if (row.lastProbeSource === 'mock') {
    return 'MOCK RESULT — simulated reachability; no real hardware was contacted.';
  }
  return 'TCP management-port reachability only; no SNMP health data was collected.';
}

function serialize(row: EquipmentRow): EquipmentView {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    managementHost: row.managementHost,
    managementPort: Number(row.managementPort) || 161,
    vendor: row.vendor,
    model: row.model,
    labRoom: row.labRoom,
    monitoringEnabled: !!row.monitoringEnabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    observation: {
      status: row.monitoringEnabled ? row.observedStatus : 'unknown',
      lastCheckedAt: row.observedAt ?? null,
      lastSuccessAt: row.lastSuccessAt ?? null,
      latencyMs: row.lastLatencyMs === null ? null : Number(row.lastLatencyMs),
      errorCode: row.lastErrorCode ?? null,
      source: row.lastProbeSource ?? null,
      mock: row.lastProbeSource === 'mock',
      note: observationNote(row),
    },
  };
}

function normalizeHost(value: unknown): string {
  const host = typeof value === 'string' ? value.trim() : '';
  if (!host || host.length > 253) {
    throw new EquipmentError('VALIDATION_ERROR', 'Enter a management IP address or hostname.');
  }
  if (host.includes('/') || host.includes('://') || /[\s?#]/.test(host)) {
    throw new EquipmentError('VALIDATION_ERROR', 'Enter a bare management IP address or hostname, without a scheme or path.');
  }

  const parsedIp = parseIp(host);
  if (parsedIp) return normalizeIp(host);

  if (!HOSTNAME_PATTERN.test(host)) {
    throw new EquipmentError('VALIDATION_ERROR', 'Enter a valid management IP address or hostname.');
  }
  return host.toLowerCase();
}

function normalizeType(value: unknown): EquipmentType {
  if (value !== 'router' && value !== 'switch') {
    throw new EquipmentError('VALIDATION_ERROR', 'Equipment type must be router or switch.');
  }
  return value;
}

function normalizePort(value: unknown, fallback = 161): number {
  if (value === undefined || value === null || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EquipmentError('VALIDATION_ERROR', 'Management port must be an integer between 1 and 65535.');
  }
  return port;
}

function normalizeText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function normalizeEnabled(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw new EquipmentError('VALIDATION_ERROR', 'monitoringEnabled must be a boolean.');
  }
  return value;
}

function assertEndpointAvailable(host: string, port: number, excludeId?: string): void {
  const existing = db
    .prepare(
      'SELECT id FROM network_equipment WHERE lower(managementHost) = lower(?) AND managementPort = ? AND id <> ? LIMIT 1'
    )
    .get(host, port, excludeId ?? '') as { id: string } | undefined;

  if (existing) {
    throw new EquipmentError('DUPLICATE_EQUIPMENT', 'Equipment with this management host and port already exists.', 409);
  }
}

export function listEquipment(): EquipmentView[] {
  const rows = db
    .prepare("SELECT * FROM network_equipment ORDER BY CASE observedStatus WHEN 'unreachable' THEN 0 ELSE 1 END, name ASC")
    .all() as EquipmentRow[];
  return rows.map(serialize);
}

export function getEquipment(id: string): EquipmentView {
  const row = readRow(id);
  if (!row) throw new EquipmentError('NOT_FOUND', 'Equipment not found.', 404);
  return serialize(row);
}

export function createEquipment(input: EquipmentInput, actorId: string): EquipmentView {
  const name = normalizeText(input.name, 80);
  if (name.length < 2) {
    throw new EquipmentError('VALIDATION_ERROR', 'Equipment name must be between 2 and 80 characters.');
  }

  const type = normalizeType(input.type);
  const managementHost = normalizeHost(input.managementHost);
  const managementPort = normalizePort(input.managementPort);
  const vendor = normalizeText(input.vendor, 80);
  const model = normalizeText(input.model, 80);
  const labRoom = normalizeText(input.labRoom, 80);
  const monitoringEnabled = normalizeEnabled(input.monitoringEnabled, true);

  assertEndpointAvailable(managementHost, managementPort);

  const id = uuid();
  db.prepare(
    `INSERT INTO network_equipment
       (id, name, type, managementHost, managementPort, vendor, model, labRoom, monitoringEnabled, createdBy, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(
    id,
    name,
    type,
    managementHost,
    managementPort,
    vendor,
    model,
    labRoom,
    monitoringEnabled ? 1 : 0,
    actorId
  );

  return getEquipment(id);
}

export function updateEquipment(id: string, input: EquipmentInput, _actorId: string): EquipmentView {
  const row = readRow(id);
  if (!row) throw new EquipmentError('NOT_FOUND', 'Equipment not found.', 404);

  const name = input.name === undefined ? row.name : normalizeText(input.name, 80);
  if (name.length < 2) {
    throw new EquipmentError('VALIDATION_ERROR', 'Equipment name must be between 2 and 80 characters.');
  }

  const type = input.type === undefined ? row.type : normalizeType(input.type);
  const managementHost = input.managementHost === undefined ? row.managementHost : normalizeHost(input.managementHost);
  const managementPort =
    input.managementPort === undefined ? Number(row.managementPort) : normalizePort(input.managementPort, Number(row.managementPort));
  const vendor = input.vendor === undefined ? row.vendor : normalizeText(input.vendor, 80);
  const model = input.model === undefined ? row.model : normalizeText(input.model, 80);
  const labRoom = input.labRoom === undefined ? row.labRoom : normalizeText(input.labRoom, 80);
  const monitoringEnabled = normalizeEnabled(input.monitoringEnabled, !!row.monitoringEnabled);

  assertEndpointAvailable(managementHost, managementPort, id);

  db.prepare(
    `UPDATE network_equipment
        SET name = ?, type = ?, managementHost = ?, managementPort = ?, vendor = ?, model = ?, labRoom = ?,
            monitoringEnabled = ?, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(
    name,
    type,
    managementHost,
    managementPort,
    vendor,
    model,
    labRoom,
    monitoringEnabled ? 1 : 0,
    id
  );

  return getEquipment(id);
}

async function runProbe(
  row: EquipmentRow,
  adapter: EquipmentMonitorAdapter
): Promise<EquipmentView> {
  const target = {
    host: row.managementHost,
    port: Number(row.managementPort),
    timeoutMs: config.equipmentProbeTimeoutMs,
  };

  let result: EquipmentProbeResult;
  try {
    result = await adapter.probe(target);
  } catch {
    result = { reachable: false, latencyMs: null, errorCode: 'PROBE_FAILED', source: adapter.source };
  }

  const observedAt = new Date().toISOString();
  const errorCode = result.reachable ? null : result.errorCode || 'PROBE_FAILED';

  db.prepare(
    `UPDATE network_equipment
        SET observedStatus = ?, observedAt = ?, lastSuccessAt = ?, lastLatencyMs = ?, lastErrorCode = ?,
            lastProbeSource = ?, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(
    result.reachable ? 'reachable' : 'unreachable',
    observedAt,
    result.reachable ? observedAt : row.lastSuccessAt,
    result.latencyMs,
    errorCode,
    result.source,
    row.id
  );

  return getEquipment(row.id);
}

export async function pollEquipment(
  id: string,
  adapter: EquipmentMonitorAdapter = resolveEquipmentAdapter()
): Promise<EquipmentView> {
  const row = readRow(id);
  if (!row) throw new EquipmentError('NOT_FOUND', 'Equipment not found.', 404);
  if (!row.monitoringEnabled) {
    throw new EquipmentError('MONITORING_DISABLED', 'Monitoring is disabled for this equipment.', 409);
  }
  return runProbe(row, adapter);
}

export interface PollSummary {
  checked: number;
  reachable: number;
  unreachable: number;
}

export async function pollAllEquipment(
  adapter: EquipmentMonitorAdapter = resolveEquipmentAdapter()
): Promise<{ summary: PollSummary; equipment: EquipmentView[] }> {
  const rows = db
    .prepare('SELECT * FROM network_equipment WHERE monitoringEnabled = 1 ORDER BY name ASC')
    .all() as EquipmentRow[];

  const views: EquipmentView[] = [];
  const summary: PollSummary = { checked: 0, reachable: 0, unreachable: 0 };

  for (const row of rows) {
    const view = await runProbe(row, adapter);
    views.push(view);
    summary.checked += 1;
    if (view.observation.status === 'reachable') summary.reachable += 1;
    else summary.unreachable += 1;
  }

  return { summary, equipment: views };
}

let monitorTimer: NodeJS.Timeout | null = null;

/** Background polling. Failures are contained here and never surface to exams. */
export function startEquipmentMonitor(): void {
  if (monitorTimer) return;

  monitorTimer = setInterval(() => {
    pollAllEquipment().catch((error) => {
      console.error('Equipment monitoring poll failed:', error instanceof Error ? error.message : 'unknown');
    });
  }, config.equipmentPollIntervalSeconds * 1000);

  monitorTimer.unref?.();
  console.log(
    `📶 Equipment monitoring: every ${config.equipmentPollIntervalSeconds}s via ${config.equipmentMonitorAdapter} adapter`
  );
}

export function stopEquipmentMonitor(): void {
  if (monitorTimer) clearInterval(monitorTimer);
  monitorTimer = null;
}
