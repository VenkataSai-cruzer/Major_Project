import type { NextFunction, Response } from 'express';
import type { AuthRequest } from './auth';
import { config } from '../config/env';
import { extractClientIp } from '../utils/network';
import { logAudit, requestMeta } from '../services/audit';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  isDeviceEnforcementActive,
} from '../services/deviceIdentity';

/**
 * Admin APIs only from the server/console computer (or localhost on the
 * server itself). Knowing the /admin URL is not security; password + console
 * device + login lockout is. Before any PC is enrolled (setup), localhost
 * still works so the admin can bootstrap.
 */
export async function requireConsoleDevice(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  const ip = extractClientIp(req, config.trustedProxies || []);
  if (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1') {
    next();
    return;
  }
  if (!isDeviceEnforcementActive()) {
    next();
    return;
  }
  const result = await authenticateDeviceCredentials(
    req.headers[DEVICE_ID_HEADER],
    req.headers[DEVICE_CREDENTIAL_HEADER]
  );
  if (result.ok && result.device.deviceRole === 'console') {
    next();
    return;
  }
  logAudit({
    eventType: 'DEVICE_AUTH_FAILED',
    actorId: req.user?.id ?? null,
    actorRole: req.user?.role ?? null,
    targetUserId: null,
    ...requestMeta(req),
    metadata: { channel: 'admin-api', method: req.method, path: req.path, reason: 'console_only' },
  });
  res.status(403).json({
    error: 'Admin access is allowed only on the server/console computer.',
    code: 'ADMIN_CONSOLE_ONLY',
  });
}
