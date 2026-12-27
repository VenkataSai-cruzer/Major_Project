import { Router, Request, Response, NextFunction } from 'express';
import { createAttemptLimiter } from '../middleware/rateLimit';
import { config } from '../config/env';
import { extractClientIp } from '../utils/network';
import { logAudit, requestMeta } from '../services/audit';
import { DEVICE_ID_HEADER } from '../services/deviceIdentity';
import { DeviceError } from '../infrastructure/services/devices';
import db from '../db/database';
import crypto from 'crypto';
import { generateSebConfig } from '../services/seb';
import {
  AGENT_CREDENTIAL_HEADER,
  ackAgentCommand,
  agentHeartbeat,
  authenticateAgent,
  pollAgentCommands,
  readAgentPackage,
  redeemAgentEnrollment,
  redeemDeviceHandoff,
  type AgentDeviceRow,
} from '../services/agent';

/**
 * SecureAssess Lab Agent endpoints.
 * - POST /agent/enroll        one-time code -> agent credential (rate-limited)
 * - POST /agent/heartbeat     online/ready/version (agent credential)
 * - GET  /agent/commands      poll fixed command set (launch/close/ping/update)
 * - POST /agent/commands/:id/ack   ok or clear error detail (no silent failure)
 * - GET  /agent/version       latest agent version on this lab server
 * - GET  /agent/package       update bundle (agent credential, hash-verified)
 * - POST /device-handoff      browser exchanges one-time launch code for a
 *                             fresh device credential (rate-limited)
 */
const router = Router();
const enrollLimiter = createAttemptLimiter({ windowMs: 15 * 60_000, maxFailures: 10, blockMs: 15 * 60_000 });
const handoffLimiter = createAttemptLimiter({ windowMs: 15 * 60_000, maxFailures: 20, blockMs: 15 * 60_000 });

interface AgentRequest extends Request {
  agentDevice?: AgentDeviceRow;
}

async function requireAgent(req: AgentRequest, res: Response, next: NextFunction): Promise<void> {
  const result = await authenticateAgent(req.headers[DEVICE_ID_HEADER], req.headers[AGENT_CREDENTIAL_HEADER]);
  if (!result.ok) {
    res.status(result.status).json({
      error:
        result.code === 'DEVICE_NOT_APPROVED'
          ? 'This computer was revoked or is not approved. The agent will stop.'
          : 'Agent credential is not valid. Re-enroll this computer.',
      code: result.code,
    });
    return;
  }
  req.agentDevice = result.device;
  next();
}

router.post('/agent/enroll', async (req: Request, res: Response): Promise<void> => {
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
    const redeemed = await redeemAgentEnrollment(req.body?.code, ip || null, req.body?.agentVersion);
    enrollLimiter.reset(ip || 'unknown');
    logAudit({
      eventType: 'DEVICE_REGISTERED',
      actorId: null,
      actorRole: 'system',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { deviceId: redeemed.deviceId, action: 'agent-enrolled' },
    });
    res.json(redeemed);
  } catch (error) {
    enrollLimiter.recordFailure(ip || 'unknown');
    if (error instanceof DeviceError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: 'Agent enrollment failed. Please try again.', code: 'INTERNAL_ERROR' });
  }
});

router.post('/agent/heartbeat', requireAgent, (req: AgentRequest, res: Response): void => {
  const ip = extractClientIp(req, config.trustedProxies || []);
  agentHeartbeat(req.agentDevice!.id, req.body ?? {}, ip || null);
  const pkg = readAgentPackage();
  res.json({
    ok: true,
    serverTime: new Date().toISOString(),
    latestAgentVersion: pkg?.version ?? null,
  });
});

router.get('/agent/commands', requireAgent, (req: AgentRequest, res: Response): void => {
  const ip = extractClientIp(req, config.trustedProxies || []);
  agentHeartbeat(req.agentDevice!.id, {}, ip || null);
  res.json({ commands: pollAgentCommands(req.agentDevice!.id) });
});

router.post('/agent/commands/:id/ack', requireAgent, (req: AgentRequest, res: Response): void => {
  const ok = req.body?.ok === true;
  const updated = ackAgentCommand(req.agentDevice!.id, String(req.params.id), ok, req.body?.detail);
  if (!updated) {
    res.status(404).json({ error: 'Command not found or already answered.', code: 'COMMAND_NOT_FOUND' });
    return;
  }
  logAudit({
    eventType: 'EXAM_CONTROL',
    actorId: null,
    actorRole: 'system',
    targetUserId: null,
    ...requestMeta(req),
    metadata: {
      action: 'agent-command-ack',
      deviceId: req.agentDevice!.deviceId,
      commandId: String(req.params.id),
      ok,
      detail: typeof req.body?.detail === 'string' ? req.body.detail.slice(0, 200) : null,
    },
  });
  res.json({ ok: true });
});

