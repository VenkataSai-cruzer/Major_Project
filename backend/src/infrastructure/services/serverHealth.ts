/**
 * Read-only health of the central PROCTIFY server.
 *
 * Everything here is observation only: local operating-system counters, two
 * trivial SQLite queries and the current Node.js process. No shell command is
 * run, no configuration is changed, and no environment variable, credential,
 * database path or secret is ever returned.
 *
 * Every source is isolated: a failing or unsupported source yields an
 * `unavailable` metric instead of failing the whole response, so one broken
 * source can never hide the others.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import db, { DB_FILE } from '../../db/database';
import { config } from '../../config/env';

export type HealthStatus = 'healthy' | 'warning' | 'critical' | 'unavailable';

/**
 * healthy < warning < unavailable < critical. An unavailable source outranks a
 * warning because PROCTIFY cannot confirm the component is working.
 */
const STATUS_SEVERITY: Record<HealthStatus, number> = {
  healthy: 0,
  warning: 1,
  unavailable: 2,
  critical: 3,
};

export function worstStatus(statuses: HealthStatus[]): HealthStatus {
  let worst: HealthStatus = 'healthy';
  for (const status of statuses) {
    if (STATUS_SEVERITY[status] > STATUS_SEVERITY[worst]) worst = status;
  }
  return worst;
}

export interface HealthThresholds {
  warning: number;
  critical: number;
}

export const CPU_THRESHOLDS: HealthThresholds = { warning: 75, critical: 90 };
export const MEMORY_THRESHOLDS: HealthThresholds = { warning: 80, critical: 92 };
export const DISK_THRESHOLDS: HealthThresholds = { warning: 85, critical: 95 };
/** Database thresholds are round-trip latency in milliseconds. */
export const DATABASE_THRESHOLDS: HealthThresholds = { warning: 100, critical: 250 };

const CPU_SAMPLE_WINDOW_MS = 150;

export interface HealthCheck {
  id: string;
  label: string;
  status: HealthStatus;
  detail: string;
}

export interface ServerHealth {
  generatedAt: string;
  overall: { status: HealthStatus; counts: Record<HealthStatus, number>; detail: string };
  backend: { status: HealthStatus; uptimeSeconds: number; startedAt: string; nodeVersion: string; detail: string };
  system: { platform: string; release: string; arch: string; uptimeSeconds: number; cpuModel: string; cpuCores: number };
  cpu: {
    status: HealthStatus;
    systemPercent: number | null;
    processPercent: number | null;
    sampleWindowMs: number;
    thresholds: HealthThresholds;
    detail: string;
  };
  memory: {
    status: HealthStatus;
    totalBytes: number | null;
    usedBytes: number | null;
    freeBytes: number | null;
    usedPercent: number | null;
    processRssBytes: number | null;
    thresholds: HealthThresholds;
    detail: string;
  };
  disk: {
    status: HealthStatus;
    totalBytes: number | null;
    usedBytes: number | null;
    freeBytes: number | null;
    usedPercent: number | null;
    thresholds: HealthThresholds;
    detail: string;
  };
  database: {
    status: HealthStatus;
    engine: 'sqlite';
    connected: boolean;
    latencyMs: number | null;
    sizeBytes: number | null;
    journalMode: string | null;
    migrationsApplied: number | null;
    thresholds: HealthThresholds;
    detail: string;
  };
  checks: HealthCheck[];
  note: string;
}

