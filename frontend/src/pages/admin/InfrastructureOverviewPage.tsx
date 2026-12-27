import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Camera,
  History,
  Monitor,
  Network,
  RefreshCw,
  Router,
  Server,
  ShieldCheck,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';

type HealthStatus = 'healthy' | 'warning' | 'critical' | 'unavailable';

interface OverviewComponent {
  id: string;
  label: string;
  status: HealthStatus;
  summary: string;
  detail: string;
  href: string;
}

interface Overview {
  generatedAt: string;
  overall: { status: HealthStatus; counts: Record<HealthStatus, number>; detail: string };
  network: OverviewComponent & {
    enforced: boolean;
    boundary: string[];
    effectiveCIDRs: string[];
    policySource: 'profile' | 'environment';
    profileInvalid: boolean;
    activeProfile: { id: string; name: string; cidrs: string[] } | null;
    savedProfiles: number;
  };
  labDevices: OverviewComponent & {
    total: number;
    approved: number;
    pending: number;
    revoked: number;
    online: number;
    offline: number;
    awaitingHeartbeat: number;
    onlineWindowMinutes: number;
    lastSeenAt: string | null;
  };
  equipment: OverviewComponent & {
    total: number;
    reachable: number;
    unreachable: number;
    unknown: number;
    monitoringDisabled: number;
    lastCheckedAt: string | null;
  };
  cctv: OverviewComponent & {
    total: number;
    cameras: number;
    recorders: number;
    reachable: number;
    unreachable: number;
    unknown: number;
    monitoringDisabled: number;
    lastCheckedAt: string | null;
  };
  server: OverviewComponent & {
    cpuPercent: number | null;
    memoryPercent: number | null;
    diskPercent: number | null;
    databaseLatencyMs: number | null;
    uptimeSeconds: number;
  };
  issues: Array<{ category: string; label: string; status: HealthStatus; message: string }>;
  audit: OverviewComponent & {
    recent: Array<{
      id: string;
      eventType: string;
      resource: string | null;
      resourceType: string;
      outcome: 'success' | 'warning' | 'failure';
      actorRole: string | null;
      createdAt: string;
      metadata: Record<string, unknown>;
    }>;
  };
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

const STATUS_ORDER: HealthStatus[] = ['healthy', 'warning', 'critical', 'unavailable'];

function StatusPill({ status }: { status: HealthStatus }) {
  return (
    <span className={`inline-flex items-center px-2.5 py-1 rounded-full border text-xs font-medium ${STATUS_STYLES[status]}`}>
      {STATUS_LABELS[status]}
    </span>
  );
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

const OUTCOME_STYLES: Record<'success' | 'warning' | 'failure', string> = {
  success: 'text-emerald-700',
  warning: 'text-amber-700',
  failure: 'text-red-700',
};

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <p className="text-slate-600 text-xs">{label}</p>
      <p className="text-slate-900 text-lg font-semibold mt-0.5">{value}</p>
    </div>
  );
}

function SectionCard({
  title,
  icon,
  component,
  onOpen,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  component: OverviewComponent;
  onOpen: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="card flex flex-col">
      <div className="flex items-start justify-between gap-3">
        <h2 className="font-semibold text-slate-900 flex items-center gap-2">
          {icon} {title}
        </h2>
        <StatusPill status={component.status} />
      </div>

      <p className="text-slate-700 text-sm mt-3">{component.summary}</p>
      <div className="mt-4 flex-1">{children}</div>
      <p className="text-slate-500 text-xs mt-4">{component.detail}</p>

      <button
        onClick={onOpen}
        className="text-brand-700 hover:text-brand-700 text-sm mt-4 flex items-center gap-1.5 self-start"
      >
        Open <ArrowRight size={14} />
      </button>
    </div>
  );
}

