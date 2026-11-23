import { Router, Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import { logAudit, requestMeta } from '../../services/audit';
import {
  CctvError,
  createCctvDevice,
  getCctvDevice,
  listCctvDevices,
  pollAllCctvDevices,
  pollCctvDevice,
  updateCctvDevice,
} from '../services/cctv';

const router = Router();

function fail(res: Response, error: unknown): void {
  if (error instanceof CctvError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error('Infrastructure CCTV error:', error instanceof Error ? error.message : 'unknown');
  res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
}

router.get('/', (_req: AuthRequest, res: Response): void => {
  res.json({ devices: listCctvDevices() });
});

router.get('/:id', (req: AuthRequest, res: Response): void => {
  try {
    res.json({ device: getCctvDevice(req.params.id) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/', (req: AuthRequest, res: Response): void => {
  try {
    const device = createCctvDevice(req.body || {}, req.user!.id);
    logAudit({
      eventType: 'CCTV_REGISTERED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        deviceId: device.id,
        name: device.name,
        type: device.type,
        managementHost: device.managementHost,
        managementPort: device.managementPort,
        vendor: device.vendor,
        model: device.model,
        labRoom: device.labRoom,
        cameraLocation: device.cameraLocation,
        protocol: device.protocol,
        capabilities: device.capabilities,
        monitoringEnabled: device.monitoringEnabled,
      },
    });
    res.status(201).json({ device });
  } catch (error) {
    fail(res, error);
  }
});

router.patch('/:id', (req: AuthRequest, res: Response): void => {
  try {
    const device = updateCctvDevice(req.params.id, req.body || {}, req.user!.id);
    logAudit({
      eventType: 'CCTV_UPDATED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        deviceId: device.id,
        name: device.name,
        type: device.type,
        managementHost: device.managementHost,
        managementPort: device.managementPort,
        monitoringEnabled: device.monitoringEnabled,
        protocol: device.protocol,
        capabilities: device.capabilities,
      },
    });
    res.json({ device });
  } catch (error) {
    fail(res, error);
  }
});

/** Controlled poll of every enabled device. */
router.post('/poll', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const result = await pollAllCctvDevices();
    logAudit({
      eventType: 'CCTV_POLL_COMPLETED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { scope: 'all', ...result.summary },
    });
    res.json(result);
  } catch (error) {
    fail(res, error);
  }
});

router.post('/:id/poll', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const device = await pollCctvDevice(req.params.id);
    logAudit({
      eventType: 'CCTV_POLL_COMPLETED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        scope: 'one',
        deviceId: device.id,
        status: device.observation.status,
        source: device.observation.source,
        errorCode: device.observation.errorCode,
      },
    });
    res.json({ device });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
