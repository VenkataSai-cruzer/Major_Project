/**
 * Phase 5 strong lock: Safe Exam Browser (SEB) proof from the student app.
 *
 * SEB itself adds X-SafeExamBrowser-ConfigKeyHash to HTTP requests. SEB
 * >= 3.3.2 (Windows) also exposes SafeExamBrowser.security.configKey via its
 * JavaScript API — already SHA256(pageUrl + ConfigKey). We forward that as
 * headers / socket auth so websocket and fetch paths are covered even where
 * SEB does not add headers. In Chrome this object does not exist, so no
 * proof is sent and SEB-required exams refuse with a clear screen.
 */

interface SebWindow {
  SafeExamBrowser?: {
    version?: string;
    security?: {
      configKey?: string;
      browserExamKey?: string;
      updateKeys?: (callback: () => void) => void;
    };
  };
}

export interface SebProof {
  pageUrl: string;
  configKeyHash: string;
}

function sebWindow(): SebWindow | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as SebWindow;
}

/** True when this page is running inside Safe Exam Browser. */
export function isInSeb(): boolean {
  const seb = sebWindow()?.SafeExamBrowser;
  return !!seb && (typeof seb.version === 'string' || !!seb.security);
}

/** Page URL without fragment — the exact string SEB hashes its key with. */
export function sebPageUrl(locationLike: { href: string } = window.location): string {
  return locationLike.href.split('#')[0];
}

/** JS-API proof, or null outside SEB / before keys are ready. */
export function getSebProof(): SebProof | null {
  const key = sebWindow()?.SafeExamBrowser?.security?.configKey;
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/i.test(key)) return null;
  return { pageUrl: sebPageUrl(), configKeyHash: key.toLowerCase() };
}

/** Headers for API calls ({} in Chrome — server then refuses SEB exams). */
export function sebHeaders(): Record<string, string> {
  const proof = getSebProof();
  if (!proof) return {};
  return {
    'x-seb-page-url': proof.pageUrl,
    'x-seb-config-key-hash': proof.configKeyHash,
  };
}

/** Socket handshake auth fields (websockets cannot set headers). */
export function sebSocketAuth(): Record<string, string> {
  const proof = getSebProof();
  if (!proof) return {};
  return { sebPageUrl: proof.pageUrl, sebConfigKeyHash: proof.configKeyHash };
}
