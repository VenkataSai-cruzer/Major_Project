import { Router, Request, Response } from 'express';
import os from 'os';
import db from '../db/database';
import { createUserRecord, isEmailTaken, isRollNoTaken } from '../services/accounts';
import { hashPassword, validatePassword } from '../services/passwords';
import { logAudit, requestMeta } from '../services/audit';
import { isValidEmail, isValidName, isValidRollNo, normalizeEmail, normalizeName, normalizeRollNo } from '../utils/validation';

/**
 * First-run setup wizard (installer flow).
 *
 * A fresh SecureAssess-Server-Setup.exe install has NO admin account and NO
 * shipped/default password. The teacher opens the app, this wizard asks for
 * the college name and creates the first administrator. The moment one admin
 * exists, both endpoints lock forever (409 SETUP_COMPLETE) — setup can never
 * be used to create a second admin or reset anything.
 */

const router = Router();

export function adminCount(): number {
  const row = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get() as { count: number };
  return Number(row?.count) || 0;
}

/** Suggested lab subnet from this server's own LAN address (plain /24). */
export function suggestedLabSubnet(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string | null {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        const parts = entry.address.split('.');
        if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
      }
    }
  }
  return null;
}

export function serverLanAddress(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): string | null {
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return null;
}

router.get('/status', (_req: Request, res: Response) => {
  const needsSetup = adminCount() === 0;
  res.json({
    needsSetup,
    version: process.env.APP_VERSION || '0.1.0-beta',
    // Only useful during first setup; harmless facts about this server.
    serverAddress: needsSetup ? serverLanAddress() : null,
    suggestedLabSubnet: needsSetup ? suggestedLabSubnet() : null,
    port: Number(process.env.PORT || 4000),
  });
});

router.post('/', async (req: Request, res: Response) => {
  if (adminCount() > 0) {
    res.status(409).json({
      error: 'Setup is already complete. Sign in with the administrator account.',
      code: 'SETUP_COMPLETE',
    });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const collegeName = normalizeName(body.collegeName);
  const name = normalizeName(body.name);
  const adminId = normalizeRollNo(body.adminId);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!collegeName || collegeName.length > 120) {
    res.status(400).json({ error: 'Enter the college name.', code: 'SETUP_COLLEGE_NAME' });
    return;
  }
  if (!isValidName(name)) {
    res.status(400).json({ error: 'Enter the administrator name.', code: 'SETUP_NAME' });
    return;
  }
  if (!isValidRollNo(adminId)) {
    res.status(400).json({ error: 'Admin ID must be 3-20 letters, numbers or dashes (example: ADMIN1).', code: 'SETUP_ADMIN_ID' });
    return;
  }
  if (email && !isValidEmail(email)) {
    res.status(400).json({ error: 'That email address does not look correct.', code: 'SETUP_EMAIL' });
    return;
  }
  const passwordError = validatePassword(password, { name, rollNo: adminId, email });
  if (passwordError) {
    res.status(400).json({ error: passwordError, code: 'SETUP_PASSWORD' });
    return;
  }
  if (isRollNoTaken(adminId) || (email && isEmailTaken(email))) {
    res.status(409).json({ error: 'That Admin ID or email is already used.', code: 'SETUP_DUPLICATE' });
    return;
  }

  const passwordHash = await hashPassword(password);
  // Re-check inside the write: two wizard submits racing must create one admin.
  const created = db.transaction(() => {
    if (adminCount() > 0) return null;
    const user = createUserRecord({
      name,
      rollNo: adminId,
      email: email || null,
      department: '',
      systemNo: 0,
      role: 'admin',
      status: 'active',
      passwordHash,
      mustChangePassword: false,
      createdBy: null,
    });
    db.prepare(
      `INSERT INTO lab_settings (key, value) VALUES ('institutionName', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    ).run(collegeName);
    return user;
  })();

  if (!created) {
    res.status(409).json({
      error: 'Setup is already complete. Sign in with the administrator account.',
      code: 'SETUP_COMPLETE',
    });
    return;
  }

  logAudit({
    eventType: 'SETUP_COMPLETE',
    actorId: created.id,
    actorRole: 'admin',
    targetUserId: created.id,
    metadata: { collegeName },
    ...requestMeta(req),
  });

  res.status(201).json({
    ok: true,
    collegeName,
    adminId: created.rollNo,
    message: 'Setup complete. Sign in with your Admin ID and password.',
  });
});

export default router;
