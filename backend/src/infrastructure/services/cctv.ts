import { randomUUID as uuid } from 'node:crypto';
import db from '../../db/database';
import { config } from '../../config/env';
import { normalizeIp, parseIp } from '../../utils/cidr';
import {
  type CctvMonitorAdapter,
  type CctvProbeResult,
  resolveCctvAdapter,
} from '../monitoring/cctvAdapters';

export type CctvDeviceType = 'camera' | 'nvr' | 'dvr';
export type ObservedStatus = 'unknown' | 'reachable' | 'unreachable';

export class CctvError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = 'CctvError';
  }
}

interface CctvRow {
  id: string;
  name: string;
  type: CctvDeviceType;
  vendor: string;
  model: string;
  managementHost: string;
  managementPort: number;
  labRoom: string;
  cameraLocation: string;
  protocol: string;
  capabilities: string;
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

export interface CctvObservation {
  status: ObservedStatus;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  latencyMs: number | null;
  errorCode: string | null;
  source: 'tcp' | 'mock' | null;
  mock: boolean;
  note: string;
}

export interface CctvView {
  id: string;
  name: string;
  type: CctvDeviceType;
  vendor: string;
  model: string;
  managementHost: string;
  managementPort: number;
  labRoom: string;
  cameraLocation: string;
  protocol: string;
  capabilities: string;
  monitoringEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  observation: CctvObservation;
}

export interface CctvInput {
  name?: unknown;
  type?: unknown;
  vendor?: unknown;
  model?: unknown;
  managementHost?: unknown;
  managementPort?: unknown;
  labRoom?: unknown;
  cameraLocation?: unknown;
  protocol?: unknown;
  capabilities?: unknown;
  monitoringEnabled?: unknown;
}

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const CAPABILITY_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const FORBIDDEN_CAPABILITY_MARKERS = /(:\/\/|@|password|passwd|secret|token|credential|key=|user=|username|auth)/i;

function readRow(id: string): CctvRow | undefined {
  return db.prepare('SELECT * FROM cctv_devices WHERE id = ?').get(id) as CctvRow | undefined;
}

function observationNote(row: CctvRow): string {
  if (!row.monitoringEnabled) return 'Monitoring is disabled for this device.';
  if (!row.lastProbeSource) return 'No connectivity check has run yet.';
  if (row.lastProbeSource === 'mock') {
    return 'MOCK RESULT — simulated connectivity; no real camera or recorder was contacted. Connectivity does not verify video quality or successful recording.';
  }
  return 'TCP management/connectivity probe only; does not verify video stream, image quality, recording or storage.';
}

function serialize(row: CctvRow): CctvView {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    vendor: row.vendor,
    model: row.model,
    managementHost: row.managementHost,
    managementPort: Number(row.managementPort),
    labRoom: row.labRoom,
    cameraLocation: row.cameraLocation,
    protocol: row.protocol,
    capabilities: row.capabilities,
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
    throw new CctvError('VALIDATION_ERROR', 'Enter a management IP address or hostname.');
  }
  if (host.includes('/') || host.includes('://') || /[\s?#]/.test(host)) {
    throw new CctvError(
      'VALIDATION_ERROR',
      'Enter a bare management IP address or hostname, without a scheme, path or stream URL.'
    );
  }

  const parsedIp = parseIp(host);
  if (parsedIp) return normalizeIp(host);

  if (!HOSTNAME_PATTERN.test(host)) {
    throw new CctvError('VALIDATION_ERROR', 'Enter a valid management IP address or hostname.');
  }
  return host.toLowerCase();
}

function normalizeType(value: unknown): CctvDeviceType {
  if (value !== 'camera' && value !== 'nvr' && value !== 'dvr') {
    throw new CctvError('VALIDATION_ERROR', 'Device type must be camera, nvr or dvr.');
  }
  return value;
}

function normalizePort(value: unknown, fallback = 554): number {
  if (value === undefined || value === null || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new CctvError('VALIDATION_ERROR', 'Management port must be an integer between 1 and 65535.');
  }
  return port;
}

function normalizeText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function normalizeCapabilityField(value: unknown, label: string): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  if (raw.length > 120) {
    throw new CctvError('VALIDATION_ERROR', `${label} is too long.`);
  }
  if (FORBIDDEN_CAPABILITY_MARKERS.test(raw)) {
    throw new CctvError(
      'VALIDATION_ERROR',
      `${label} must describe capabilities only and must not include URLs, credentials or secrets.`
    );
  }

