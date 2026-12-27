import { beforeEach, describe, expect, it } from 'vitest';
import {
  LAB_DEVICE_STORAGE_KEY,
  clearEnrolledDevice,
  describeDeviceAccessError,
  describeEnrollmentError,
  deviceHeaders,
  enrollmentLink,
  getEnrolledDevice,
  isDeviceAccessCode,
  parseEnrollmentCodeFromHash,
  redeemAgentHandoffFromUrl,
  saveEnrolledDevice,
} from './device';

const device = {
  deviceId: 'LAB-PC-01',
  credential: 'secret-credential',
  name: 'LAB-PC-01',
  labRoom: 'Lab A',
};

describe('enrolled device storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('round-trips the enrolled device under lab-device-v1', () => {
    expect(getEnrolledDevice()).toBeNull();
    saveEnrolledDevice(device);
    expect(JSON.parse(window.localStorage.getItem(LAB_DEVICE_STORAGE_KEY)!)).toEqual(device);
    expect(getEnrolledDevice()).toEqual(device);
  });

  it('clears the enrolled device', () => {
    saveEnrolledDevice(device);
    clearEnrolledDevice();
    expect(getEnrolledDevice()).toBeNull();
    expect(window.localStorage.getItem(LAB_DEVICE_STORAGE_KEY)).toBeNull();
  });

  it('treats corrupt or incomplete storage as not enrolled', () => {
    window.localStorage.setItem(LAB_DEVICE_STORAGE_KEY, 'not-json');
    expect(getEnrolledDevice()).toBeNull();
    window.localStorage.setItem(LAB_DEVICE_STORAGE_KEY, JSON.stringify({ deviceId: 'LAB-PC-01' }));
    expect(getEnrolledDevice()).toBeNull();
    window.localStorage.setItem(
      LAB_DEVICE_STORAGE_KEY,
      JSON.stringify({ deviceId: 'LAB-PC-02', credential: 'x' })
    );
    expect(getEnrolledDevice()).toEqual({
      deviceId: 'LAB-PC-02',
      credential: 'x',
      name: 'LAB-PC-02',
      labRoom: '',
    });
  });

  it('builds device headers only when enrolled', () => {
    expect(deviceHeaders()).toEqual({});
    saveEnrolledDevice(device);
    expect(deviceHeaders()).toEqual({
      'x-device-id': 'LAB-PC-01',
      'x-device-credential': 'secret-credential',
    });
  });
});

describe('device access error mapping', () => {
  it.each([
    'EXAM_DEVICE_UNAUTHORIZED',
    'EXAM_DEVICE_NOT_APPROVED',
    'EXAM_DEVICE_MISMATCH',
    'EXAM_UNAUTHORIZED_NETWORK',
    'EXAM_WORKSTATION_REQUIRED',
    'SEAT_WRONG_PC',
    'IDENTITY_NOT_APPROVED',
    'SEAT_NOT_ASSIGNED',
  ])('explains %s with what happened and what to do', (code) => {
    expect(isDeviceAccessCode(code)).toBe(true);
    const explanation = describeDeviceAccessError(code);
    expect(explanation?.title).toBeTruthy();
    expect(explanation?.what).toBeTruthy();
    expect(explanation?.action).toBeTruthy();
  });

  it('tells a mismatched student to ask the teacher for a PC transfer', () => {
    expect(describeDeviceAccessError('EXAM_DEVICE_MISMATCH')?.action).toMatch(/teacher.*PC transfer/i);
  });

  it('returns null for unrelated codes', () => {
    expect(isDeviceAccessCode('EXAM_PAUSED')).toBe(false);
    expect(isDeviceAccessCode(undefined)).toBe(false);
    expect(describeDeviceAccessError('EXAM_PAUSED')).toBeNull();
    expect(describeDeviceAccessError(null)).toBeNull();
  });
});

describe('enrollment helpers', () => {
  it('parses the one-time code from the URL fragment', () => {
    expect(parseEnrollmentCodeFromHash('#code=abc123')).toBe('abc123');
    expect(parseEnrollmentCodeFromHash('#code=a%20b')).toBe('a b');
    expect(parseEnrollmentCodeFromHash('#other=1')).toBeNull();
    expect(parseEnrollmentCodeFromHash('')).toBeNull();
    expect(parseEnrollmentCodeFromHash('#code=')).toBeNull();
  });

  it('builds absolute enrollment links from relative paths', () => {
    expect(enrollmentLink('/device-enroll#code=abc', 'http://192.168.1.10:4000')).toBe(
      'http://192.168.1.10:4000/device-enroll#code=abc'
    );
    expect(enrollmentLink('device-enroll#code=abc', 'http://lab-server/')).toBe(
      'http://lab-server/device-enroll#code=abc'
    );
    expect(enrollmentLink('https://example.test/device-enroll#code=abc', 'http://lab-server')).toBe(
      'https://example.test/device-enroll#code=abc'
    );
  });

  it.each([
    ['ENROLLMENT_CODE_INVALID', /not valid/i],
    ['ENROLLMENT_CODE_EXPIRED', /expired/i],
    ['ENROLLMENT_CODE_USED', /already used/i],
  ])('explains %s', (code, titlePattern) => {
    const explanation = describeEnrollmentError(code);
    expect(explanation.title).toMatch(titlePattern);
    expect(explanation.action).toBeTruthy();
  });

  it('falls back to the server message for unknown enrollment errors', () => {
    expect(describeEnrollmentError('SOMETHING_ELSE', 'Server said no').what).toBe('Server said no');
    expect(describeEnrollmentError(undefined).title).toMatch(/failed/i);
  });
});

describe('lab agent handoff', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('exchanges the one-time code, saves fresh credential, strips fragment', async () => {
    const replaced: string[] = [];
    const fetchFn = async () =>
      ({
        ok: true,
        json: async () => ({
          deviceId: 'LAB1-001',
          credential: 'fresh-credential',
          name: 'LAB1 PC 1',
          labRoom: 'LAB1',
        }),
      }) as Response;
    const done = await redeemAgentHandoffFromUrl(
      fetchFn as typeof fetch,
      { hash: '#agent-handoff=abc123', pathname: '/student', search: '?examId=e1' },
      { replaceState: (_d, _u, url) => replaced.push(String(url)) }
    );
    expect(done).toBe(true);
    expect(replaced).toEqual(['/student?examId=e1']);
    expect(getEnrolledDevice()?.credential).toBe('fresh-credential');
    expect(deviceHeaders()['x-device-id']).toBe('LAB1-001');
  });

  it('no handoff in URL is a no-op; server refusal throws a clear error', async () => {
    const noop = await redeemAgentHandoffFromUrl(
      (async () => { throw new Error('must not fetch'); }) as typeof fetch,
      { hash: '', pathname: '/student', search: '' },
      { replaceState: () => {} }
    );
    expect(noop).toBe(false);

    const fetchFn = async () =>
      ({
        ok: false,
        json: async () => ({ error: 'This exam window link was already used. Ask your teacher to launch again.' }),
      }) as Response;
    await expect(
      redeemAgentHandoffFromUrl(
        fetchFn as typeof fetch,
        { hash: '#agent-handoff=used', pathname: '/student', search: '' },
        { replaceState: () => {} }
      )
    ).rejects.toThrow(/already used/);
  });
});
