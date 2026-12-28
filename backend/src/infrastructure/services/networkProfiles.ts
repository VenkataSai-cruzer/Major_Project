import { randomUUID as uuid } from 'node:crypto';
import db from '../../db/database';
import { cidrKey, parseCidr } from '../../utils/cidr';
import { validateCidrsAgainstBoundary } from '../../services/networkPolicy';

export interface NetworkProfileRow {
  id: string;
  name: string;
  description: string;
  cidrs: string;
  isActive: number;
  previousProfileId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NetworkProfileDto {
  id: string;
  name: string;
  description: string;
  cidrs: string[];
  isActive: boolean;
  previousProfileId: string | null;
  createdAt: string;
  updatedAt: string;
}

export class ProfileError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = 'ProfileError';
  }
}

export interface ProfileInput {
  name?: unknown;
  description?: unknown;
  cidrs?: unknown;
}

function serialize(row: NetworkProfileRow): NetworkProfileDto {
  let cidrs: string[] = [];
  try {
    const parsed = JSON.parse(row.cidrs);
    if (Array.isArray(parsed)) cidrs = parsed.filter((value): value is string => typeof value === 'string');
  } catch {
    cidrs = [];
  }

  return {
    id: row.id,
    name: row.name,
    description: row.description,
    cidrs,
    isActive: !!row.isActive,
    previousProfileId: row.previousProfileId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function readRow(id: string): NetworkProfileRow | undefined {
  return db.prepare('SELECT * FROM network_profiles WHERE id = ?').get(id) as NetworkProfileRow | undefined;
}

function normalizeInput(input: ProfileInput): { name: string; description: string; cidrs: string[] } {
  const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 80) {
    throw new ProfileError('VALIDATION_ERROR', 'Profile name must be between 2 and 80 characters.');
  }

  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 300) : '';

  let raw: string[] = [];
  if (Array.isArray(input.cidrs)) {
    raw = input.cidrs.map((value) => String(value));
  } else if (typeof input.cidrs === 'string') {
    raw = input.cidrs.split(/[\n,]+/);
  }
  raw = raw.map((value) => value.trim()).filter(Boolean);

  if (raw.length === 0) {
    throw new ProfileError('VALIDATION_ERROR', 'At least one laboratory CIDR is required.');
  }
  if (raw.length > 20) {
    throw new ProfileError('VALIDATION_ERROR', 'A network profile may contain at most 20 CIDRs.');
  }

  const seen = new Set<string>();
  const cidrs: string[] = [];
  for (const cidr of raw) {
    if (!parseCidr(cidr)) {
      throw new ProfileError(
        'VALIDATION_ERROR',
        `Invalid CIDR: ${cidr}. Expected a.b.c.d/n or x:x:x:x::/n.`
      );
    }
    const key = cidrKey(cidr);
    if (key && !seen.has(key)) {
      seen.add(key);
      cidrs.push(cidr);
    }
  }

  if (cidrs.length === 0) {
    throw new ProfileError('VALIDATION_ERROR', 'At least one distinct laboratory CIDR is required.');
  }

  const boundaryCheck = validateCidrsAgainstBoundary(cidrs);
  if (!boundaryCheck.ok) {
    throw new ProfileError('OUTSIDE_BOUNDARY', boundaryCheck.error);
  }

  return { name, description, cidrs };
}

function assertNameAvailable(name: string, excludeId?: string): void {
  const existing = db
    .prepare('SELECT id FROM network_profiles WHERE lower(name) = lower(?) AND id <> ? LIMIT 1')
    .get(name, excludeId ?? '') as { id: string } | undefined;
  if (existing) {
    throw new ProfileError('DUPLICATE_NAME', 'A network profile with this name already exists.', 409);
  }
}

export function listNetworkProfiles(): NetworkProfileDto[] {
  const rows = db
    .prepare('SELECT * FROM network_profiles ORDER BY isActive DESC, createdAt DESC')
    .all() as NetworkProfileRow[];
  return rows.map(serialize);
}

