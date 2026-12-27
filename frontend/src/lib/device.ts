/**
 * Lab-computer enrollment for the browser on this PC.
 *
 * An admin creates the lab's computers (bulk, e.g. 70 PCs) and gets a one-time
 * enrollment link per PC. Opening that link on the PC itself exchanges the
 * one-time code for a long-lived device credential, stored here and sent as
 * `x-device-id` / `x-device-credential` on API calls (and in the socket
 * handshake, because websockets cannot set headers).
 *
 * Honest limit: browser storage is copyable. Anyone who can read this
 * browser profile (or run script in it) can copy the credential to another
 * machine, so this proves "an enrolled browser profile", not the physical
 * PC. It is the easy-setup step: no install on ~70 PCs and updates reach
 * every PC automatically because it is just the web app. The stronger end
 * state is a small installed Lab Agent holding the credential outside the
 * browser; the server-side device records and headers stay the same.
 */

export interface EnrolledDevice {
  deviceId: string;
  credential: string;
  name: string;
  labRoom: string;
}

export const LAB_DEVICE_STORAGE_KEY = 'lab-device-v1';

function isEnrolledDevice(value: unknown): value is EnrolledDevice {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.deviceId === 'string' &&
    candidate.deviceId.trim() !== '' &&
    typeof candidate.credential === 'string' &&
    candidate.credential.trim() !== ''
  );
}

/** The enrolled computer for this browser, or null if none / unreadable. */
export function getEnrolledDevice(): EnrolledDevice | null {
  try {
    const raw = window.localStorage.getItem(LAB_DEVICE_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isEnrolledDevice(parsed)) return null;
    return {
      deviceId: parsed.deviceId,
      credential: parsed.credential,
      name: typeof parsed.name === 'string' ? parsed.name : parsed.deviceId,
      labRoom: typeof parsed.labRoom === 'string' ? parsed.labRoom : '',
    };
  } catch {
    // Storage blocked (private mode, policy) or corrupt JSON: treat as not
    // enrolled; the UI then explains it instead of failing silently.
    return null;
  }
}

export function saveEnrolledDevice(device: EnrolledDevice): void {
  window.localStorage.setItem(LAB_DEVICE_STORAGE_KEY, JSON.stringify(device));
}

export function clearEnrolledDevice(): void {
  try {
    window.localStorage.removeItem(LAB_DEVICE_STORAGE_KEY);
  } catch {
    // Nothing else we can do; callers re-read state and show the result.
  }
}

/**
 * Lab Agent handoff: when the agent launches the exam window, the URL
 * fragment carries a one-time code (#agent-handoff=...). Exchange it for a
 * FRESH device credential (the server rotates it, so any credential copied
 * from web storage before this launch dies), save it, and strip the code
 * from the address bar. Returns true when a handoff was redeemed.
 */
export async function redeemAgentHandoffFromUrl(
  fetchFn: typeof fetch = fetch,
  locationLike: { hash: string; pathname: string; search: string } = window.location,
  historyLike: { replaceState: (data: unknown, unused: string, url?: string) => void } = window.history
): Promise<boolean> {
  const match = /agent-handoff=([A-Za-z0-9]+)/.exec(locationLike.hash || '');
  if (!match) return false;
  // Strip the code first so it never sits in the address bar / history.
  historyLike.replaceState(null, '', `${locationLike.pathname}${locationLike.search}`);
  const res = await fetchFn('/api/device-handoff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: match[1] }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.deviceId || !data?.credential) {
    throw new Error(
      data?.error || 'Exam window setup failed. Ask your teacher to launch again.'
    );
  }
  saveEnrolledDevice({
    deviceId: data.deviceId,
    credential: data.credential,
    name: data.name || data.deviceId,
    labRoom: data.labRoom || '',
  });
  return true;
}

/** Headers proving this browser is an enrolled lab computer ({} if not). */
export function deviceHeaders(): Record<string, string> {
  const device = getEnrolledDevice();
  if (!device) return {};
  return {
    'x-device-id': device.deviceId,
    'x-device-credential': device.credential,
  };
}

