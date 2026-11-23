import type { NextFunction, Response } from 'express';
import { logAudit, requestMeta } from '../services/audit';
import type { AuthRequest } from './auth';

/**
 * Laboratory workstation gate for student examination access.
 *
 * The network gate proves the request came from the laboratory subnet; this gate
 * rejects the devices that can be carried into that subnet anyway — phones,
 * tablets and other mobile browsers. Staff are exempt so supervision and
 * administration still work from any device.
 *
 * This is a deterrent, not an identity: a personal laptop joined to the lab
 * network presents a desktop user agent and is indistinguishable here. Physical
 * invigilation plus the optional approved-device credential are what actually
 * bind an attempt to a laboratory computer.
 */
export const EXAM_WORKSTATION_ERROR_CODE = 'EXAM_WORKSTATION_REQUIRED';

/** Mobile/tablet markers. Desktop browsers never carry these tokens. */
const MOBILE_OR_TABLET_UA =
  /(android|iphone|ipod|ipad|windows phone|iemobile|opera mini|blackberry|kindle|silk|playbook|tablet)/i;

export function isMobileOrTabletUserAgent(userAgent: string | undefined): boolean {
  // A missing user agent is not evidence of a phone (API clients omit it).
  if (!userAgent) return false;
  return MOBILE_OR_TABLET_UA.test(userAgent);
}

/**
 * True when the headers do not look like they came from a laboratory desktop.
 * Client Hints are preferred when the browser sends them; the user agent is the
 * fallback. Shared by the REST gate and the Socket.IO gate so the two channels
 * cannot disagree.
 */
export function isLabWorkstationHeaders(
  headers: Record<string, string | string[] | undefined>
): boolean {
  if (headers['sec-ch-ua-mobile'] === '?1') return false;
  const raw = headers['user-agent'];
  return !isMobileOrTabletUserAgent(typeof raw === 'string' ? raw : undefined);
}

export function isLabWorkstationRequest(req: AuthRequest): boolean {
  return isLabWorkstationHeaders(req.headers as Record<string, string | string[] | undefined>);
}

export function requireLabWorkstation(req: AuthRequest, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'student') {
    next();
    return;
  }

  if (isLabWorkstationRequest(req)) {
    next();
    return;
  }

  logAudit({
    eventType: 'EXAM_WORKSTATION_DENIED',
    actorId: req.user.id,
    actorRole: 'student',
    targetUserId: null,
    ...requestMeta(req),
    metadata: { channel: 'rest', method: req.method, path: req.path, reason: 'MOBILE_OR_TABLET' },
  });

  res.status(403).json({
    error: 'Examinations run only on laboratory computers. Phones, tablets and personal devices are not permitted.',
    code: EXAM_WORKSTATION_ERROR_CODE,
  });
}
