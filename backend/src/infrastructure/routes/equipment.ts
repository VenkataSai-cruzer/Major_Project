import { Router, Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import { logAudit, requestMeta } from '../../services/audit';
import {
  EquipmentError,
  createEquipment,
  getEquipment,
  listEquipment,
  pollAllEquipment,
  pollEquipment,
  updateEquipment,
} from '../services/equipment';

const router = Router();

function fail(res: Response, error: unknown): void {
  if (error instanceof EquipmentError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error('Infrastructure equipment error:', error instanceof Error ? error.message : 'unknown');
  res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
}

router.get('/', (_req: AuthRequest, res: Response): void => {
  res.json({ equipment: listEquipment() });
});

router.get('/:id', (req: AuthRequest, res: Response): void => {
  try {
    res.json({ equipment: getEquipment(req.params.id) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/', (req: AuthRequest, res: Response): void => {
  try {
    const equipment = createEquipment(req.body || {}, req.user!.id);
    logAudit({
      eventType: 'EQUIPMENT_REGISTERED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        equipmentId: equipment.id,
        name: equipment.name,
        type: equipment.type,
        managementHost: equipment.managementHost,
        managementPort: equipment.managementPort,
        vendor: equipment.vendor,
        model: equipment.model,
        labRoom: equipment.labRoom,
        monitoringEnabled: equipment.monitoringEnabled,
      },
    });
    res.status(201).json({ equipment });
  } catch (error) {
    fail(res, error);
  }
});

router.patch('/:id', (req: AuthRequest, res: Response): void => {
  try {
    const equipment = updateEquipment(req.params.id, req.body || {}, req.user!.id);
    logAudit({
      eventType: 'EQUIPMENT_UPDATED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        equipmentId: equipment.id,
        name: equipment.name,
        type: equipment.type,
        managementHost: equipment.managementHost,
        managementPort: equipment.managementPort,
        monitoringEnabled: equipment.monitoringEnabled,
      },
    });
    res.json({ equipment });
  } catch (error) {
    fail(res, error);
  }
});

/** Controlled poll of every enabled device. */
router.post('/poll', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const result = await pollAllEquipment();
    logAudit({
      eventType: 'EQUIPMENT_POLL_COMPLETED',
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
    const equipment = await pollEquipment(req.params.id);
    logAudit({
      eventType: 'EQUIPMENT_POLL_COMPLETED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        scope: 'one',
        equipmentId: equipment.id,
        status: equipment.observation.status,
        source: equipment.observation.source,
        errorCode: equipment.observation.errorCode,
      },
    });
    res.json({ equipment });
  } catch (error) {
    fail(res, error);
  }
});

export default router;