/** Shape of GET /api/device-status. */
export interface DeviceStatus {
  enforcementActive: boolean;
  enrolled: boolean;
  device: { deviceId: string; name: string; labRoom: string; status: string } | null;
  clientIp?: string | null;
  labNetworkAllowed?: boolean;
  suggestedSubnet?: string | null;
  code?: string;
}

/**
 * Error codes meaning "this computer / network may not run the exam".
 * These must always become a clear full screen for the student, never a
 * toast that disappears or a silent failure.
 */
export const DEVICE_ACCESS_CODES = [
  'EXAM_DEVICE_UNAUTHORIZED',
  'EXAM_DEVICE_NOT_APPROVED',
  'EXAM_DEVICE_MISMATCH',
  'EXAM_UNAUTHORIZED_NETWORK',
  'EXAM_WORKSTATION_REQUIRED',
  // Anti-proxy seating refusals get the same full-screen treatment.
  'SEAT_WRONG_PC',
  'IDENTITY_NOT_APPROVED',
  'SEAT_NOT_ASSIGNED',
  'EXAM_CONSOLE_DEVICE_BLOCKED',
  // Phase 5 strong lock: exam needs Safe Exam Browser, opened in Chrome.
  'SEB_REQUIRED',
] as const;

export type DeviceAccessCode = (typeof DEVICE_ACCESS_CODES)[number];

export function isDeviceAccessCode(code: string | undefined | null): code is DeviceAccessCode {
  return !!code && (DEVICE_ACCESS_CODES as readonly string[]).includes(code);
}

export interface DeviceAccessExplanation {
  title: string;
  /** What happened, in plain words. */
  what: string;
  /** What the student should do next. */
  action: string;
}

const DEVICE_ACCESS_EXPLANATIONS: Record<DeviceAccessCode, DeviceAccessExplanation> = {
  EXAM_DEVICE_UNAUTHORIZED: {
    title: 'This computer is not enrolled',
    what: 'The exam can only run on an enrolled laboratory computer, and this browser has no enrollment for this PC.',
    action:
      'Do not start the exam here. Call the invigilator: an admin must open this PC’s one-time enrollment link on this computer first. Then press Retry.',
  },
  EXAM_DEVICE_NOT_APPROVED: {
    title: 'This computer is not approved',
    what: 'This laboratory computer is enrolled but is not approved for exams right now (it may be pending or revoked).',
    action: 'Call the invigilator. An admin must approve this computer before the exam can run here. Then press Retry.',
  },
  EXAM_DEVICE_MISMATCH: {
    title: 'Your exam is bound to another computer',
    what: 'Your exam session was started on a different laboratory computer, so it cannot continue on this one yet. Your saved answers are safe on the server.',
    action:
      'Ask your teacher to approve a PC transfer for you (Student card → “Approve PC transfer”). After the teacher approves, press Retry here to resume on this computer.',
  },
  EXAM_UNAUTHORIZED_NETWORK: {
    title: 'Not on the laboratory network',
    what: 'The exam can only run from inside the laboratory network, and this connection is outside it.',
    action:
      'Use a laboratory computer connected to the lab network. If you are already in the lab, call the invigilator — the network setup may need checking. Then press Retry.',
  },
  SEAT_WRONG_PC: {
    title: 'Wrong computer — this is not your seat',
    what: 'You have an assigned seat on a specific laboratory computer, and this is not that computer. Exams cannot be written from another student’s seat.',
    action:
      'Move to your assigned seat and computer shown on this page and sign in there. If that computer has failed, call the invigilator — your teacher can approve a PC transfer.',
  },
  IDENTITY_NOT_APPROVED: {
    title: 'Waiting for identity approval',
    what: 'The invigilator has not yet verified your identity (photo and registered number) for this exam, so it cannot start yet.',
    action:
      'Stay at your assigned seat and show your ID to the invigilator. Once they approve you, press Retry.',
  },
  SEAT_NOT_ASSIGNED: {
    title: 'No seat assigned to you',
    what: 'This exam uses assigned seating, but no seat is assigned to your registered number.',
    action: 'Call the invigilator or your teacher. They must add you to the seating list before you can start.',
  },
  EXAM_CONSOLE_DEVICE_BLOCKED: {
    title: 'This is the server / console computer',
    what: 'No student writes the exam on the server computer. Admin and teacher use this system only.',
    action: 'Go to your assigned student lab PC and sign in there.',
  },
  SEB_REQUIRED: {
    title: 'This exam needs Safe Exam Browser',
    what: 'Your teacher set this exam to strong lock mode. It cannot be written in Chrome or another browser, so no question will open here.',
    action:
      'Wait at your assigned seat. When your teacher presses Launch, the exam window opens by itself in Safe Exam Browser. If it does not open, call the invigilator.',
  },
  EXAM_WORKSTATION_REQUIRED: {
    title: 'Use a laboratory computer',
    what: 'The exam runs in a single window on a laboratory desktop computer. Phones, tablets and personal devices are not allowed.',
    action: 'Sit at your assigned laboratory computer, sign in there, and continue. If no computer is free, call the invigilator.',
  },
};

