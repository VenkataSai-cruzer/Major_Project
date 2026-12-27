import { afterEach, describe, expect, it } from 'vitest';
import { getSebProof, isInSeb, sebHeaders, sebPageUrl, sebSocketAuth } from './seb';

const KEY = 'a'.repeat(64);

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).SafeExamBrowser;
});

describe('SEB proof (student app)', () => {
  it('Chrome: no SEB object, no proof, no headers', () => {
    expect(isInSeb()).toBe(false);
    expect(getSebProof()).toBeNull();
    expect(sebHeaders()).toEqual({});
    expect(sebSocketAuth()).toEqual({});
  });

  it('inside SEB: JS-API config key forwarded with fragment-free page URL', () => {
    (window as unknown as Record<string, unknown>).SafeExamBrowser = {
      version: 'SEB_Windows_3.7.0',
      security: { configKey: KEY },
    };
    expect(isInSeb()).toBe(true);
    const proof = getSebProof();
    expect(proof?.configKeyHash).toBe(KEY);
    expect(proof?.pageUrl).not.toContain('#');
    expect(sebHeaders()['x-seb-config-key-hash']).toBe(KEY);
    expect(sebSocketAuth().sebConfigKeyHash).toBe(KEY);
  });

  it('malformed key is ignored, page URL strips fragment', () => {
    (window as unknown as Record<string, unknown>).SafeExamBrowser = {
      security: { configKey: 'not-a-hash' },
    };
    expect(getSebProof()).toBeNull();
    expect(sebPageUrl({ href: 'http://lab/student?examId=1#agent-handoff=x' })).toBe(
      'http://lab/student?examId=1'
    );
  });
});