export function getNetworkProfile(id: string): NetworkProfileDto {
  const row = readRow(id);
  if (!row) throw new ProfileError('NOT_FOUND', 'Network profile not found.', 404);
  return serialize(row);
}

export function createNetworkProfile(input: ProfileInput, actorId: string): NetworkProfileDto {
  const value = normalizeInput(input);
  assertNameAvailable(value.name);

  const id = uuid();
  db.prepare(
    `INSERT INTO network_profiles (id, name, description, cidrs, isActive, createdBy, updatedAt)
     VALUES (?, ?, ?, ?, 0, ?, datetime('now'))`
  ).run(id, value.name, value.description, JSON.stringify(value.cidrs), actorId);

  const row = readRow(id);
  if (!row) throw new ProfileError('INTERNAL_ERROR', 'Could not create the network profile.', 500);
  return serialize(row);
}

export function updateNetworkProfile(
  id: string,
  input: ProfileInput,
  _actorId: string
): NetworkProfileDto {
  const row = readRow(id);
  if (!row) throw new ProfileError('NOT_FOUND', 'Network profile not found.', 404);

  if (row.isActive) {
    throw new ProfileError(
      'PROFILE_ACTIVE',
      'Deactivate or roll back this profile before editing it.',
      409
    );
  }

  const value = normalizeInput(input);
  assertNameAvailable(value.name, id);

  db.prepare(
    `UPDATE network_profiles
        SET name = ?, description = ?, cidrs = ?, updatedAt = datetime('now')
      WHERE id = ?`
  ).run(value.name, value.description, JSON.stringify(value.cidrs), id);

  return getNetworkProfile(id);
}

/**
 * Activate a profile. The previous active profile id is retained so the change
 * can be rolled back. Validation runs again at activation time, so a profile
 * saved before the environment boundary narrowed can never be applied.
 */
export function activateNetworkProfile(
  id: string
): { profile: NetworkProfileDto; previousProfileId: string | null } {
  const row = readRow(id);
  if (!row) throw new ProfileError('NOT_FOUND', 'Network profile not found.', 404);

  let cidrs: string[] = [];
  try {
    const parsed = JSON.parse(row.cidrs);
    if (Array.isArray(parsed)) cidrs = parsed.filter((value): value is string => typeof value === 'string');
  } catch {
    cidrs = [];
  }

  const boundaryCheck = validateCidrsAgainstBoundary(cidrs);
  if (!boundaryCheck.ok) {
    throw new ProfileError('OUTSIDE_BOUNDARY', boundaryCheck.error);
  }

  const previous = db
    .prepare('SELECT id FROM network_profiles WHERE isActive = 1 AND id <> ? LIMIT 1')
    .get(id) as { id: string } | undefined;

  db.transaction(() => {
    db.prepare("UPDATE network_profiles SET isActive = 0, updatedAt = datetime('now') WHERE isActive = 1").run();
    db.prepare(
      "UPDATE network_profiles SET isActive = 1, previousProfileId = ?, updatedAt = datetime('now') WHERE id = ?"
    ).run(previous?.id ?? null, id);
  })();

  return { profile: getNetworkProfile(id), previousProfileId: previous?.id ?? null };
}

/** Restore the profile that was active before the current one. */
export function rollbackNetworkProfile(): { profile: NetworkProfileDto; previousProfileId: string | null } {
  const active = db
    .prepare('SELECT * FROM network_profiles WHERE isActive = 1 LIMIT 1')
    .get() as NetworkProfileRow | undefined;

  if (!active) {
    throw new ProfileError('NO_ACTIVE_PROFILE', 'There is no active network profile to roll back.', 409);
  }
  if (!active.previousProfileId) {
    throw new ProfileError(
      'NO_PREVIOUS_PROFILE',
      'The active network profile has no previous profile to restore.',
      409
    );
  }

  return activateNetworkProfile(active.previousProfileId);
}