/** Plain-language explanation for a device/network/workstation code. */
export function describeDeviceAccessError(
  code: string | undefined | null
): DeviceAccessExplanation | null {
  if (!isDeviceAccessCode(code)) return null;
  return DEVICE_ACCESS_EXPLANATIONS[code];
}

/** Plain-language explanation for a failed one-time enrollment code. */
export function describeEnrollmentError(
  code: string | undefined | null,
  serverMessage?: string
): DeviceAccessExplanation {
  switch (code) {
    case 'ENROLLMENT_CODE_INVALID':
      return {
        title: 'This enrollment code is not valid',
        what: 'The code was not recognised. It may have been typed incorrectly, or replaced by a newer code for this computer.',
        action: 'Check the code and try again. If it still fails, ask the admin for a new enrollment link for this PC.',
      };
    case 'ENROLLMENT_CODE_EXPIRED':
      return {
        title: 'This enrollment code has expired',
        what: 'Enrollment codes work only for a short time, and this one is too old.',
        action: 'Ask the admin to create a new enrollment code for this PC, then open the new link on this computer.',
      };
    case 'ENROLLMENT_CODE_USED':
      return {
        title: 'This enrollment code was already used',
        what: 'Each enrollment code works once, on one computer. This one has already enrolled a computer.',
        action:
          'If this PC was just enrolled, it is already done — go to student sign in. Otherwise ask the admin for a new code for this PC.',
      };
    default:
      return {
        title: 'Enrollment failed',
        what: serverMessage || 'The server could not enroll this computer.',
        action: 'Check that this PC is on the lab network, then press Retry. If it keeps failing, call the invigilator or admin.',
      };
  }
}

/**
 * Reads the one-time code from a URL fragment (`#code=...`). The fragment is
 * used so the code is never sent to the server in a page request or logged
 * in access logs; the page strips it from the address bar after reading.
 */
export function parseEnrollmentCodeFromHash(hash: string): string | null {
  if (!hash) return null;
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const code = params.get('code')?.trim();
  return code ? code : null;
}

/**
 * Turns a server-issued enrollPath (relative like `/device-enroll#code=...`)
 * into a full link an admin can copy/print and open on the lab PC.
 */
export function enrollmentLink(enrollPath: string, origin?: string): string {
  if (/^https?:\/\//i.test(enrollPath)) return enrollPath;
  const base = (origin ?? (typeof window !== 'undefined' ? window.location.origin : '')).replace(/\/$/, '');
  const path = enrollPath.startsWith('/') ? enrollPath : `/${enrollPath}`;
  return `${base}${path}`;
}
