/**
 * Unified, read-only infrastructure overview for the Admin dashboard.
 *
 * This aggregates the existing inventory, observation and network policy
 * features. It does not poll hardware itself, does not write to the database and
 * never performs remediation: it only reports what the existing services already
 * recorded, plus the Phase 2G central-server health snapshot.
 *
 * Every category keeps its own status, so the overall summary can never make a
 * failing or unavailable component look healthy.
 */
import db from '../../db/database';
import { getEnvironmentBoundary, resolveEffectiveNetworkPolicy } from '../../services/networkPolicy';
import { getNetworkDiagnostics } from './diagnostics';
import { listInfrastructureEvents, type InfrastructureEvent } from './infrastructureEvents';
import { readServerHealth, worstStatus, type HealthStatus } from './serverHealth';

/** A computer counts as online only while its credential heartbeat is fresh. */
export const DEVICE_ONLINE_WINDOW_MINUTES = 5;

const RECENT_EVENT_LIMIT = 25;

export interface OverviewComponent {
  id: string;
  label: string;
  status: HealthStatus;
  summary: string;
  detail: string;
  href: string;
}

export interface NetworkSection extends OverviewComponent {
  enforced: boolean;
  boundary: string[];
  effectiveCIDRs: string[];
  policySource: 'profile' | 'environment' | 'unavailable';
  profileInvalid: boolean;
  activeProfile: { id: string; name: string; cidrs: string[] } | null;
  savedProfiles: number;
  observedInterfaceCount: number | null;
  lastCheckedAt: string | null;
}

export interface LabDevicesSection extends OverviewComponent {
  total: number;
  approved: number;
  pending: number;
  revoked: number;
  online: number;
  offline: number;
  awaitingHeartbeat: number;
  onlineWindowMinutes: number;
  lastSeenAt: string | null;
  lastCheckedAt: string | null;
}

export interface EquipmentSection extends OverviewComponent {
  total: number;
  reachable: number;
  unreachable: number;
  unknown: number;
  monitoringDisabled: number;
  lastCheckedAt: string | null;
}

export interface CctvSection extends EquipmentSection {
  cameras: number;
  recorders: number;
}

export interface ServerSection extends OverviewComponent {
  cpuPercent: number | null;
  memoryPercent: number | null;
  diskPercent: number | null;
  databaseLatencyMs: number | null;
  uptimeSeconds: number;
}

export interface AuditSection extends OverviewComponent {
  recent: InfrastructureEvent[];
}

export interface OverviewIssue {
  category: string;
  label: string;
  status: HealthStatus;
  message: string;
}

export interface InfrastructureOverview {
  generatedAt: string;
  overall: { status: HealthStatus; counts: Record<HealthStatus, number>; detail: string };
  network: NetworkSection;
  labDevices: LabDevicesSection;
  equipment: EquipmentSection;
  cctv: CctvSection;
  server: ServerSection;
  audit: AuditSection;
  checks: Array<{ id: string; label: string; status: HealthStatus }>;
  issues: OverviewIssue[];
  note: string;
}

const NETWORK_HREF = '/admin/infrastructure';
const NETWORK_NOTE =
  'Application policy only. Changing a profile never changes the operating-system adapter, switch, router, DHCP, VLAN or firewall.';

const EQUIPMENT_DETAIL =
  'TCP management-port reachability only. PROCTIFY does not collect SNMP hardware health, interface statistics, firmware or configuration data.';
const CCTV_DETAIL =
  'Connectivity monitoring only. No live video, ONVIF/RTSP streaming, snapshots, recording validation or analytics.';

function countStatuses(statuses: HealthStatus[]): Record<HealthStatus, number> {
  const counts: Record<HealthStatus, number> = { healthy: 0, warning: 0, critical: 0, unavailable: 0 };
  for (const status of statuses) counts[status] += 1;
  return counts;
}