/** Injectable probes keep thresholds and unavailable states testable. */
export interface ServerHealthProbes {
  now(): number;
  osUptimeSeconds(): number;
  cpu(): Promise<{ systemPercent: number | null; processPercent: number | null; sampleWindowMs: number } | null>;
  memory(): { totalBytes: number; freeBytes: number; usedBytes: number; processRssBytes: number };
  disk(): Promise<{ totalBytes: number; freeBytes: number } | null>;
  database(): Promise<{
    latencyMs: number;
    sizeBytes: number | null;
    journalMode: string | null;
    migrationsApplied: number | null;
  }>;
  process(): { uptimeSeconds: number; startedAt: string; nodeVersion: string };
  system(): { platform: string; release: string; arch: string; cpuModel: string; cpuCores: number };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

/**
 * Sample current load over a short window instead of reporting the average
 * since boot. Process share is relative to total machine capacity.
 */
async function defaultCpuProbe(): Promise<{
  systemPercent: number | null;
  processPercent: number | null;
  sampleWindowMs: number;
}> {
  const first = cpuTimes();
  const processFirst = process.cpuUsage();
  const startedAt = process.hrtime.bigint();

  await delay(CPU_SAMPLE_WINDOW_MS);

  const second = cpuTimes();
  const processSecond = process.cpuUsage(processFirst);
  const elapsedMs = Math.max(1, Number(process.hrtime.bigint() - startedAt) / 1e6);

  const totalDelta = second.total - first.total;
  const idleDelta = second.idle - first.idle;
  const cores = Math.max(1, os.cpus().length);

  let systemPercent: number | null = null;
  if (totalDelta > 0) {
    const usage = (1 - idleDelta / totalDelta) * 100;
    if (Number.isFinite(usage)) systemPercent = round(Math.min(100, Math.max(0, usage)));
  }

  const processMicros = processSecond.user + processSecond.system;
  const processPercent = Number.isFinite(processMicros)
    ? round(Math.min(100, Math.max(0, (processMicros / 1000 / (elapsedMs * cores)) * 100)))
    : null;

  return { systemPercent, processPercent, sampleWindowMs: Math.round(elapsedMs) };
}

/**
 * Free space on the volume that holds PROCTIFY data. The path is used locally
 * only and is never included in the response.
 */
async function defaultDiskProbe(): Promise<{ totalBytes: number; freeBytes: number } | null> {
  const stats = await fs.promises.statfs(path.dirname(DB_FILE));
  const totalBytes = Number(stats.bsize) * Number(stats.blocks);
  const freeBytes = Number(stats.bsize) * Number(stats.bavail);
  if (!Number.isFinite(totalBytes) || !Number.isFinite(freeBytes) || totalBytes <= 0) return null;
  return { totalBytes, freeBytes };
}

/** One trivial round-trip plus cheap metadata. No table scan and no write. */
async function defaultDatabaseProbe(): Promise<{
  latencyMs: number;
  sizeBytes: number | null;
  journalMode: string | null;
  migrationsApplied: number | null;
}> {
  const startedAt = process.hrtime.bigint();
  db.prepare('SELECT 1 AS ok').get();
  const latencyMs = Number(process.hrtime.bigint() - startedAt) / 1e6;

  let sizeBytes: number | null = null;
  try {
    const stats = fs.statSync(DB_FILE);
    sizeBytes = Number(stats.size) || null;
  } catch {
    sizeBytes = null;
  }

  let journalMode: string | null = null;
  try {
    const mode = db.pragma('journal_mode', { simple: true });
    if (typeof mode === 'string') journalMode = mode.toLowerCase();
  } catch {
    journalMode = null;
  }

  let migrationsApplied: number | null = null;
  try {
    const row = db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get() as
      | { count: number }
      | undefined;
    if (row) migrationsApplied = Number(row.count);
  } catch {
    migrationsApplied = null;
  }

  return { latencyMs, sizeBytes, journalMode, migrationsApplied };
}

export const defaultServerHealthProbes: ServerHealthProbes = {
  now: () => Date.now(),
  osUptimeSeconds: () => os.uptime(),
  cpu: defaultCpuProbe,
  memory: () => {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    return {
      totalBytes,
      freeBytes,
      usedBytes: Math.max(0, totalBytes - freeBytes),
      processRssBytes: process.memoryUsage().rss,
    };
  },
  disk: defaultDiskProbe,
  database: defaultDatabaseProbe,
  process: () => {
    const uptimeSeconds = Math.round(process.uptime());
    return {
      uptimeSeconds,
      startedAt: new Date(Date.now() - uptimeSeconds * 1000).toISOString(),
      nodeVersion: process.version,
    };
  },
  system: () => {
    const cpus = os.cpus();
    return {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpuModel: cpus[0]?.model?.trim() || 'Unknown CPU',
      cpuCores: cpus.length,
    };
  },
};

function round(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function percent(used: number, total: number): number | null {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;
  return round((used / total) * 100);
}

function thresholdStatus(value: number | null, thresholds: HealthThresholds): HealthStatus {
  if (value === null || !Number.isFinite(value)) return 'unavailable';
  if (value >= thresholds.critical) return 'critical';
  if (value >= thresholds.warning) return 'warning';
  return 'healthy';
}

async function safe<T>(probe: () => Promise<T> | T, fallback: T): Promise<T> {
  try {
    return await probe();
  } catch {
    return fallback;
  }
}

function countStatuses(statuses: HealthStatus[]): Record<HealthStatus, number> {
  const counts: Record<HealthStatus, number> = { healthy: 0, warning: 0, critical: 0, unavailable: 0 };
  for (const status of statuses) counts[status] += 1;
  return counts;
}

let cache: { at: number; value: ServerHealth } | null = null;

/** Test helper: the collector caches briefly so repeated polling stays cheap. */
export function resetServerHealthCache(): void {
  cache = null;
}

export interface ReadServerHealthOptions {
  /** Bypass the short-lived cache (manual refresh). */
  fresh?: boolean;
}

export async function readServerHealth(
  probes: ServerHealthProbes = defaultServerHealthProbes,
  options: ReadServerHealthOptions = {}
): Promise<ServerHealth> {
  const ttlMs = Math.max(1, config.serverHealthCacheSeconds) * 1000;
  const nowMs = Date.now();
  const cacheable = probes === defaultServerHealthProbes;

  if (cacheable && !options.fresh && cache && nowMs - cache.at < ttlMs) {
    return cache.value;
  }

  // Backend process
  const processSample = await safe(() => probes.process(), null);
  const backendStatus: HealthStatus = processSample ? 'healthy' : 'unavailable';
  const backend = {
    status: backendStatus,
    uptimeSeconds: processSample?.uptimeSeconds ?? 0,
    startedAt: processSample?.startedAt ?? new Date(nowMs).toISOString(),
    nodeVersion: processSample?.nodeVersion ?? 'unavailable',
    detail: processSample
      ? 'The backend process answered this request, so it is running.'
      : 'Backend process details are unavailable.',
  };

  // Host
  const systemSample = await safe(() => probes.system(), null);
  const system = {
    platform: systemSample?.platform ?? 'unavailable',
    release: systemSample?.release ?? '',
    arch: systemSample?.arch ?? '',
    uptimeSeconds: await safe(() => Math.round(probes.osUptimeSeconds()), 0),
    cpuModel: systemSample?.cpuModel ?? 'Unavailable',
    cpuCores: systemSample?.cpuCores ?? 0,
  };

  // CPU
  const cpuSample = await safe(() => probes.cpu(), null);
  const systemPercent =
    cpuSample && cpuSample.systemPercent !== null && Number.isFinite(cpuSample.systemPercent)
      ? round(cpuSample.systemPercent)
      : null;
  const processPercent =
    cpuSample && cpuSample.processPercent !== null && Number.isFinite(cpuSample.processPercent)
      ? round(cpuSample.processPercent)
      : null;
  const cpu = {
    status: thresholdStatus(systemPercent, CPU_THRESHOLDS),
    systemPercent,
    processPercent,
    sampleWindowMs: cpuSample?.sampleWindowMs ?? CPU_SAMPLE_WINDOW_MS,
    thresholds: CPU_THRESHOLDS,
    detail:
      systemPercent === null
        ? 'CPU usage could not be measured on this host.'
        : 'Combined system CPU utilisation sampled over a short interval.',
  };

  // Memory
  const memorySample = await safe(() => probes.memory(), null);
  const memoryTotal = memorySample && memorySample.totalBytes > 0 ? memorySample.totalBytes : null;
  const memoryUsed =
    memorySample && memoryTotal !== null ? Math.min(memoryTotal, Math.max(0, memorySample.usedBytes)) : null;
  const memoryFree =
    memorySample && memoryTotal !== null ? Math.min(memoryTotal, Math.max(0, memorySample.freeBytes)) : null;
  const memoryPercent = memoryTotal !== null && memoryUsed !== null ? percent(memoryUsed, memoryTotal) : null;
  const memory = {
    status: thresholdStatus(memoryPercent, MEMORY_THRESHOLDS),
    totalBytes: memoryTotal,
    usedBytes: memoryUsed,
    freeBytes: memoryFree,
    usedPercent: memoryPercent,
    processRssBytes: memorySample?.processRssBytes ?? null,
    thresholds: MEMORY_THRESHOLDS,
    detail:
      memoryPercent === null
        ? 'Memory usage could not be read from the operating system.'
        : 'Operating-system physical memory in use.',
  };

  // Disk
  const diskSample = await safe(() => probes.disk(), null);
  const diskTotal = diskSample && diskSample.totalBytes > 0 ? diskSample.totalBytes : null;
  const diskFree =
    diskSample && diskTotal !== null ? Math.min(diskTotal, Math.max(0, diskSample.freeBytes)) : null;
  const diskUsedPercent = diskTotal !== null && diskFree !== null ? percent(diskTotal - diskFree, diskTotal) : null;
  const disk = {
    status: thresholdStatus(diskUsedPercent, DISK_THRESHOLDS),
    totalBytes: diskTotal,
    usedBytes: diskTotal !== null && diskFree !== null ? diskTotal - diskFree : null,
    freeBytes: diskFree,
    usedPercent: diskUsedPercent,
    thresholds: DISK_THRESHOLDS,
    detail:
      diskUsedPercent === null
        ? 'Available disk space could not be read for the database volume.'
        : 'Space used on the volume that stores PROCTIFY data.',
  };

  // Database
  let databaseSample: Awaited<ReturnType<ServerHealthProbes['database']>> | null = null;
  try {
    databaseSample = await probes.database();
  } catch {
    databaseSample = null;
  }
  const databaseLatency =
    databaseSample && Number.isFinite(databaseSample.latencyMs) && databaseSample.latencyMs >= 0
      ? round(databaseSample.latencyMs)
      : null;
  const database = {
    status: databaseSample === null ? 'unavailable' : thresholdStatus(databaseLatency, DATABASE_THRESHOLDS),
    engine: 'sqlite' as const,
    connected: databaseSample !== null,
    latencyMs: databaseLatency,
    sizeBytes: databaseSample?.sizeBytes ?? null,
    journalMode: databaseSample?.journalMode ?? null,
    migrationsApplied: databaseSample?.migrationsApplied ?? null,
    thresholds: DATABASE_THRESHOLDS,
    detail:
      databaseSample === null
        ? 'The database connectivity check failed.'
        : 'A read-only connectivity query completed successfully.',
  };

  const applicationStatus = worstStatus([database.status, backend.status]);

  const checks: HealthCheck[] = [
    { id: 'backend', label: 'Backend process', status: backend.status, detail: backend.detail },
    {
      id: 'application',
      label: 'Application health',
      status: applicationStatus,
      detail:
        applicationStatus === 'healthy'
          ? 'The application is responding and the database is reachable.'
          : 'A core application dependency needs attention.',
    },
    { id: 'cpu', label: 'CPU', status: cpu.status, detail: cpu.detail },
    { id: 'memory', label: 'Memory', status: memory.status, detail: memory.detail },
    { id: 'disk', label: 'Disk', status: disk.status, detail: disk.detail },
    { id: 'database', label: 'Database', status: database.status, detail: database.detail },
  ];

  const statuses = checks.map((check) => check.status);
  const overallStatus = worstStatus(statuses);
  const counts = countStatuses(statuses);
  const attention = statuses.length - counts.healthy;

  const health: ServerHealth = {
    generatedAt: new Date(nowMs).toISOString(),
    overall: {
      status: overallStatus,
      counts,
      detail:
        attention === 0
          ? 'All central server checks are healthy.'
          : `${attention} of ${statuses.length} server checks need attention.`,
    },
    backend,
    system,
    cpu,
    memory,
    disk,
    database,
    checks,
    note: 'Local operating-system and database metrics only. PROCTIFY never exposes environment variables, secrets or database paths, and monitoring is read-only.',
  };

  if (cacheable) cache = { at: nowMs, value: health };
  return health;
}
