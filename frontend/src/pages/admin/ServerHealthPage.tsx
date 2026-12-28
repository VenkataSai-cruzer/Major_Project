import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Cpu,
  Database,
  HardDrive,
  MemoryStick,
  RefreshCw,
  Server,
  Timer,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';

type HealthStatus = 'healthy' | 'warning' | 'critical' | 'unavailable';

interface HealthThresholds {
  warning: number;
  critical: number;
}

interface ServerHealth {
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
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number | null;
    processRssBytes: number;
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
    engine: string;
    connected: boolean;
    latencyMs: number | null;
    sizeBytes: number | null;
    journalMode: string | null;
    migrationsApplied: number | null;
    thresholds: HealthThresholds;
    detail: string;
  };
  checks: Array<{ id: string; label: string; status: HealthStatus; detail: string }>;
}

const STATUS_STYLES: Record<HealthStatus, string> = {
  healthy: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
  warning: 'bg-amber-500/15 text-amber-700 border-amber-500/30',
  critical: 'bg-red-500/15 text-red-700 border-red-500/30',
  unavailable: 'bg-slate-100 text-slate-600 border-slate-200',
};

const STATUS_LABELS: Record<HealthStatus, string> = {
  healthy: 'Healthy',
  warning: 'Warning',
  critical: 'Critical',
  unavailable: 'Unavailable',
};

function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function StatusPill({ status }: { status: HealthStatus }) {
  return (
    <span className={`inline-flex items-center px-2.5 py-1 rounded-full border text-xs font-medium ${STATUS_STYLES[status]}`}>
      {STATUS_LABELS[status]}
    </span>
  );
}

