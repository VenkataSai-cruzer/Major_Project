import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config();

type EnvMap = Record<string, string | undefined>;

export interface AppConfig {
  nodeEnv: string;
  isProduction: boolean;
  port: number;
  jwtSecret: string;
  jwtIssuer: string;
  jwtAudience: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  cookieSecure: boolean;
  allowedOrigins: string[];
  bcryptRounds: number;
  databaseFile?: string;
  devEphemeralSecret: boolean;
  labSubnetCIDRs: string[];
  trustedProxies: string[];
  networkCheckTtlSeconds: number;
  equipmentMonitorAdapter: 'tcp' | 'mock';
  equipmentPollIntervalSeconds: number;
  equipmentProbeTimeoutMs: number;
  cctvMonitorAdapter: 'tcp' | 'mock';
  cctvPollIntervalSeconds: number;
  cctvProbeTimeoutMs: number;
  serverHealthCacheSeconds: number;
}

const MIN_SECRET_LENGTH = 32;

function intFrom(value: string | undefined, fallback: number, min: number, max: number): number {
  // An absent or blank variable means "use the default". Treating '' as 0 would
  // silently clamp to `min` (empty PORT became port 1, so the API never listened).
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/** Validate a CIDR notation string (IPv4 or IPv6). */
function isValidCIDR(cidr: string): boolean {
  const ipParts = cidr.split('/');
  if (ipParts.length !== 2) return false;
  const ip = ipParts[0].trim();
  const prefixLen = Number(ipParts[1].trim());
  if (!Number.isFinite(prefixLen) || prefixLen < 0 || prefixLen > 128) return false;

  // IPv4 check
  if (ip.includes('.')) {
    const octets = ip.split('.');
    if (octets.length !== 4) return false;
    for (const octet of octets) {
      const num = Number(octet);
      if (!Number.isInteger(num) || num < 0 || num > 255) return false;
    }
  }
  // IPv6 check (basic format validation)
  else if (ip.includes(':')) {
    // Must have at least one colon and valid hex groups
    const groups = ip.split(':');
    if (groups.length < 2 || groups.length > 8) return false;
    for (const group of groups) {
      if (group === '') continue; // allow :: shorthand
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return false;
    }
  } else {
    return false;
  }

  return true;
}

/** Pure configuration loader. Throws when production safety requirements are not met.
 * Exported separately from `config` so that tests can assert unsafe startup is refused.
 */
export function loadConfig(env: EnvMap = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';

  const rawSecret = env.JWT_SECRET;
  let jwtSecret: string;
  let devEphemeralSecret = false;

  if (rawSecret && rawSecret.length >= MIN_SECRET_LENGTH) {
    jwtSecret = rawSecret;
  } else if (isProduction) {
    throw new Error(
      `Refusing to start: JWT_SECRET must be set to at least ${MIN_SECRET_LENGTH} characters in production.`
    );
  } else {
    // Development/test only: a random per-process secret. This is NOT a hard-coded
    // fallback and it does not survive a restart, so it cannot leak across deployments.
    jwtSecret = crypto.randomBytes(48).toString('hex');
    devEphemeralSecret = true;
  }

  const allowedOrigins = (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (isProduction && allowedOrigins.length === 0) {
    throw new Error(
      'Refusing to start: ALLOWED_ORIGINS must list the browser origin(s) of the deployed frontend in production.'
    );
  }

  const labSubnetCIDRs = (env.LAB_SUBNET_CIDRS || '')
    .split(',')
    .map((cidr) => cidr.trim())
    .filter(Boolean);
  if (isProduction && labSubnetCIDRs.length === 0) {
    throw new Error(
      'Refusing to start: LAB_SUBNET_CIDRS must list at least one laboratory subnet CIDR in production.'
    );
  }
  // Validate CIDR format for all entries
  for (const cidr of labSubnetCIDRs) {
    if (!isValidCIDR(cidr)) {
      throw new Error(
        `Refusing to start: Invalid CIDR format in LAB_SUBNET_CIDRS: ${cidr}. Expected format: a.b.c.d/n or x:x:x:x/n`
      );
    }
  }

  const trustedProxies = (env.TRUSTED_PROXIES || '')
    .split(',')
    .map((proxy) => proxy.trim())
    .filter(Boolean);

  const networkCheckTtlSeconds = intFrom(env.NETWORK_CHECK_TTL_SECONDS, 30, 1, 600);

  // Router/switch monitoring is read-only reachability checking. The mock
  // adapter exists for tests and is refused in production so simulated results
  // can never be mistaken for real hardware observations.
  const equipmentMonitorAdapter: 'tcp' | 'mock' =
    env.EQUIPMENT_MONITOR_ADAPTER === 'mock' ? 'mock' : 'tcp';
  if (isProduction && equipmentMonitorAdapter === 'mock') {
    throw new Error('Refusing to start: EQUIPMENT_MONITOR_ADAPTER=mock is not permitted in production.');
  }
  const equipmentPollIntervalSeconds = intFrom(env.EQUIPMENT_POLL_INTERVAL_SECONDS, 60, 15, 3600);
  const equipmentProbeTimeoutMs = intFrom(env.EQUIPMENT_PROBE_TIMEOUT_MS, 2000, 250, 10000);

  // CCTV/NVR connectivity probing is read-only TCP management reachability. No
  // streaming, snapshots, recording or ONVIF sessions. Mock is test-only.
  const cctvMonitorAdapter: 'tcp' | 'mock' = env.CCTV_MONITOR_ADAPTER === 'mock' ? 'mock' : 'tcp';
  if (isProduction && cctvMonitorAdapter === 'mock') {
    throw new Error('Refusing to start: CCTV_MONITOR_ADAPTER=mock is not permitted in production.');
  }
  const cctvPollIntervalSeconds = intFrom(env.CCTV_POLL_INTERVAL_SECONDS, 60, 15, 3600);
  const cctvProbeTimeoutMs = intFrom(env.CCTV_PROBE_TIMEOUT_MS, 2000, 250, 10000);

  // Server health is collected on demand and cached briefly so repeated Admin
  // polling does not repeatedly sample the host or query the database.
  const serverHealthCacheSeconds = intFrom(env.SERVER_HEALTH_CACHE_SECONDS, 5, 1, 60);

  const bcryptRounds = intFrom(env.BCRYPT_ROUNDS, 12, 4, 15);
  if (isProduction && bcryptRounds < 10) {
    throw new Error('Refusing to start: BCRYPT_ROUNDS must be at least 10 in production.');
  }

  const cookieSecure = isProduction ? true : env.COOKIE_SECURE === 'true';

  // PORT=0 asks the OS for a random port, which would leave the frontend proxy
  // and lab clients pointing at a dead address. Treat it as "unset".
  const rawPort = (env.PORT ?? '').trim();
  const configuredPort = rawPort === '' || Number(rawPort) === 0 ? undefined : rawPort;

  return {
    nodeEnv,
    isProduction,
    port: intFrom(configuredPort, 4000, 1, 65535),
    jwtSecret,
    jwtIssuer: env.JWT_ISSUER || 'proctify',
    jwtAudience: env.JWT_AUDIENCE || 'proctify-web',
    accessTokenTtlSeconds: intFrom(env.ACCESS_TOKEN_TTL_SECONDS, 15 * 60, 60, 60 * 60),
    refreshTokenTtlSeconds: intFrom(env.REFRESH_TOKEN_TTL_SECONDS, 7 * 24 * 60 * 60, 60 * 60, 30 * 24 * 60 * 60),
    cookieSecure,
    allowedOrigins,
    bcryptRounds,
    databaseFile: env.DATABASE_FILE,
    devEphemeralSecret,
    labSubnetCIDRs,
    trustedProxies,
    networkCheckTtlSeconds,
    equipmentMonitorAdapter,
    equipmentPollIntervalSeconds,
    equipmentProbeTimeoutMs,
    cctvMonitorAdapter,
    cctvPollIntervalSeconds,
    cctvProbeTimeoutMs,
    serverHealthCacheSeconds,
  };
}

export const config = loadConfig();

if (config.devEphemeralSecret) {
  console.warn(
    '⚠️  JWT_SECRET is not set. Using an ephemeral development secret; all sessions end when the server restarts.'
  );
}
if (!config.isProduction && !config.cookieSecure) {
  console.warn(
    '⚠️  Auth cookies are not marked Secure (development HTTP exception). Set COOKIE_SECURE=true behind HTTPS.'
  );
}