function networkSection(): NetworkSection {
  const base: NetworkSection = {
    id: 'network',
    label: 'Network',
    href: NETWORK_HREF,
    status: 'unavailable',
    summary: 'Network configuration could not be read.',
    detail: NETWORK_NOTE,
    enforced: false,
    boundary: [],
    effectiveCIDRs: [],
    policySource: 'unavailable',
    profileInvalid: false,
    activeProfile: null,
    savedProfiles: 0,
    observedInterfaceCount: null,
    lastCheckedAt: null,
  };

  try {
    const boundary = getEnvironmentBoundary();
    const policy = resolveEffectiveNetworkPolicy();
    const checkedAt = new Date().toISOString();

    const savedRow = db.prepare('SELECT COUNT(*) AS count FROM network_profiles').get() as
      | { count: number }
      | undefined;
    const savedProfiles = Number(savedRow?.count) || 0;

    let observedInterfaceCount: number | null = null;
    try {
      // Reuses the existing diagnostics helper rather than reading interfaces twice.
      observedInterfaceCount = getNetworkDiagnostics().observed.length;
    } catch {
      observedInterfaceCount = null;
    }

    const configured = boundary.length > 0 || policy.cidrs.length > 0;
    const section: NetworkSection = {
      ...base,
      enforced: configured,
      boundary,
      effectiveCIDRs: policy.cidrs,
      policySource: policy.source,
      profileInvalid: policy.profileInvalid,
      activeProfile:
        policy.source === 'profile' && policy.profileId
          ? { id: policy.profileId, name: policy.profileName ?? 'Active profile', cidrs: policy.cidrs }
          : null,
      savedProfiles,
      observedInterfaceCount,
      lastCheckedAt: checkedAt,
      summary: configured ? policy.cidrs.join(', ') : 'No laboratory network policy configured.',
    };

    if (!configured) {
      return {
        ...section,
        status: 'unavailable',
        detail: 'No laboratory network policy is configured. LAB_SUBNET_CIDRS is empty and no profile is active.',
      };
    }
    if (policy.profileInvalid) {
      return {
        ...section,
        status: 'warning',
        detail: 'The active network profile is outside the current environment boundary and is not applied.',
      };
    }
    return {
      ...section,
      status: 'healthy',
      detail:
        policy.source === 'profile'
          ? `Network profile "${policy.profileName ?? policy.profileId}" is active. ${NETWORK_NOTE}`
          : `No network profile is active; the configured environment boundary applies at examination start. ${NETWORK_NOTE}`,
    };
  } catch {
    return base;
  }
}

function labDevicesSection(): LabDevicesSection {
  const base: LabDevicesSection = {
    id: 'labDevices',
    label: 'Laboratory computers',
    href: NETWORK_HREF,
    status: 'unavailable',
    summary: 'Device inventory could not be read.',
    detail: 'Device identity is the credential presented by the Lab Agent; IP address and heartbeat do not prove physical presence.',
    total: 0,
    approved: 0,
    pending: 0,
    revoked: 0,
    online: 0,
    offline: 0,
    awaitingHeartbeat: 0,
    onlineWindowMinutes: DEVICE_ONLINE_WINDOW_MINUTES,
    lastSeenAt: null,
    lastCheckedAt: null,
  };

  try {
    const statusRows = db
      .prepare('SELECT status, COUNT(*) AS count FROM lab_devices GROUP BY status')
      .all() as Array<{ status: string; count: number }>;

    let approved = 0;
    let pending = 0;
    let revoked = 0;
    for (const row of statusRows) {
      const count = Number(row.count) || 0;
      if (row.status === 'approved') approved += count;
      else if (row.status === 'pending') pending += count;
      else if (row.status === 'revoked') revoked += count;
    }
    const total = approved + pending + revoked;

    const onlineRow = db
      .prepare(
        `SELECT COUNT(*) AS count FROM lab_devices
          WHERE status = 'approved' AND lastSeenAt IS NOT NULL AND lastSeenAt >= datetime('now', ?)`
      )
      .get(`-${DEVICE_ONLINE_WINDOW_MINUTES} minutes`) as { count: number } | undefined;
    const online = Number(onlineRow?.count) || 0;

    const awaitingRow = db
      .prepare("SELECT COUNT(*) AS count FROM lab_devices WHERE status = 'approved' AND lastSeenAt IS NULL")
      .get() as { count: number } | undefined;
    const awaitingHeartbeat = Number(awaitingRow?.count) || 0;

    const lastSeenRow = db.prepare('SELECT MAX(lastSeenAt) AS lastSeenAt FROM lab_devices').get() as
      | { lastSeenAt: string | null }
      | undefined;

    const offline = Math.max(0, approved - online);
    const section: LabDevicesSection = {
      ...base,
      total,
      approved,
      pending,
      revoked,
      online,
      offline,
      awaitingHeartbeat,
      lastSeenAt: lastSeenRow?.lastSeenAt ?? null,
      lastCheckedAt: new Date().toISOString(),
      summary: `${total} registered · ${approved} approved · ${online} online`,
    };

    if (total === 0) {
      return {
        ...section,
        status: 'unavailable',
        detail: 'No laboratory computers are registered, so no device health is available.',
      };
    }
    if (pending > 0) {
      return {
        ...section,
        status: 'warning',
        detail: `${pending} registered computer${pending === 1 ? '' : 's'} awaiting administrator approval.`,
      };
    }
    if (approved === 0) {
      return {
        ...section,
        status: 'unavailable',
        detail: 'No approved laboratory computers, so no device health is available.',
      };
    }
    if (awaitingHeartbeat > 0) {
      return {
        ...section,
        status: 'warning',
        detail: `${awaitingHeartbeat} approved computer${awaitingHeartbeat === 1 ? ' has' : 's have'} never sent a heartbeat.`,
      };
    }
    if (offline > 0) {
      return {
        ...section,
        status: 'warning',
        detail: `${offline} approved computer${offline === 1 ? ' has' : 's have'} not sent a heartbeat in the last ${DEVICE_ONLINE_WINDOW_MINUTES} minutes.`,
      };
    }
    return {
      ...section,
      status: 'healthy',
      detail: `All ${approved} approved computer${approved === 1 ? '' : 's'} reported a heartbeat in the last ${DEVICE_ONLINE_WINDOW_MINUTES} minutes.`,
    };
  } catch {
    return base;
  }
}

