import { Monitor, RefreshCw, ShieldX } from 'lucide-react';
import { describeDeviceAccessError, getEnrolledDevice } from '../../lib/device';

interface Props {
  /** Server code, e.g. EXAM_DEVICE_MISMATCH. */
  code: string;
  /** Server message, shown when we have no plainer explanation. */
  message?: string;
  onRetry: () => void;
  retrying?: boolean;
  /** Extra line the student needs, e.g. their assigned seat + PC. */
  detail?: string;
}

/**
 * Full-screen refusal for device / network / workstation blocks.
 *
 * A toast is not enough here: the student cannot start or continue the exam
 * until a human fixes something (enroll this PC, approve a transfer, move
 * to the lab). So this says plainly what happened, what to do, which
 * computer this browser thinks it is (helps the invigilator), and offers a
 * Retry for after the fix — answers already saved stay saved on the server.
 */
export default function DeviceAccessError({ code, message, onRetry, retrying = false, detail }: Props) {
  const explanation = describeDeviceAccessError(code) ?? {
    title: 'This computer cannot run the exam',
    what: message || 'The server refused this computer for the examination.',
    action: 'Call the invigilator for help, then press Retry.',
  };
  const device = getEnrolledDevice();

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center overflow-y-auto bg-slate-950/70 p-4 backdrop-blur-sm">
      <div className="exam-card w-full max-w-lg px-8 py-8 text-center" role="alert">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-red-200 bg-red-50">
          <ShieldX size={26} className="text-red-600" />
        </div>
        <h1 className="text-xl font-bold text-slate-900">{explanation.title}</h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">{explanation.what}</p>
        {detail && (
          <p className="mt-3 rounded-xl border border-brand-200 bg-brand-50 px-4 py-3 text-base font-semibold text-brand-900">
            {detail}
          </p>
        )}
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-left">
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">What to do</p>
          <p className="mt-1 text-sm leading-relaxed text-amber-900">{explanation.action}</p>
        </div>

        <div className="mt-4 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Monitor size={14} />
          {device ? (
            <span>
              This computer: <span className="font-semibold text-slate-700">{device.name}</span>
              {device.labRoom ? ` · ${device.labRoom}` : ''} ({device.deviceId})
            </span>
          ) : (
            <span>This computer: not enrolled</span>
          )}
        </div>

        <button
          onClick={onRetry}
          disabled={retrying}
          className="exam-btn mt-6 flex w-full items-center justify-center gap-2 text-base disabled:opacity-50"
        >
          <RefreshCw size={16} className={retrying ? 'animate-spin' : ''} />
          {retrying ? 'Checking…' : 'Retry'}
        </button>
        <p className="mt-3 text-[11px] text-slate-500">Code: {code}</p>
      </div>
    </div>
  );
}
