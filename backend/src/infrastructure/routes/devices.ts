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
  bulkCreateDevices,
  createDevice,
  getDevice,
  issueEnrollmentCode,
  listDevices,
  revokeDevice,
  rotateDeviceCredential,
  setDeviceRole,
} from '../services/devices';
import {
  getDeviceEnforcementMode,
  isDeviceEnforcementActive,
  setDeviceEnforcementMode,
} from '../../services/deviceIdentity';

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

router.get('/seb-config', (req: AuthRequest, res: Response): void => {
  const startUrl = typeof req.query.startUrl === 'string' ? req.query.startUrl : '';
  if (!/^https?:\/\/[\w.-]+(?::\d+)?\/?$/.test(startUrl)) {
    res.status(400).json({ error: 'startUrl must be the lab server address, e.g. http://192.168.1.10:5000/', code: 'VALIDATION_ERROR' });
    return;
  }
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>startURL</key><string>${esc(startUrl)}</string>
  <key>allowQuit</key><false/>
  <key>quitURL</key><string>${esc(startUrl)}</string>
  <key>enableBrowserWindowToolbar</key><false/>
  <key>showMenuBar</key><false/>
  <key>showTaskBar</key><false/>
  <key>allowBrowsingBackForward</key><false/>
  <key>newBrowserWindowByLinkPolicy</key><integer>0</integer>
  <key>newBrowserWindowByScriptPolicy</key><integer>0</integer>
  <key>enableJavaScript</key><true/>
  <key>blockPopUpWindows</key><true/>
  <key>allowDownloads</key><false/>
  <key>allowUploads</key><false/>
  <key>examSessionClearCookiesOnStart</key><true/>
</dict>
</plist>
`;
  res.setHeader('Content-Type', 'application/x-seb');
  res.setHeader('Content-Disposition', 'attachment; filename="proctify-lab.seb"');
  res.send(plist);
});

router.post('/bulk', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const result = await bulkCreateDevices(req.body || {}, req.user!.id);
    logAudit({
      eventType: 'DEVICE_REGISTERED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { bulk: true, created: result.devices.length, skipped: result.skipped.length, labRoom: req.body?.labRoom ?? null },
    });
    res.status(201).json(result);
  } catch (error) {
    fail(res, error);
  }
});

router.post('/:id/enrollment-code', (req: AuthRequest, res: Response): void => {
  try {
    const issued = issueEnrollmentCode(req.params.id);
    logAudit({
      eventType: 'DEVICE_REGISTERED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { deviceRowId: issued.device.id, deviceId: issued.device.deviceId, action: 'enrollment_code_issued' },
    });
    res.json(issued);
  } catch (error) {
    fail(res, error);
  }
});

router.get('/enforcement/mode', (_req: AuthRequest, res: Response): void => {
  res.json({ mode: getDeviceEnforcementMode(), active: isDeviceEnforcementActive() });
});

router.post('/enforcement/mode', (req: AuthRequest, res: Response): void => {
  const mode = req.body?.mode;
  if (mode !== 'auto' && mode !== 'on' && mode !== 'off') {
    res.status(400).json({ error: 'Mode must be auto, on or off.', code: 'VALIDATION_ERROR' });
    return;
  }
  setDeviceEnforcementMode(mode);
  logAudit({
    eventType: 'DEVICE_REGISTERED',
    actorId: req.user!.id,
    actorRole: 'admin',
    targetUserId: null,
    ...requestMeta(req),
    metadata: { action: 'enforcement_mode', mode },
  });
  res.json({ mode, active: isDeviceEnforcementActive() });
});

router.post('/:id/role', (req: AuthRequest, res: Response): void => {
  const role = req.body?.role;
  if (role !== 'student' && role !== 'console') {
    res.status(400).json({ error: 'Role must be student or console.', code: 'VALIDATION_ERROR' });
    return;
  }
  try {
    const device = setDeviceRole(req.params.id, role);
    logAudit({
      eventType: 'DEVICE_REGISTERED',
      actorId: req.user!.id,
      actorRole: 'admin',
      targetUserId: null,
      ...requestMeta(req),
      metadata: { deviceRowId: device.id, deviceId: device.deviceId, action: 'device_role', role },
    });
    res.json({ device });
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
