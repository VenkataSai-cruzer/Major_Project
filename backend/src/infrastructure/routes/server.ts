import { Router, Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import { readServerHealth } from '../services/serverHealth';

/**
 * Phase 2G — read-only central server health. Mounted inside the admin-only
 * infrastructure router, so teachers and students receive 403 from the backend.
 */
const router = Router();

router.get('/', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({ health: await readServerHealth() });
  } catch (error) {
    console.error('Server health read failed:', error instanceof Error ? error.message : 'unknown');
    res.status(503).json({ error: 'Server health is temporarily unavailable.', code: 'HEALTH_UNAVAILABLE' });
  }
});

export default router;