  const tokens = raw
    .split(/[,\s]+/)
    .map((token) => token.trim())
    .filter(Boolean);
  for (const token of tokens) {
    if (!CAPABILITY_TOKEN_PATTERN.test(token)) {
      throw new CctvError(
        'VALIDATION_ERROR',
        `${label} may contain only simple capability labels (letters, numbers, hyphen, underscore, dot).`
      );
    }
  }
  return tokens.join(', ');
}

function normalizeEnabled(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    throw new CctvError('VALIDATION_ERROR', 'monitoringEnabled must be a boolean.');
  }
  return value;
}

function assertEndpointAvailable(host: string, port: number, excludeId?: string): void {
  const existing = db
    .prepare(
      'SELECT id FROM cctv_devices WHERE lower(managementHost) = lower(?) AND managementPort = ? AND id <> ? LIMIT 1'
    )
    .get(host, port, excludeId ?? '') as { id: string } | undefined;

  if (existing) {
    throw new CctvError('DUPLICATE_DEVICE', 'A CCTV/NVR device with this management host and port already exists.', 409);
  }
}

export function listCctvDevices(): CctvView[] {
  const rows = db
    .prepare(
      "SELECT * FROM cctv_devices ORDER BY CASE observedStatus WHEN 'unreachable' THEN 0 ELSE 1 END, name ASC"
    )
    .all() as CctvRow[];
  return rows.map(serialize);
}

export function getCctvDevice(id: string): CctvView {
  const row = readRow(id);
  if (!row) throw new CctvError('NOT_FOUND', 'CCTV/NVR device not found.', 404);
  return serialize(row);
}

