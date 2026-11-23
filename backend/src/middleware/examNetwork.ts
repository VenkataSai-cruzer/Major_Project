import type { NextFunction, Response } from 'express';
import { config } from '../config/env';
import { resolveEffectiveNetworkPolicy } from '../services/networkPolicy';
import { extractClientIp, isInLabNetwork } from '../utils/network';
import { logAudit, requestMeta } from '../services/audit';
import type { AuthRequest } from './auth';

export const EXAM_NETWORK_ERROR_CODE = 'EXAM_UNAUTHORIZED_NETWORK';

/**
 * Whether an examination request from this client IP is permitted.
 *
 * Uses the single effective policy shared with the infrastructure console:
 * the environment boundary (LAB_SUBNET_CIDRS) capped by an optional active
 * administrator profile. Development/test may run without a configured
 * laboratory network; production refuses to start without one.
 */
export function isExamNetworkAllowed(clientIp: string): boolean {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const cidrs = resolveEffectiveNetworkPolicy().cidrs;

  if (!cidrs || cidrs.length === 0) {
    return nodeEnv !== 'production';
  }

  return isInLabNetwork(clientIp, cidrs, config.trustedProxies || [], nodeEnv);
}

/**
 * REST gate for student examination access. Staff (teachers and administrators)
 * pass through untouched so supervision and administration are never restricted
 * by the student laboratory policy.
 */
export function requireStudentExamNetwork(req: AuthRequest, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'student') {
    next();
    return;
  }

  const clientIp = extractClientIp(req, config.trustedProxies || []);
  if (isExamNetworkAllowed(clientIp)) {
    next();
    return;
  }

  logAudit({
    eventType: 'EXAM_NETWORK_DENIED',
    actorId: req.user.id,
    actorRole: 'student',
    targetUserId: null,
    ...requestMeta(req),
    metadata: { channel: 'rest', method: req.method, path: req.path },
  });

  res.status(403).json({
    error: 'Examination access is only permitted from authorized laboratory computers.',
    code: EXAM_NETWORK_ERROR_CODE,
    detail: 'Your device is not connected to an authorized laboratory network.',
  });
}
