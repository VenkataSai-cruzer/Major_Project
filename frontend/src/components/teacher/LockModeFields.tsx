import { Lock, Monitor } from 'lucide-react';

export type LockMode = 'browser' | 'seb';

interface Props {
  lockMode: LockMode;
  sebFallbackAllowed: boolean;
  onChange: (lockMode: LockMode, sebFallbackAllowed: boolean) => void;
}

/**
 * Phase 5 strong-lock selector (teacher exam setup / create exam).
 * Browser = Chrome kiosk window via Lab Agent. SEB = Safe Exam Browser
 * required and server-verified; fallback is an explicit teacher choice.
 */
export default function LockModeFields({ lockMode, sebFallbackAllowed, onChange }: Props) {
  return (
    <fieldset>
      <legend className="text-xs text-white/50 mb-1.5">Exam lock (strong window)</legend>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Exam lock mode">
        <label
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer ${
            lockMode === 'browser' ? 'border-indigo-400 bg-indigo-500/10' : 'border-white/10 hover:bg-white/5'
          }`}
        >
          <input
            type="radio"
            name="lockMode"
            className="mt-1"
            checked={lockMode === 'browser'}
            onChange={() => onChange('browser', false)}
          />
          <span className="text-sm text-white">
            <Monitor size={14} className="mr-1 inline text-indigo-300" /> Browser window
            <span className="block text-xs text-white/40">
              Full-window Chrome launched by the Lab Agent. Exit keys are detected and alerted.
            </span>
          </span>
        </label>
        <label
          className={`flex items-start gap-2 rounded-lg border px-3 py-2 cursor-pointer ${
            lockMode === 'seb' ? 'border-indigo-400 bg-indigo-500/10' : 'border-white/10 hover:bg-white/5'
          }`}
        >
          <input
            type="radio"
            name="lockMode"
            className="mt-1"
            checked={lockMode === 'seb'}
            onChange={() => onChange('seb', sebFallbackAllowed)}
          />
          <span className="text-sm text-white">
            <Lock size={14} className="mr-1 inline text-indigo-300" /> Safe Exam Browser (strong)
            <span className="block text-xs text-white/40">
              SEB must be installed on student PCs. The server refuses the exam in Chrome.
              Teacher Launch opens SEB automatically.
            </span>
          </span>
        </label>
      </div>
      {lockMode === 'seb' && (
        <label className="mt-2 flex items-start gap-2 text-sm text-white/70">
          <input
            type="checkbox"
            className="mt-1"
            checked={sebFallbackAllowed}
            onChange={(event) => onChange('seb', event.target.checked)}
          />
          <span>
            Allow browser fallback on PCs without SEB
            <span className="block text-xs text-white/30">
              Off is recommended. If on, those PCs open in Chrome instead and the launch panel
              names them — it is never a silent downgrade.
            </span>
          </span>
        </label>
      )}
    </fieldset>
  );
}