export function createCctvDevice(input: CctvInput, actorId: string): CctvView {
  const name = normalizeText(input.name, 80);
  if (name.length < 2) {
    throw new CctvError('VALIDATION_ERROR', 'Device name must be between 2 and 80 characters.');
  }

  const type = normalizeType(input.type);
  const managementHost = normalizeHost(input.managementHost);
  const managementPort = normalizePort(input.managementPort);
  const vendor = normalizeText(input.vendor, 80);
  const model = normalizeText(input.model, 80);
  const labRoom = normalizeText(input.labRoom, 80);
  const cameraLocation = normalizeText(input.cameraLocation, 120);
  const protocol = normalizeCapabilityField(input.protocol, 'Protocol information');
  const capabilities = normalizeCapabilityField(input.capabilities, 'Capability information');
  const monitoringEnabled = normalizeEnabled(input.monitoringEnabled, true);

  assertEndpointAvailable(managementHost, managementPort);

  const id = uuid();
  db.prepare(
    `INSERT INTO cctv_devices
       (id, name, type, vendor, model, managementHost, managementPort, labRoom, cameraLocation,
        protocol, capabilities, monitoringEnabled, createdBy, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).run(
    id,
    name,
    type,
    vendor,
    model,
    managementHost,
    managementPort,
    labRoom,
    cameraLocation,
    protocol,
    capabilities,
    monitoringEnabled ? 1 : 0,
    actorId
  );

  return getCctvDevice(id);
}

export function updateCctvDevice(id: string, input: CctvInput, _actorId: string): CctvView {
  const row = readRow(id);
  if (!row) throw new CctvError('NOT_FOUND', 'CCTV/NVR device not found.', 404);

  const name = input.name === undefined ? row.name : normalizeText(input.name, 80);
  if (name.length < 2) {
    throw new CctvError('VALIDATION_ERROR', 'Device name must be between 2 and 80 characters.');
  }

  const type = input.type === undefined ? row.type : normalizeType(input.type);
  const managementHost = input.managementHost === undefined ? row.managementHost : normalizeHost(input.managementHost);
  const managementPort =
    input.managementPort === undefined ? Number(row.managementPort) : normalizePort(input.managementPort, Number(row.managementPort));
  const vendor = input.vendor === undefined ? row.vendor : normalizeText(input.vendor, 80);
  const model = input.model === undefined ? row.model : normalizeText(input.model, 80);
  const labRoom = input.labRoom === undefined ? row.labRoom : normalizeText(input.labRoom, 80);
  const cameraLocation = input.cameraLocation === undefined ? row.cameraLocation : normalizeText(input.cameraLocation, 120);
  const protocol = input.protocol === undefined ? row.protocol : normalizeCapabilityField(input.protocol, 'Protocol information');
  const capabilities =
    input.capabilities === undefined ? row.capabilities : normalizeCapabilityField(input.capabilities, 'Capability information');
  const monitoringEnabled = normalizeEnabled(input.monitoringEnabled, !!row.monitoringEnabled);

  assertEndpointAvailable(managementHost, managementPort, id);

  db.prepare(
    `UPDATE cctv_devices
        SET name = ?, type = ?, vendor = ?, model = ?, managementHost = ?, managementPort = ?,
            labRoom = ?, cameraLocation = ?, protocol = ?, capabilities = ?, monitoringEnabled = ?,
            updatedAt = datetime('now')
      WHERE id = ?`
  ).run(
    name,
    type,
    vendor,
    model,
    managementHost,
    managementPort,
    labRoom,
    cameraLocation,
    protocol,
    capabilities,
    monitoringEnabled ? 1 : 0,
    id
  );

  return getCctvDevice(id);
}

async function runProbe(row: CctvRow, adapter: CctvMonitorAdapter): Promise<CctvView> {
  const target = {
    host: row.managementHost,
    port: Number(row.managementPort),
    timeoutMs: config.cctvProbeTimeoutMs,
    protocol: row.protocol,
    capabilities: row.capabilities,
  };

  let result: CctvProbeResult;
  try {
    result = await adapter.probe(target);
  } catch {
    result = { reachable: false, latencyMs: null, errorCode: 'PROBE_FAILED', source: adapter.source };
  }

  const observedAt = new Date().toISOString();
  const errorCode = result.reachable ? null : result.errorCode || 'PROBE_FAILED';

  db.prepare(
    `UPDATE cctv_devices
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

  return getCctvDevice(row.id);
}

export async function pollCctvDevice(
  id: string,
  adapter: CctvMonitorAdapter = resolveCctvAdapter()
): Promise<CctvView> {
  const row = readRow(id);
  if (!row) throw new CctvError('NOT_FOUND', 'CCTV/NVR device not found.', 404);
  if (!row.monitoringEnabled) {
    throw new CctvError('MONITORING_DISABLED', 'Monitoring is disabled for this device.', 409);
  }
  return runProbe(row, adapter);
}

export interface CctvPollSummary {
  checked: number;
  reachable: number;
  unreachable: number;
}

export async function pollAllCctvDevices(
  adapter: CctvMonitorAdapter = resolveCctvAdapter()
): Promise<{ summary: CctvPollSummary; devices: CctvView[] }> {
  const rows = db
    .prepare('SELECT * FROM cctv_devices WHERE monitoringEnabled = 1 ORDER BY name ASC')
    .all() as CctvRow[];

  const devices: CctvView[] = [];
  const summary: CctvPollSummary = { checked: 0, reachable: 0, unreachable: 0 };

  for (const row of rows) {
    const view = await runProbe(row, adapter);
    devices.push(view);
    summary.checked += 1;
    if (view.observation.status === 'reachable') summary.reachable += 1;
    else summary.unreachable += 1;
  }

  return { summary, devices };
}

let monitorTimer: NodeJS.Timeout | null = null;

/** Background polling. Failures are contained here and never surface to exams. */
export function startCctvMonitor(): void {
  if (monitorTimer) return;

  monitorTimer = setInterval(() => {
    pollAllCctvDevices().catch((error) => {
      console.error('CCTV monitoring poll failed:', error instanceof Error ? error.message : 'unknown');
    });
  }, config.cctvPollIntervalSeconds * 1000);

  monitorTimer.unref?.();
  console.log(
    `📹 CCTV monitoring: every ${config.cctvPollIntervalSeconds}s via ${config.cctvMonitorAdapter} adapter`
  );
}

export function stopCctvMonitor(): void {
  if (monitorTimer) clearInterval(monitorTimer);
  monitorTimer = null;
}
