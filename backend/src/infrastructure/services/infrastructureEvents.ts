/**
 * Read-only view over infrastructure audit records.
 *
 * The audit table stays append-only: this module only reads existing rows and
 * passes metadata through the same sanitiser used on write, so credentials,
 * tokens and secrets can never be surfaced to the Admin dashboard.
 */
import db from '../../db/database';
import { sanitizeMetadata } from '../../services/audit';

export type InfrastructureCategory = 'network' | 'devices' | 'equipment' | 'cctv';

export type InfrastructureOutcome = 'success' | 'warning' | 'failure';

export interface InfrastructureEvent {
  id: string;
  eventType: string;
  category: InfrastructureCategory;
  resource: string | null;
  resourceType: 'device' | 'equipment' | 'cctv' | 'network_profile' | 'unknown';
  outcome: InfrastructureOutcome;
  actorRole: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}

interface AuditRow {
  id: string;
  eventType: string;
  actorRole: string | null;
  createdAt: string;
  metadata: string;
}

const EVENT_TYPES: Array<{ eventType: string; category: InfrastructureCategory; resourceType: InfrastructureEvent['resourceType'] }> = [
  { eventType: 'DEVICE_REGISTERED', category: 'devices', resourceType: 'device' },
  { eventType: 'DEVICE_APPROVED', category: 'devices', resourceType: 'device' },
  { eventType: 'DEVICE_REVOKED', category: 'devices', resourceType: 'device' },
  { eventType: 'DEVICE_CREDENTIAL_ROTATED', category: 'devices', resourceType: 'device' },
  { eventType: 'DEVICE_AUTH_FAILED', category: 'devices', resourceType: 'device' },
  { eventType: 'EQUIPMENT_REGISTERED', category: 'equipment', resourceType: 'equipment' },
  { eventType: 'EQUIPMENT_UPDATED', category: 'equipment', resourceType: 'equipment' },
  { eventType: 'EQUIPMENT_POLL_COMPLETED', category: 'equipment', resourceType: 'equipment' },
  { eventType: 'CCTV_REGISTERED', category: 'cctv', resourceType: 'cctv' },
  { eventType: 'CCTV_UPDATED', category: 'cctv', resourceType: 'cctv' },
  { eventType: 'CCTV_POLL_COMPLETED', category: 'cctv', resourceType: 'cctv' },
  { eventType: 'INFRA_NETWORK_PROFILE_CREATED', category: 'network', resourceType: 'network_profile' },
  { eventType: 'INFRA_NETWORK_PROFILE_UPDATED', category: 'network', resourceType: 'network_profile' },
  { eventType: 'INFRA_NETWORK_PROFILE_ACTIVATED', category: 'network', resourceType: 'network_profile' },
  { eventType: 'INFRA_NETWORK_PROFILE_ROLLED_BACK', category: 'network', resourceType: 'network_profile' },
  { eventType: 'INFRA_NETWORK_PROFILE_VALIDATION_FAILED', category: 'network', resourceType: 'network_profile' },
];

const EVENT_MAP = new Map(EVENT_TYPES.map((entry) => [entry.eventType, entry]));

export const INFRASTRUCTURE_EVENT_TYPES = EVENT_TYPES.map((entry) => entry.eventType);

/**
 * The base audit sanitiser removes password/secret/token/hash keys. Device
 * credentials are not covered by that pattern, so strip credential-looking keys
 * again on read. `credentialVersion` is a non-secret integer and is kept.
 */
const CREDENTIAL_KEY = /credential/i;

function stripCredentialKeys(input: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (CREDENTIAL_KEY.test(key) && key !== 'credentialVersion') continue;
    if (value && typeof value === 'object' && !Array.isArray(value) && depth < 1) {
      output[key] = stripCredentialKeys(value as Record<string, unknown>, depth + 1);
    } else {
      output[key] = value;
    }
  }
  return output;
}

function parseMetadata(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return stripCredentialKeys(sanitizeMetadata(parsed));
  } catch {
    return {};
  }
}

function deriveResource(metadata: Record<string, unknown>): string | null {
  const candidates = ['deviceId', 'name', 'profileId', 'equipmentId'];
  for (const key of candidates) {
    const value = metadata[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120);
  }
  return null;
}

function deriveOutcome(eventType: string, metadata: Record<string, unknown>): InfrastructureOutcome {
  if (eventType.includes('FAILED')) return 'failure';
  if (eventType.endsWith('POLL_COMPLETED')) {
    const unreachable = metadata.unreachable;
    return typeof unreachable === 'number' && unreachable > 0 ? 'warning' : 'success';
  }
  return 'success';
}

export function listInfrastructureEvents(options: { limit?: number; offset?: number } = {}): {
  events: InfrastructureEvent[];
} {
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 25)));
  const offset = Math.max(0, Math.floor(options.offset ?? 0));

  const placeholders = EVENT_TYPES.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT id, eventType, actorRole, createdAt, metadata
         FROM audit_logs
        WHERE eventType IN (${placeholders})
        ORDER BY createdAt DESC, rowid DESC
        LIMIT ? OFFSET ?`
    )
    .all(...EVENT_TYPES.map((entry) => entry.eventType), limit, offset) as AuditRow[];

  const events: InfrastructureEvent[] = [];
  for (const row of rows) {
    const mapped = EVENT_MAP.get(row.eventType);
    if (!mapped) continue;
    const metadata = parseMetadata(row.metadata);
    events.push({
      id: row.id,
      eventType: row.eventType,
      category: mapped.category,
      resource: deriveResource(metadata),
      resourceType: mapped.resourceType,
      outcome: deriveOutcome(row.eventType, metadata),
      actorRole: row.actorRole ?? null,
      createdAt: row.createdAt,
      metadata,
    });
  }

  return { events };
}