function UsageBar({ percent, thresholds }: { percent: number | null; thresholds: HealthThresholds }) {
  const value = percent ?? 0;
  const tone =
    percent === null || percent >= thresholds.critical
      ? 'bg-red-500'
      : percent >= thresholds.warning
        ? 'bg-amber-500'
        : 'bg-emerald-500';

  return (
    <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden" role="presentation">
      <div className={`h-full ${tone} transition-all duration-300`} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}

export default function ServerHealthPage() {
  const navigate = useNavigate();
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const inFlight = useRef(false);

  const load = useCallback(async (initial = false) => {
    // Never stack polls: a slow response must not cause duplicate requests.
    if (inFlight.current) return;
    inFlight.current = true;
    if (initial) setLoading(true);
    else setRefreshing(true);

    try {
      const res = await api.get('/infrastructure/server');
      setHealth(res.data.health);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load server health.');
    } finally {
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(true);
  }, [load]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load(false);
    }, 15000);
    return () => clearInterval(timer);
  }, [autoRefresh, load]);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="app-header px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Server className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">Central server</h1>
          <span className="text-slate-500 text-sm">/ Health monitoring</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(event) => setAutoRefresh(event.target.checked)}
            />
            Auto refresh
          </label>
          <button
            onClick={() => load(false)}
            disabled={loading || refreshing}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} /> Refresh
          </button>
          <button
            onClick={() => navigate('/admin/infrastructure/overview')}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <ArrowLeft size={15} /> Overview
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <div className="card">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-slate-600 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-slate-900">Read-only operational monitoring</p>
              <p className="text-slate-600 text-sm mt-1">
                These values are observed from the running backend and the local operating system. Monitoring never
                changes server configuration and never blocks examination requests. Environment variables, passwords,
                keys and database paths are never exposed.
              </p>
            </div>
          </div>
        </div>

        {loading ? (
          <p className="text-slate-500 text-sm py-16 text-center">Reading server health...</p>
        ) : !health ? (
          <p className="text-red-700 text-sm py-16 text-center">Server health is unavailable.</p>
        ) : (
          <>
            <div className="card flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <p className="text-slate-600 text-xs uppercase tracking-wide">Overall status</p>
                <div className="flex items-center gap-3 mt-2">
                  <StatusPill status={health.overall.status} />
                  <span className="text-slate-600 text-sm">{health.overall.detail}</span>
                </div>
              </div>
              <div className="text-right">
                <p className="text-slate-500 text-xs">Last updated</p>
                <p className="text-slate-700 text-sm font-mono">{new Date(health.generatedAt).toLocaleString()}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card">
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                    <Cpu size={16} className="text-brand-700" /> CPU
                  </h2>
                  <StatusPill status={health.cpu.status} />
                </div>
                <p className="text-3xl font-bold text-slate-900 mt-4">
                  {health.cpu.systemPercent === null ? '—' : `${health.cpu.systemPercent}%`}
                </p>
                <div className="mt-3">
                  <UsageBar percent={health.cpu.systemPercent} thresholds={health.cpu.thresholds} />
                </div>
                <div className="mt-4 space-y-1 text-xs text-slate-600">
                  <p>Warning at {health.cpu.thresholds.warning}% · critical at {health.cpu.thresholds.critical}%</p>
                  <p>{health.system.cpuCores} logical cores · {health.system.cpuModel}</p>
                  <p>Backend process share: {health.cpu.processPercent ?? '—'}% of total capacity</p>
                </div>
                <p className="text-slate-500 text-xs mt-3">{health.cpu.detail}</p>
              </div>

              <div className="card">
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                    <MemoryStick size={16} className="text-brand-700" /> Memory
                  </h2>
                  <StatusPill status={health.memory.status} />
                </div>
                <p className="text-3xl font-bold text-slate-900 mt-4">
                  {health.memory.usedPercent === null ? '—' : `${health.memory.usedPercent}%`}
                </p>
                <div className="mt-3">
                  <UsageBar percent={health.memory.usedPercent} thresholds={health.memory.thresholds} />
                </div>
                <div className="mt-4 space-y-1 text-xs text-slate-600">
                  <p>
                    {formatBytes(health.memory.usedBytes)} used of {formatBytes(health.memory.totalBytes)} ·{' '}
                    {formatBytes(health.memory.freeBytes)} free
                  </p>
                  <p>Backend process RSS: {formatBytes(health.memory.processRssBytes)}</p>
                  <p>Warning at {health.memory.thresholds.warning}% · critical at {health.memory.thresholds.critical}%</p>
                </div>
                <p className="text-slate-500 text-xs mt-3">{health.memory.detail}</p>
              </div>

              <div className="card">
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                    <HardDrive size={16} className="text-brand-700" /> Disk space
                  </h2>
                  <StatusPill status={health.disk.status} />
                </div>
                <p className="text-3xl font-bold text-slate-900 mt-4">
                  {health.disk.usedPercent === null ? '—' : `${health.disk.usedPercent}%`}
                </p>
                <div className="mt-3">
                  <UsageBar percent={health.disk.usedPercent} thresholds={health.disk.thresholds} />
                </div>
                <div className="mt-4 space-y-1 text-xs text-slate-600">
                  <p>
                    {formatBytes(health.disk.freeBytes)} free of {formatBytes(health.disk.totalBytes)}
                  </p>
                  <p>Warning at {health.disk.thresholds.warning}% · critical at {health.disk.thresholds.critical}%</p>
                </div>
                <p className="text-slate-500 text-xs mt-3">{health.disk.detail}</p>
              </div>

              <div className="card">
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                    <Database size={16} className="text-brand-700" /> Database
                  </h2>
                  <StatusPill status={health.database.status} />
                </div>
                <p className="text-3xl font-bold text-slate-900 mt-4">
                  {health.database.connected ? 'Connected' : 'Unavailable'}
                </p>
                <div className="mt-4 space-y-1 text-xs text-slate-600">
                  <p>
                    Engine: {health.database.engine.toUpperCase()}
                    {health.database.journalMode ? ` · journal ${health.database.journalMode}` : ''}
                  </p>
                  <p>Read probe latency: {health.database.latencyMs ?? '—'} ms</p>
                  <p>Database size: {formatBytes(health.database.sizeBytes)}</p>
                  <p>Migrations applied: {health.database.migrationsApplied ?? '—'}</p>
                </div>
                <p className="text-slate-500 text-xs mt-3">{health.database.detail}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="card">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2 mb-4">
                  <Activity size={16} className="text-brand-700" /> Backend process
                </h2>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <p className="text-slate-600 text-xs">Status</p>
                    <p className="text-slate-900 mt-1">{health.backend.detail}</p>
                  </div>
                  <div>
                    <p className="text-slate-600 text-xs">Uptime</p>
                    <p className="text-slate-900 mt-1">{formatUptime(health.backend.uptimeSeconds)}</p>
                  </div>
                  <div>
                    <p className="text-slate-600 text-xs">Started</p>
                    <p className="text-slate-700 mt-1 font-mono text-xs">
                      {new Date(health.backend.startedAt).toLocaleString()}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-600 text-xs">Runtime</p>
                    <p className="text-slate-700 mt-1 font-mono text-xs">Node {health.backend.nodeVersion}</p>
                  </div>
                </div>
              </div>

              <div className="card">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2 mb-4">
                  <Timer size={16} className="text-brand-700" /> Host
                </h2>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <p className="text-slate-600 text-xs">Platform</p>
                    <p className="text-slate-900 mt-1">
                      {health.system.platform} {health.system.release}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-600 text-xs">Architecture</p>
                    <p className="text-slate-900 mt-1">{health.system.arch}</p>
                  </div>
                  <div>
                    <p className="text-slate-600 text-xs">Host uptime</p>
                    <p className="text-slate-900 mt-1">{formatUptime(health.system.uptimeSeconds)}</p>
                  </div>
                  <div>
                    <p className="text-slate-600 text-xs">Checks</p>
                    <p className="text-slate-900 mt-1">
                      {health.checks.filter((check) => check.status === 'healthy').length} of {health.checks.length}{' '}
                      healthy
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="card p-0 overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="font-semibold text-slate-900">Health checks</h2>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-6 py-3">Component</th>
                    <th className="text-left px-6 py-3">Status</th>
                    <th className="text-left px-6 py-3">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {health.checks.map((check) => (
                    <tr key={check.id} className="border-t border-slate-200">
                      <td className="px-6 py-3 text-slate-900 font-medium">{check.label}</td>
                      <td className="px-6 py-3">
                        <StatusPill status={check.status} />
                      </td>
                      <td className="px-6 py-3 text-slate-600 text-xs">{check.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