export default function InfrastructureOverviewPage() {
  const navigate = useNavigate();
  const [overview, setOverview] = useState<Overview | null>(null);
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
      const res = await api.get('/infrastructure/overview');
      setOverview(res.data.overview);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load the infrastructure overview.');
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
          <ShieldCheck className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">Infrastructure</h1>
          <span className="text-slate-500 text-sm">/ Overview</span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={autoRefresh} onChange={(event) => setAutoRefresh(event.target.checked)} />
            Auto refresh
          </label>
          <button
            onClick={() => load(false)}
            disabled={loading || refreshing}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <RefreshCw size={15} className={refreshing ? 'animate-spin' : ''} /> Refresh
          </button>
          <button onClick={() => navigate('/admin/server')} className="btn-secondary flex items-center gap-2 text-sm py-2">
            <Server size={15} /> Server
          </button>
          <button onClick={() => navigate('/admin')} className="btn-secondary flex items-center gap-2 text-sm py-2">
            Admin
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        <div className="card">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-slate-600 flex-shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-slate-900">Read-only summary of the laboratory infrastructure</p>
              <p className="text-slate-600 text-sm mt-1">
                This dashboard aggregates the network policy, computer inventory, equipment and CCTV connectivity, and
                server health already recorded by SecureAssess. It does not poll hardware itself and does not change any
                router, switch, camera, operating-system or network setting.
              </p>
            </div>
          </div>
        </div>

        {loading ? (
          <p className="text-slate-500 text-sm py-16 text-center">Loading infrastructure overview...</p>
        ) : !overview ? (
          <p className="text-red-700 text-sm py-16 text-center">The infrastructure overview is unavailable.</p>
        ) : (
          <>
            <div className="card">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <p className="text-slate-600 text-xs uppercase tracking-wide">Overall infrastructure status</p>
                  <div className="flex items-center gap-3 mt-2">
                    <StatusPill status={overview.overall.status} />
                    <span className="text-slate-600 text-sm">{overview.overall.detail}</span>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-3">
                  {STATUS_ORDER.map((status) => (
                    <div key={status} className="text-center px-3 py-2 rounded-lg border border-slate-200 bg-slate-50">
                      <p className="text-slate-900 text-xl font-bold">{overview.overall.counts[status]}</p>
                      <p className="text-slate-600 text-[11px] uppercase tracking-wide">{STATUS_LABELS[status]}</p>
                    </div>
                  ))}
                </div>
              </div>
              <p className="text-slate-500 text-xs mt-4">
                Last updated {new Date(overview.generatedAt).toLocaleString()} · Unavailable means a section is not
                configured or could not be read, not that it failed an examination.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <SectionCard
                title="Network"
                icon={<Network size={16} className="text-brand-700" />}
                component={overview.network}
                onOpen={() => navigate('/admin/infrastructure')}
              >
                <div className="grid grid-cols-2 gap-3">
                  <Metric label="LAN enforcement" value={overview.network.enforced ? 'Active' : 'Inactive'} />
                  <Metric label="Policy source" value={overview.network.policySource === 'profile' ? 'Profile' : 'Environment'} />
                  <Metric label="Saved profiles" value={overview.network.savedProfiles} />
                  <Metric label="Active profile" value={overview.network.activeProfile?.name ?? 'None'} />
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {overview.network.effectiveCIDRs.map((cidr) => (
                    <span key={cidr} className="bg-slate-50 border border-slate-200 rounded px-2 py-0.5 text-xs text-slate-700 font-mono">
                      {cidr}
                    </span>
                  ))}
                </div>
              </SectionCard>

              <SectionCard
                title="Laboratory computers"
                icon={<Monitor size={16} className="text-brand-700" />}
                component={overview.labDevices}
                onOpen={() => navigate('/admin/infrastructure')}
              >
                <div className="grid grid-cols-3 gap-2">
                  <Metric label="Total" value={overview.labDevices.total} />
                  <Metric label="Approved" value={overview.labDevices.approved} />
                  <Metric label="Pending" value={overview.labDevices.pending} />
                  <Metric label="Revoked" value={overview.labDevices.revoked} />
                  <Metric label="Online" value={overview.labDevices.online} />
                  <Metric label="Offline" value={overview.labDevices.offline} />
                </div>
                <p className="text-slate-600 text-xs mt-3">
                  Last heartbeat: {overview.labDevices.lastSeenAt ?? 'none recorded'} · Awaiting first heartbeat:{' '}
                  {overview.labDevices.awaitingHeartbeat} · Online window {overview.labDevices.onlineWindowMinutes}m
                </p>
              </SectionCard>

              <SectionCard
                title="Routers and switches"
                icon={<Router size={16} className="text-brand-700" />}
                component={overview.equipment}
                onOpen={() => navigate('/admin/equipment')}
              >
                <div className="grid grid-cols-4 gap-2">
                  <Metric label="Total" value={overview.equipment.total} />
                  <Metric label="Reachable" value={overview.equipment.reachable} />
                  <Metric label="Unreachable" value={overview.equipment.unreachable} />
                  <Metric label="Not checked" value={overview.equipment.unknown} />
                </div>
                <p className="text-slate-600 text-xs mt-3">
                  Last check: {overview.equipment.lastCheckedAt ?? 'never'} · TCP reachability only, no SNMP data
                </p>
              </SectionCard>

              <SectionCard
                title="CCTV and NVR"
                icon={<Camera size={16} className="text-brand-700" />}
                component={overview.cctv}
                onOpen={() => navigate('/admin/cctv')}
              >
                <div className="grid grid-cols-4 gap-2">
                  <Metric label="Total" value={overview.cctv.total} />
                  <Metric label="Cameras" value={overview.cctv.cameras} />
                  <Metric label="Recorders" value={overview.cctv.recorders} />
                  <Metric label="Reachable" value={overview.cctv.reachable} />
                </div>
                <p className="text-slate-600 text-xs mt-3">
                  Unreachable: {overview.cctv.unreachable} · Last check: {overview.cctv.lastCheckedAt ?? 'never'}
                </p>
              </SectionCard>

              <SectionCard
                title="Central server"
                icon={<Activity size={16} className="text-brand-700" />}
                component={overview.server}
                onOpen={() => navigate('/admin/server')}
              >
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Metric label="CPU" value={overview.server.cpuPercent === null ? '—' : `${overview.server.cpuPercent}%`} />
                  <Metric
                    label="Memory"
                    value={overview.server.memoryPercent === null ? '—' : `${overview.server.memoryPercent}%`}
                  />
                  <Metric label="Disk" value={overview.server.diskPercent === null ? '—' : `${overview.server.diskPercent}%`} />
                  <Metric label="Uptime" value={formatUptime(overview.server.uptimeSeconds)} />
                </div>
                <p className="text-slate-600 text-xs mt-3">
                  Database read latency: {overview.server.databaseLatencyMs ?? '—'} ms
                </p>
              </SectionCard>

              <SectionCard
                title="Infrastructure audit"
                icon={<History size={16} className="text-brand-700" />}
                component={overview.audit}
                onOpen={() => navigate('/admin')}
              >
                {overview.audit.recent.length === 0 ? (
                  <p className="text-slate-500 text-sm">No infrastructure events recorded yet.</p>
                ) : (
                  <div className="table-wrap">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-slate-600 border-b border-slate-200">
                          <th className="py-1.5 pr-3 font-medium">Event</th>
                          <th className="py-1.5 pr-3 font-medium">Resource</th>
                          <th className="py-1.5 pr-3 font-medium">Outcome</th>
                          <th className="py-1.5 font-medium">Time</th>
                        </tr>
                      </thead>
                      <tbody>
                        {overview.audit.recent.slice(0, 6).map((event) => (
                          <tr key={event.id} className="border-b border-slate-200 last:border-0">
                            <td className="py-1.5 pr-3 text-brand-700 font-mono">{event.eventType}</td>
                            <td className="py-1.5 pr-3 text-slate-700">{event.resource ?? '—'}</td>
                            <td className={`py-1.5 pr-3 capitalize ${OUTCOME_STYLES[event.outcome]}`}>{event.outcome}</td>
                            <td className="py-1.5 text-slate-500 whitespace-nowrap">{event.createdAt}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </SectionCard>
            </div>

            <div className="card">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <AlertTriangle size={16} className="text-amber-700" /> Recent monitoring issues
              </h2>
              {overview.issues.length === 0 ? (
                <p className="text-emerald-700/80 text-sm mt-3">No monitoring issues reported.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {overview.issues.map((issue) => (
                    <li
                      key={issue.category}
                      className="flex flex-col sm:flex-row sm:items-center gap-2 bg-slate-50 rounded-lg px-3 py-2"
                    >
                      <div className="flex items-center gap-2 sm:w-64 shrink-0">
                        <StatusPill status={issue.status} />
                        <span className="text-slate-900 text-sm">{issue.label}</span>
                      </div>
                      <span className="text-slate-600 text-xs">{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="card">
              <h2 className="font-semibold text-slate-900">Section status</h2>
              <div className="mt-3 divide-y divide-slate-200">
                {[overview.network, overview.labDevices, overview.equipment, overview.cctv, overview.server, overview.audit].map(
                  (section) => (
                    <div key={section.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                      <div className="flex items-center gap-3">
                        <span className="text-slate-900 text-sm w-48">{section.label}</span>
                        <StatusPill status={section.status} />
                        <span className="text-slate-600 text-xs">{section.summary}</span>
                      </div>
                      <button
                        onClick={() => navigate(section.href)}
                        className="text-brand-700 hover:text-brand-700 text-xs self-start sm:self-auto"
                      >
                        Open
                      </button>
                    </div>
                  )
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
