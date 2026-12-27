import { Router, Request, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { createAttemptLimiter } from '../middleware/rateLimit';
import { isExamNetworkAllowed } from '../middleware/examNetwork';
import { config } from '../config/env';
import { extractClientIp } from '../utils/network';
import { logAudit, requestMeta } from '../services/audit';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  getDeviceEnforcementMode,
  isDeviceEnforcementActive,
} from '../services/deviceIdentity';
import { DeviceError, redeemEnrollmentCode } from '../infrastructure/services/devices';

/**
 * Phase 3 public enrollment + device status.
 * Enrollment is public because a fresh lab PC has no user logged in yet; the
 * one-time code is the secret, it is rate-limited, hashed at rest, expires,
 * and dies on first use. Device status needs a login and never leaks secrets:
 * it tells the student screen (and admin setup) what the server sees.
 */
const router = Router();
const enrollLimiter = createAttemptLimiter({ windowMs: 15 * 60_000, maxFailures: 10, blockMs: 15 * 60_000 });

router.post('/device-enroll', async (req: Request, res: Response): Promise<void> => {
  const ip = extractClientIp(req, config.trustedProxies || []);
  const blocked = enrollLimiter.isBlocked(ip || 'unknown');
  if (blocked.blocked) {
    res.status(429).json({
      error: 'Too many enrollment attempts. Wait and try again, or ask your admin.',
      code: 'ENROLLMENT_RATE_LIMITED',
      retryAfterSeconds: blocked.retryAfterSeconds,
    });
    return;
  }
  try {
    const redeemed = await redeemEnrollmentCode(req.body?.code, ip || null);
    enrollLimiter.reset(ip || 'unknown');
    logAudit({
      eventType: 'DEVICE_REGISTERED',
      actorId: null,
      actorRole: 'system',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { deviceId: redeemed.deviceId, action: 'enrolled' },
    });
    res.json(redeemed);
  } catch (error) {
    enrollLimiter.recordFailure(ip || 'unknown');
    if (error instanceof DeviceError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: 'Enrollment failed. Please try again.', code: 'INTERNAL_ERROR' });
  }
});

/** Suggest a /24 around an IPv4 client so admin setup needs no IP knowledge. */
export function suggestedSubnet(clientIp: string): string | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clientIp || '');
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3]}.0/24`;
}

router.get('/device-status', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const clientIp = extractClientIp(req, config.trustedProxies || []);
  const enforcementActive = isDeviceEnforcementActive();
  let device: { deviceId: string; name: string; labRoom: string; status: string } | null = null;
  let code: string | undefined;

  const hasHeaders = !!req.headers[DEVICE_ID_HEADER];
  if (hasHeaders) {
    const result = await authenticateDeviceCredentials(
      req.headers[DEVICE_ID_HEADER],
      req.headers[DEVICE_CREDENTIAL_HEADER]
    );
    if (result.ok) {
      device = {
        deviceId: result.device.deviceId,
        name: result.device.name,
        labRoom: result.device.labRoom,
        status: result.device.status,
      };
    } else {
      code = result.code === 'DEVICE_NOT_APPROVED' ? 'EXAM_DEVICE_NOT_APPROVED' : 'EXAM_DEVICE_UNAUTHORIZED';
    }
  } else if (enforcementActive) {
    code = 'EXAM_DEVICE_UNAUTHORIZED';
  }

  res.json({
    enforcementActive,
    enforcementMode: getDeviceEnforcementMode(),
    enrolled: !!device,
    device,
    clientIp,
    labNetworkAllowed: isExamNetworkAllowed(clientIp),
    suggestedSubnet: suggestedSubnet(clientIp),
    ...(code ? { code } : {}),
  });
});

export default router;