interface ObservationAggregate {
  total: number;
  enabled: number;
  reachable: number;
  unreachable: number;
  unknown: number;
  monitoringDisabled: number;
  lastCheckedAt: string | null;
}

function aggregateObservations(table: 'network_equipment' | 'cctv_devices'): ObservationAggregate {
  const rows = db
    .prepare(
      `SELECT monitoringEnabled, observedStatus, COUNT(*) AS count, MAX(observedAt) AS lastCheckedAt
         FROM ${table}
        GROUP BY monitoringEnabled, observedStatus`
    )
    .all() as Array<{ monitoringEnabled: number; observedStatus: string | null; count: number; lastCheckedAt: string | null }>;

  const aggregate: ObservationAggregate = {
    total: 0,
    enabled: 0,
    reachable: 0,
    unreachable: 0,
    unknown: 0,
    monitoringDisabled: 0,
    lastCheckedAt: null,
  };

  for (const row of rows) {
    const count = Number(row.count) || 0;
    aggregate.total += count;
    if (!row.monitoringEnabled) {
      aggregate.monitoringDisabled += count;
      continue;
    }
    aggregate.enabled += count;
    if (row.observedStatus === 'reachable') aggregate.reachable += count;
    else if (row.observedStatus === 'unreachable') aggregate.unreachable += count;
    else aggregate.unknown += count;

    if (row.lastCheckedAt && (!aggregate.lastCheckedAt || row.lastCheckedAt > aggregate.lastCheckedAt)) {
      aggregate.lastCheckedAt = row.lastCheckedAt;
    }
  }

  return aggregate;
}

function observationResult(
  aggregate: ObservationAggregate,
  emptyMessage: string
): { status: HealthStatus; detail: string } {
  if (aggregate.total === 0) return { status: 'unavailable', detail: emptyMessage };
  if (aggregate.enabled === 0) return { status: 'unavailable', detail: 'Monitoring is disabled for every registered device.' };
  if (aggregate.unreachable > 0 && aggregate.reachable === 0) {
    return { status: 'critical', detail: `All ${aggregate.unreachable} monitored device(s) are unreachable.` };
  }
  if (aggregate.unreachable > 0) {
    return {
      status: 'warning',
      detail: `${aggregate.unreachable} of ${aggregate.enabled} monitored device(s) are unreachable.`,
    };
  }
  if (aggregate.unknown > 0) {
    return { status: 'warning', detail: `${aggregate.unknown} monitored device(s) have not been checked yet.` };
  }
  return { status: 'healthy', detail: `All ${aggregate.reachable} monitored device(s) are reachable.` };
}

function equipmentSection(): EquipmentSection {
  const base: EquipmentSection = {
    id: 'equipment',
    label: 'Routers and switches',
    href: '/admin/equipment',
    status: 'unavailable',
    summary: 'Equipment monitoring data could not be read.',
    detail: EQUIPMENT_DETAIL,
    total: 0,
    reachable: 0,
    unreachable: 0,
    unknown: 0,
    monitoringDisabled: 0,
    lastCheckedAt: null,
  };

  try {
    const aggregate = aggregateObservations('network_equipment');
    const { status, detail } = observationResult(aggregate, 'No routers or switches are registered, so no monitoring data is available.');
    return {
      ...base,
      total: aggregate.total,
      reachable: aggregate.reachable,
      unreachable: aggregate.unreachable,
      unknown: aggregate.unknown,
      monitoringDisabled: aggregate.monitoringDisabled,
      lastCheckedAt: aggregate.lastCheckedAt,
      status,
      summary: `${aggregate.total} registered · ${aggregate.reachable} reachable`,
      detail: `${detail} ${EQUIPMENT_DETAIL}`,
    };
  } catch {
    return base;
  }
}

