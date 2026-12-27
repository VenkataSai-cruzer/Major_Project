import type { NextFunction, Response } from 'express';
import type { AuthRequest } from './auth';
import { logAudit, requestMeta } from '../services/audit';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  isDeviceEnforcementActive,
  touchDevice,
} from '../services/deviceIdentity';

/**
 * Additional REST gate for student examination access: the request must come
 * from an approved, credential-verified laboratory computer. This runs after the
 * Phase 2C LAN gate, never instead of it. Staff and administrators are exempt.
 *
 * Verification becomes active as soon as the inventory contains a computer, and
 * remains active while revoked records are retained.
 */
export async function requireStudentExamDevice(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (req.user?.role !== 'student') {
    next();
    return;
  }
  if (!isDeviceEnforcementActive()) {
    next();
    return;
  }

  try {
    const result = await authenticateDeviceCredentials(
      req.headers[DEVICE_ID_HEADER],
      req.headers[DEVICE_CREDENTIAL_HEADER]
    );

    if (!result.ok) {
      logAudit({
        eventType: 'DEVICE_AUTH_FAILED',
        actorId: req.user.id,
        actorRole: 'student',
        targetUserId: null,
        ...requestMeta(req),
        metadata: {
          channel: 'exam',
          method: req.method,
          path: req.path,
          reason: result.code,
        },
      });

      res.status(403).json({
        error:
          result.code === 'DEVICE_NOT_APPROVED'
            ? 'This computer is not approved for examinations.'
            : 'Examination access requires a verified laboratory computer.',
        code: result.code === 'DEVICE_NOT_APPROVED' ? 'EXAM_DEVICE_NOT_APPROVED' : 'EXAM_DEVICE_UNAUTHORIZED',
      });
      return;
    }

    if (result.device.deviceRole === 'console') {
      logAudit({
        eventType: 'DEVICE_AUTH_FAILED',
        actorId: req.user.id,
        actorRole: 'student',
        targetUserId: null,
        ...requestMeta(req),
        metadata: { channel: 'exam', method: req.method, path: req.path, reason: 'console_device' },
      });
      res.status(403).json({
        error: 'This is the server/console computer. Students cannot write the exam here. Go to your assigned lab PC.',
        code: 'EXAM_CONSOLE_DEVICE_BLOCKED',
      });
      return;
    }
    req.device = { id: result.device.id, deviceId: result.device.deviceId, name: result.device.name, labRoom: result.device.labRoom };
    touchDevice(result.device.id, req.ip ? String(req.ip) : null);
    next();
  } catch {
    res.status(403).json({
      error: 'Examination access requires a verified laboratory computer.',
      code: 'EXAM_DEVICE_UNAUTHORIZED',
    });
  }
}
