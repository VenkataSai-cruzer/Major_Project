/**
 * IPv4/IPv6 network utilities for laboratory LAN enforcement.
 *
 * Design notes:
 * - Never trusts X-Forwarded-For unless the direct peer is a trusted proxy.
 * - Normalizes IPv4-mapped IPv6 addresses (::ffff:127.0.0.1) before matching.
 * - Development/test may allow loopback; production never does.
 * - Development with no configured CIDRs allows all traffic so the portal can
 *   be developed before the laboratory network exists. Production requires at
 *   least one CIDR (enforced by loadConfig in config/env.ts).
 */
import type { NextFunction, Request, Response } from 'express';
import { ipMatchesCidr, normalizeIp } from './cidr';

/** Check whether a client IP falls within any of the configured lab subnets. */
export function isInLabNetwork(
  clientIp: string,
  labSubnetCIDRs: string[],
  _trustedProxies: string[] = [],
  nodeEnv: string = 'development'
): boolean {
  const ip = normalizeIp(clientIp);
  if (!ip) return false;

  const isLocalhost = ip === '127.0.0.1' || ip === '::1' || ip.toLowerCase() === 'localhost';
  if (isLocalhost && nodeEnv !== 'production') return true;

  return labSubnetCIDRs.some((cidr) => ipMatchesCidr(ip, cidr));
}

/** Match a proxy pattern: exact IP, wildcard octets, or CIDR. */
function proxyMatches(candidate: string, pattern: string): boolean {
  if (!pattern) return false;
  if (pattern === '*') return true;
  if (pattern.includes('/')) return ipMatchesCidr(candidate, pattern);

  const ip = normalizeIp(candidate);
  if (ip === pattern) return true;

  const patternParts = pattern.split('.');
  const ipParts = ip.split('.');
  if (patternParts.length !== 4 || ipParts.length !== 4) return false;

  return patternParts.every((part, index) => part === '*' || part === ipParts[index]);
}

/** Extract the real client IP from an Express request, handling trusted proxies. */
export function extractClientIp(req: Request, trustedProxies: string[]): string {
  const direct = normalizeIp((req.ip || req.socket?.remoteAddress || '').toString());

  if (!direct || !trustedProxies.some((proxy) => proxyMatches(direct, proxy))) {
    return direct;
  }

  const header = req.headers['x-forwarded-for'];
  if (!header) return direct;

  const chain = header
    .toString()
    .split(',')
    .map((entry) => normalizeIp(entry))
    .filter(Boolean);

  for (const candidate of chain) {
    if (!trustedProxies.some((proxy) => proxyMatches(candidate, proxy))) {
      return candidate;
    }
  }

  return direct;
}

/** Middleware form of the laboratory check, kept for route-level reuse. */
export function createLanCheckMiddleware(
  labSubnetCIDRs: string[],
  trustedProxies: string[],
  options: { allowedInDev?: boolean } = {}
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const nodeEnv = process.env.NODE_ENV || 'development';
    const isProduction = nodeEnv === 'production';

    if (labSubnetCIDRs.length === 0) {
      if (!isProduction && options.allowedInDev !== false) {
        next();
        return;
      }
      res.status(503).json({
        error: 'Laboratory network is not configured.',
        code: 'LAB_NETWORK_NOT_CONFIGURED',
      });
      return;
    }

    const clientIp = extractClientIp(req, trustedProxies);
    if (!isInLabNetwork(clientIp, labSubnetCIDRs, trustedProxies, nodeEnv)) {
      res.status(403).json({
        error: 'Examination access is only permitted from authorized laboratory computers.',
        code: 'EXAM_UNAUTHORIZED_NETWORK',
        detail: 'Your device is not connected to an authorized laboratory network.',
      });
      return;
    }

    next();
  };
}