function cctvSection(): CctvSection {
  const base: CctvSection = {
    id: 'cctv',
    label: 'CCTV and NVR',
    href: '/admin/cctv',
    status: 'unavailable',
    summary: 'CCTV and NVR monitoring data could not be read.',
    detail: CCTV_DETAIL,
    total: 0,
    reachable: 0,
    unreachable: 0,
    unknown: 0,
    monitoringDisabled: 0,
    cameras: 0,
    recorders: 0,
    lastCheckedAt: null,
  };

  try {
    const aggregate = aggregateObservations('cctv_devices');
    const typeRows = db
      .prepare('SELECT type, COUNT(*) AS count FROM cctv_devices GROUP BY type')
      .all() as Array<{ type: string; count: number }>;
    let cameras = 0;
    let recorders = 0;
    for (const row of typeRows) {
      const count = Number(row.count) || 0;
      if (row.type === 'camera') cameras += count;
      else recorders += count;
    }

    const { status, detail } = observationResult(aggregate, 'No cameras or recorders are registered, so no connectivity data is available.');
    return {
      ...base,
      total: aggregate.total,
      reachable: aggregate.reachable,
      unreachable: aggregate.unreachable,
      unknown: aggregate.unknown,
      monitoringDisabled: aggregate.monitoringDisabled,
      cameras,
      recorders,
      lastCheckedAt: aggregate.lastCheckedAt,
      status,
      summary: `${aggregate.total} registered · ${cameras} camera(s) · ${recorders} recorder(s)`,
      detail: `${detail} ${CCTV_DETAIL}`,
    };
  } catch {
    return base;
  }
}

async function serverSection(): Promise<ServerSection> {
  const health = await readServerHealth();
  return {
    id: 'server',
    label: 'Central server',
    href: '/admin/server',
    status: health.overall.status,
    summary: health.overall.detail,
    detail: `CPU ${health.cpu.systemPercent ?? '—'}% · Memory ${health.memory.usedPercent ?? '—'}% · Disk ${
      health.disk.usedPercent ?? '—'
    }% · DB ${health.database.latencyMs ?? '—'} ms · Backend ${health.backend.status}`,
    cpuPercent: health.cpu.systemPercent,
    memoryPercent: health.memory.usedPercent,
    diskPercent: health.disk.usedPercent,
    databaseLatencyMs: health.database.latencyMs,
    uptimeSeconds: health.backend.uptimeSeconds,
  };
}

function auditSection(): AuditSection {
  try {
    const { events } = listInfrastructureEvents({ limit: RECENT_EVENT_LIMIT });
    return {
      id: 'audit',
      label: 'Infrastructure audit',
      href: '/admin',
      status: events.length > 0 ? 'healthy' : 'unavailable',
      summary:
        events.length > 0
          ? `${events.length} recent infrastructure audit event${events.length === 1 ? '' : 's'}.`
          : 'No infrastructure audit events recorded yet.',
      detail:
        'Read-only view of the existing append-only audit records. Credentials, tokens and secrets are never displayed.',
      recent: events,
    };
  } catch {
    return {
      id: 'audit',
      label: 'Infrastructure audit',
      href: '/admin',
      status: 'unavailable',
      summary: 'Infrastructure audit records could not be read.',
      detail: 'The audit trail is append-only and was not modified.',
      recent: [],
    };
  }
}

export async function getInfrastructureOverview(): Promise<InfrastructureOverview> {
  const network = networkSection();
  const labDevices = labDevicesSection();
  const equipment = equipmentSection();
  const cctv = cctvSection();
  const server = await serverSection();
  const audit = auditSection();

  const sections = [network, labDevices, equipment, cctv, server, audit];
  const statuses = sections.map((section) => section.status);
  const counts = countStatuses(statuses);
  const overallStatus = worstStatus(statuses);
  const attention = statuses.length - counts.healthy;

  // Individual failures stay visible: every non-healthy section is listed.
  const issues: OverviewIssue[] = sections
    .filter((section) => section.status !== 'healthy')
    .map((section) => ({
      category: section.id,
      label: section.label,
      status: section.status,
      message: section.detail,
    }));

  return {
    generatedAt: new Date().toISOString(),
    overall: {
      status: overallStatus,
      counts,
      detail:
        attention === 0
          ? 'All monitored infrastructure categories are healthy.'
          : `${attention} of ${statuses.length} infrastructure categories need attention.`,
    },
    network,
    labDevices,
    equipment,
    cctv,
    server,
    audit,
    checks: sections.map((section) => ({ id: section.id, label: section.label, status: section.status })),
    issues,
    note: 'Read-only overview of existing infrastructure monitoring. No remote management, remediation, configuration change or process control is performed from this dashboard.',
  };
}
