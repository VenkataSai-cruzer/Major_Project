import { Router, Response } from 'express';
import type { Request } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import { logAudit, requestMeta } from '../../services/audit';
import {
  DEVICE_CREDENTIAL_HEADER,
  DEVICE_ID_HEADER,
  authenticateDeviceCredentials,
  touchDevice,
} from '../../services/deviceIdentity';
import {
  DeviceError,
  approveDevice,
  createDevice,
  getDevice,
  listDevices,
  revokeDevice,
  rotateDeviceCredential,
} from '../services/devices';

const router = Router();

function fail(res: Response, error: unknown): void {
  if (error instanceof DeviceError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error('Infrastructure device error:', error instanceof Error ? error.message : 'unknown');
  res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
}

router.get('/', (_req: AuthRequest, res: Response): void => {
  res.json({ devices: listDevices() });
});

router.get('/:id', (req: AuthRequest, res: Response): void => {
  try {
    res.json({ device: getDevice(req.params.id) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const device = await createDevice(req.body || {}, req.user!.id);
    logAudit({
      eventType: 'DEVICE_REGISTERED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        deviceRowId: device.id,
        deviceId: device.deviceId,
        name: device.name,
        labRoom: device.labRoom,
        assignedIp: device.assignedIp,
        status: device.status,
      },
    });
    res.status(201).json({ device });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/:id/approve', (req: AuthRequest, res: Response): void => {
  try {
    const device = approveDevice(req.params.id, req.user!.id);
    logAudit({
      eventType: 'DEVICE_APPROVED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { deviceRowId: device.id, deviceId: device.deviceId, status: device.status },
    });
    res.json({ device });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/:id/revoke', (req: AuthRequest, res: Response): void => {
  try {
    const device = revokeDevice(req.params.id, req.user!.id);
    logAudit({
      eventType: 'DEVICE_REVOKED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { deviceRowId: device.id, deviceId: device.deviceId, status: device.status },
    });
    res.json({ device });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/:id/rotate-credential', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const device = await rotateDeviceCredential(req.params.id, req.body || {});
    logAudit({
      eventType: 'DEVICE_CREDENTIAL_ROTATED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        deviceRowId: device.id,
        deviceId: device.deviceId,
        credentialVersion: device.credentialVersion,
        status: device.status,
      },
    });
    res.json({ device });
  } catch (error) {
    fail(res, error);
  }
});

/**
 * Lab Agent heartbeat. Mounted before the admin guard: devices authenticate with
 * their own credential, not an administrator session. Only approved computers
 * are acknowledged; lastSeenAt records proof-of-credential activity, not a
 * physical or network verification.
 */
export async function heartbeatHandler(req: Request, res: Response): Promise<void> {
  try {
    const result = await authenticateDeviceCredentials(
      req.headers[DEVICE_ID_HEADER],
      req.headers[DEVICE_CREDENTIAL_HEADER]
    );

    if (!result.ok) {
      logAudit({
        eventType: 'DEVICE_AUTH_FAILED',
        actorId: null,
        actorRole: 'system',
        targetUserId: null,
        ip: req.ip ? String(req.ip).slice(0, 64) : null,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 300) : null,
        metadata: { channel: 'heartbeat', reason: result.code },
      });
      res.status(result.status).json({
        error:
          result.code === 'DEVICE_NOT_APPROVED'
            ? 'This computer is not approved for examinations.'
            : 'Device authentication failed.',
        code: result.code,
      });
      return;
    }

    touchDevice(result.device.id);
    res.json({ device: getDevice(result.device.id) });
  } catch (error) {
    console.error('Device heartbeat error:', error instanceof Error ? error.message : 'unknown');
    res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
  }
}

export default router;
