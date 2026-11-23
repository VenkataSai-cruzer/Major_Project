import { ReactNode, useEffect, useState } from 'react';
import { Monitor, ShieldX } from 'lucide-react';

/**
 * Client-side counterpart to the backend workstation gate.
 *
 * The examination is single-window and desktop-only: phones, tablets, touch-only
 * screens and narrow viewports are refused before any question is rendered, so a
 * student cannot take the paper from a personal mobile device even if that device
 * reaches the laboratory network. The server enforces the same rule; this gate
 * only explains it instead of showing a broken layout.
 */
const MOBILE_OR_TABLET_UA =
  /(android|iphone|ipod|ipad|windows phone|iemobile|opera mini|blackberry|kindle|silk|playbook|tablet)/i;

/** Minimum width of a laboratory desktop layout. */
const MIN_EXAM_WIDTH = 1024;

export function isSupportedExamWorkstation(): boolean {
  if (typeof window === 'undefined') return true;
  if (MOBILE_OR_TABLET_UA.test(navigator.userAgent || '')) return false;
  // Coarse-only pointer means a touch device with no mouse: a phone or tablet,
  // not a lab PC (touch laptops still report a fine pointer).
  const coarseOnly =
    window.matchMedia('(pointer: coarse)').matches &&
    !window.matchMedia('(any-pointer: fine)').matches;
  if (coarseOnly) return false;
  return window.innerWidth >= MIN_EXAM_WIDTH;
}

export default function LabWorkstationGate({ children }: { children: ReactNode }) {
  const [supported, setSupported] = useState(isSupportedExamWorkstation);

  useEffect(() => {
    const recheck = () => setSupported(isSupportedExamWorkstation());
    window.addEventListener('resize', recheck);
    window.addEventListener('orientationchange', recheck);
    return () => {
      window.removeEventListener('resize', recheck);
      window.removeEventListener('orientationchange', recheck);
    };
  }, []);

  if (supported) return <>{children}</>;

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-navy-950">
      <div className="max-w-md w-full card border-red-500/30 bg-red-500/5 text-center">
        <div className="w-14 h-14 rounded-2xl bg-red-500/15 border border-red-500/30 flex items-center justify-center mx-auto mb-4">
          <ShieldX size={26} className="text-red-400" />
        </div>
        <h1 className="text-xl font-bold text-white">Laboratory computers only</h1>
        <p className="text-white/60 text-sm mt-2 leading-relaxed">
          This examination runs in a single window on an approved laboratory computer. Phones,
          tablets, personal laptops and remote connections are not permitted.
        </p>
        <div className="mt-5 flex items-center justify-center gap-2 text-white/40 text-xs">
          <Monitor size={14} />
          <span>Open the portal on the desktop provided at your assigned seat.</span>
        </div>
      </div>
    </div>
  );
}
