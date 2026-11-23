import { Router, Response } from 'express';
import type { AuthRequest } from '../../middleware/auth';
import { logAudit, requestMeta } from '../../services/audit';
import { resolveEffectiveNetworkPolicy, getEnvironmentBoundary } from '../../services/networkPolicy';
import { getNetworkDiagnostics } from '../services/diagnostics';
import {
  ProfileError,
  activateNetworkProfile,
  createNetworkProfile,
  getNetworkProfile,
  listNetworkProfiles,
  rollbackNetworkProfile,
  updateNetworkProfile,
} from '../services/networkProfiles';

const router = Router();

function fail(res: Response, error: unknown, fallbackStatus = 500): void {
  if (error instanceof ProfileError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  console.error('Infrastructure network error:', error instanceof Error ? error.message : 'unknown');
  res.status(fallbackStatus).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
}

router.get('/profiles', (_req: AuthRequest, res: Response): void => {
  res.json({ profiles: listNetworkProfiles() });
});

router.get('/profiles/:id', (req: AuthRequest, res: Response): void => {
  try {
    res.json({ profile: getNetworkProfile(req.params.id) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/profiles', (req: AuthRequest, res: Response): void => {
  try {
    const profile = createNetworkProfile(req.body || {}, req.user!.id);
    logAudit({
      eventType: 'INFRA_NETWORK_PROFILE_CREATED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { profileId: profile.id, name: profile.name, cidrs: profile.cidrs, isActive: false },
    });
    res.status(201).json({ profile });
  } catch (error) {
    if (error instanceof ProfileError && error.code === 'VALIDATION_ERROR') {
      logAudit({
        eventType: 'INFRA_NETWORK_PROFILE_VALIDATION_FAILED',
        actorId: req.user!.id,
        actorRole: 'admin',
        targetUserId: null,
        ...requestMeta(req),
        metadata: { action: 'create', reason: error.message },
      });
    }
    fail(res, error, 400);
  }
});

router.patch('/profiles/:id', (req: AuthRequest, res: Response): void => {
  try {
    const profile = updateNetworkProfile(req.params.id, req.body || {}, req.user!.id);
    logAudit({
      eventType: 'INFRA_NETWORK_PROFILE_UPDATED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { profileId: profile.id, name: profile.name, cidrs: profile.cidrs },
    });
    res.json({ profile });
  } catch (error) {
    if (error instanceof ProfileError && error.code === 'VALIDATION_ERROR') {
      logAudit({
        eventType: 'INFRA_NETWORK_PROFILE_VALIDATION_FAILED',
        actorId: req.user!.id,
        actorRole: 'admin',
        targetUserId: null,
        ...requestMeta(req),
        metadata: { action: 'update', profileId: req.params.id, reason: error.message },
      });
    }
    fail(res, error, 400);
  }
});

router.post('/profiles/:id/activate', (req: AuthRequest, res: Response): void => {
  try {
    const result = activateNetworkProfile(req.params.id);
    logAudit({
      eventType: 'INFRA_NETWORK_PROFILE_ACTIVATED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        profileId: result.profile.id,
        name: result.profile.name,
        cidrs: result.profile.cidrs,
        previousProfileId: result.previousProfileId,
      },
    });
    res.json(result);
  } catch (error) {
    if (error instanceof ProfileError) {
      logAudit({
        eventType: 'INFRA_NETWORK_PROFILE_VALIDATION_FAILED',
        actorId: req.user!.id,
        actorRole: 'admin',
        targetUserId: null,
        ...requestMeta(req),
        metadata: { action: 'activate', profileId: req.params.id, reason: error.message },
      });
    }
    fail(res, error, 400);
  }
});

router.post('/rollback', (req: AuthRequest, res: Response): void => {
  try {
    const result = rollbackNetworkProfile();
    logAudit({
      eventType: 'INFRA_NETWORK_PROFILE_ROLLED_BACK',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: {
        profileId: result.profile.id,
        name: result.profile.name,
        cidrs: result.profile.cidrs,
        replacedProfileId: result.previousProfileId,
      },
    });
    res.json(result);
  } catch (error) {
    fail(res, error, 409);
  }
});

router.get('/policy', (_req: AuthRequest, res: Response): void => {
  const policy = resolveEffectiveNetworkPolicy();
  res.json({
    boundary: getEnvironmentBoundary(),
    effective: policy,
  });
});

router.get('/diagnostics', (_req: AuthRequest, res: Response): void => {
  res.json(getNetworkDiagnostics());
});

export default router;
