/**
 * Shared network-policy resolver.
 *
 * The environment (LAB_SUBNET_CIDRS) is the maximum permitted boundary.
 * An administrator-managed profile may only select or narrow subnets inside
 * that boundary. An invalid or widened profile is never applied: the resolver
 * fails closed to the environment boundary.
 *
 * Kept in services/ (not infrastructure/) so the examination plane can use the
 * effective policy without importing the infrastructure module.
 */
import db from '../db/database';
import { config } from '../config/env';
import { cidrContainsCidr, parseCidr } from '../utils/cidr';

export interface EffectiveNetworkPolicy {
  cidrs: string[];
  source: 'profile' | 'environment';
  profileId: string | null;
  profileName: string | null;
  /** True when an active profile exists but was rejected as invalid. */
  profileInvalid: boolean;
}

interface ActiveProfileRow {
  id: string;
  name: string;
  cidrs: string;
}

export function getEnvironmentBoundary(): string[] {
  return config.labSubnetCIDRs;
}

/** Validate that every CIDR is well formed and inside the environment boundary. */
export function validateCidrsAgainstBoundary(
  cidrs: string[]
): { ok: true } | { ok: false; error: string } {
  const boundary = getEnvironmentBoundary();

  if (boundary.length === 0) {
    return {
      ok: false,
      error:
        'LAB_SUBNET_CIDRS is not configured. Define the environment boundary before creating network profiles.',
    };
  }

  for (const cidr of cidrs) {
    if (!parseCidr(cidr)) {
      return { ok: false, error: `Invalid CIDR: ${cidr}. Expected a.b.c.d/n or x:x:x:x::/n.` };
    }

    const inside = boundary.some((outer) => cidrContainsCidr(outer, cidr));
    if (!inside) {
      return {
        ok: false,
        error: `CIDR ${cidr} is outside the environment boundary (LAB_SUBNET_CIDRS). Profiles may narrow the boundary but never expand it.`,
      };
    }
  }

  return { ok: true };
}

/** Resolve the policy used by examination network checks. */
export function resolveEffectiveNetworkPolicy(): EffectiveNetworkPolicy {
  const boundary = getEnvironmentBoundary();

  let row: ActiveProfileRow | undefined;
  try {
    row = db
      .prepare('SELECT id, name, cidrs FROM network_profiles WHERE isActive = 1 LIMIT 1')
      .get() as ActiveProfileRow | undefined;
  } catch {
    // Table may not exist yet on a partially migrated database; fail closed.
    row = undefined;
  }

  if (!row) {
    return {
      cidrs: boundary,
      source: 'environment',
      profileId: null,
      profileName: null,
      profileInvalid: false,
    };
  }

  let cidrs: string[] = [];
  try {
    const parsed = JSON.parse(row.cidrs);
    if (Array.isArray(parsed)) cidrs = parsed.filter((value): value is string => typeof value === 'string');
  } catch {
    cidrs = [];
  }

  const valid = cidrs.length > 0 && validateCidrsAgainstBoundary(cidrs).ok;

  if (!valid) {
    return {
      cidrs: boundary,
      source: 'environment',
      profileId: row.id,
      profileName: row.name,
      profileInvalid: true,
    };
  }

  return {
    cidrs,
    source: 'profile',
    profileId: row.id,
    profileName: row.name,
    profileInvalid: false,
  };
}
