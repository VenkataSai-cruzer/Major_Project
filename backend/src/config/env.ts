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
}

const MIN_SECRET_LENGTH = 32;

function intFrom(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/**
 * Pure configuration loader. Throws when production safety requirements are not met.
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

  const bcryptRounds = intFrom(env.BCRYPT_ROUNDS, 12, 4, 15);
  if (isProduction && bcryptRounds < 10) {
    throw new Error('Refusing to start: BCRYPT_ROUNDS must be at least 10 in production.');
  }

  const cookieSecure = isProduction ? true : env.COOKIE_SECURE === 'true';

  return {
    nodeEnv,
    isProduction,
    port: intFrom(env.PORT, 4000, 1, 65535),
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
