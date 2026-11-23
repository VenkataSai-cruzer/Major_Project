import { Router, Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import { getInfrastructureOverview } from '../services/overview';

/**
 * Phase 2H — unified infrastructure overview. Aggregates the existing Phase
 * 2B–2G services; it does not poll hardware or duplicate monitoring state.
 */
const router = Router();

router.get('/', async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    res.json({ overview: await getInfrastructureOverview() });
  } catch (error) {
    console.error('Infrastructure overview failed:', error instanceof Error ? error.message : 'unknown');
    res.status(503).json({ error: 'Infrastructure overview is temporarily unavailable.', code: 'OVERVIEW_UNAVAILABLE' });
  }
});

export default router;