router.get('/agent/version', requireAgent, (_req: AgentRequest, res: Response): void => {
  const pkg = readAgentPackage();
  if (!pkg) {
    res.status(503).json({ error: 'Agent package is not available on this server.', code: 'AGENT_PACKAGE_UNAVAILABLE' });
    return;
  }
  res.json({ version: pkg.version, sha256: pkg.sha256 });
});

router.get('/agent/package', requireAgent, (_req: AgentRequest, res: Response): void => {
  const pkg = readAgentPackage();
  if (!pkg) {
    res.status(503).json({ error: 'Agent package is not available on this server.', code: 'AGENT_PACKAGE_UNAVAILABLE' });
    return;
  }
  res.json(pkg);
});


/**
 * GET /agent/seb-config?examId=&handoffCode= — Lab Agent fetches a fresh
 * per-PC .seb config at launch (config updates reach all PCs automatically,
 * nobody revisits them). The start URL carries the same one-time handoff the
 * launch command issued, so SEB proves the PC exactly like Chrome mode.
 * The handoff must belong to this agent's PC and still be unused/unexpired.
 */
router.get('/agent/seb-config', requireAgent, (req: AgentRequest, res: Response): void => {
  const examId = typeof req.query.examId === 'string' ? req.query.examId : '';
  const handoffCode = typeof req.query.handoffCode === 'string' ? req.query.handoffCode : '';
  const originRaw = typeof req.query.origin === 'string' ? req.query.origin : '';
  let origin: string;
  try {
    const parsed = new URL(originRaw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
    origin = parsed.origin;
  } catch {
    res.status(400).json({ error: 'Agent server origin is not valid.', code: 'VALIDATION_ERROR' });
    return;
  }
  const exam = db.prepare('SELECT id, lockMode FROM exams WHERE id = ?').get(examId) as
    | { id: string; lockMode?: string }
    | undefined;
  if (!exam) {
    res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
    return;
  }
  if (exam.lockMode !== 'seb') {
    res.status(409).json({
      error: 'This exam is not in Safe Exam Browser lock mode.',
      code: 'SEB_NOT_REQUIRED',
    });
    return;
  }
  const codeHash = crypto.createHash('sha256').update(handoffCode).digest('hex');
  const handoff = db
    .prepare('SELECT * FROM device_handoffs WHERE codeHash = ?')
    .get(codeHash) as any;
  if (
    !handoff ||
    handoff.deviceDbId !== req.agentDevice!.id ||
    handoff.examId !== examId ||
    handoff.usedAt ||
    Number(handoff.expiresAt) < Date.now()
  ) {
    res.status(403).json({
      error: 'Launch link is not valid for this PC. Ask your teacher to launch again.',
      code: 'HANDOFF_INVALID',
    });
    return;
  }
  const startUrl = `${origin}/student?examId=${encodeURIComponent(examId)}#agent-handoff=${encodeURIComponent(handoffCode)}`;
  const generated = generateSebConfig({ origin, examId, startUrl });
  logAudit({
    eventType: 'EXAM_CONTROL',
    actorId: null,
    actorRole: 'system',
    targetUserId: null,
    ...requestMeta(req),
    metadata: {
      action: 'seb_config_fetched_by_agent',
      deviceId: req.agentDevice!.deviceId,
      examId,
    },
  });
  res.setHeader('Content-Type', 'application/x-seb');
  res.send(generated.plist);
});

router.post('/device-handoff', async (req: Request, res: Response): Promise<void> => {
  const ip = extractClientIp(req, config.trustedProxies || []);
  const blocked = handoffLimiter.isBlocked(ip || 'unknown');
  if (blocked.blocked) {
    res.status(429).json({
      error: 'Too many attempts. Wait and try again, or ask your teacher to launch again.',
      code: 'HANDOFF_RATE_LIMITED',
      retryAfterSeconds: blocked.retryAfterSeconds,
    });
    return;
  }
  try {
    const redeemed = await redeemDeviceHandoff(req.body?.code, ip || null);
    handoffLimiter.reset(ip || 'unknown');
    res.json(redeemed);
  } catch (error) {
    handoffLimiter.recordFailure(ip || 'unknown');
    if (error instanceof DeviceError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    res.status(500).json({ error: 'Exam window setup failed. Please ask your teacher to launch again.', code: 'INTERNAL_ERROR' });
  }
});

export default router;
