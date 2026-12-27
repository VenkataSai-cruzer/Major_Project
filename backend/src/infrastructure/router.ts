import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth';
import { requireConsoleDevice } from '../middleware/consoleDevice';
import networkRoutes from './routes/network';
import deviceRoutes, { heartbeatHandler } from './routes/devices';
import equipmentRoutes from './routes/equipment';
import cctvRoutes from './routes/cctv';
import serverRoutes from './routes/server';
import overviewRoutes from './routes/overview';

/**
 * Infrastructure plane. Admin-only is enforced here, once, for every child
 * route. Teachers and students receive 403 from the backend regardless of what
 * the frontend renders.
 */
const router = Router();

// Device heartbeat authenticates with the device credential, not an admin
// session, so it is registered before the admin guard below.
router.post('/devices/heartbeat', heartbeatHandler);

router.use(authenticate, requireAdmin, requireConsoleDevice);

router.use('/network', networkRoutes);
router.use('/devices', deviceRoutes);
router.use('/equipment', equipmentRoutes);
router.use('/cctv', cctvRoutes);
// Read-only central server health (Phase 2G) and unified overview (Phase 2H).
router.use('/server', serverRoutes);
router.use('/overview', overviewRoutes);

router.get('/', (_req, res) => {
  res.json({ ok: true, scope: 'infrastructure', adminOnly: true });
});

export default router;
