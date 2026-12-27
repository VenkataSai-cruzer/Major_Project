import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, KeyRound, Monitor, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../lib/api';
import {
  clearEnrolledDevice,
  describeEnrollmentError,
  getEnrolledDevice,
  parseEnrollmentCodeFromHash,
  saveEnrolledDevice,
  type EnrolledDevice,
} from '../lib/device';

type Phase = 'ready' | 'enrolling' | 'success' | 'error';

/**
 * Public lab-PC enrollment page (/device-enroll), no login needed.
 *
 * The admin opens this PC's one-time link (`/device-enroll#code=...`) on the
 * PC itself; the code is exchanged once for a device credential stored in
 * this browser (see lib/device.ts for the honest limits of that). A code can
 * also be typed/pasted by hand. Every outcome is explicit: enrolling state,
 * big success with the computer name, or an error with Retry — never a
 * silent failure, because setup happens on ~70 PCs one by one.
 */
export default function DeviceEnrollPage() {
  const [existing, setExisting] = useState<EnrolledDevice | null>(() => getEnrolledDevice());
  const [code, setCode] = useState('');
  const [phase, setPhase] = useState<Phase>('ready');
  const [enrolled, setEnrolled] = useState<EnrolledDevice | null>(null);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  // Already-enrolled PCs must confirm before a code replaces their identity.
  const [confirmReenroll, setConfirmReenroll] = useState(false);
  const autoStarted = useRef(false);

  const enroll = useCallback(async (rawCode: string) => {
    const trimmed = rawCode.trim();
    if (!trimmed) {
      toast.error('Enter the enrollment code for this computer.');
      return;
    }
    setPhase('enrolling');
    setError(null);
    try {
      const res = await api.post('/device-enroll', { code: trimmed });
      const device: EnrolledDevice = {
        deviceId: res.data.deviceId,
        credential: res.data.credential,
        name: res.data.name || res.data.deviceId,
        labRoom: res.data.labRoom || '',
      };
      if (!device.deviceId || !device.credential) {
        throw new Error('The server did not return a device credential. Please try again.');
      }
      saveEnrolledDevice(device);
      setEnrolled(device);
      setExisting(device);
      setPhase('success');
      toast.success(`This computer is now enrolled as ${device.name}.`);
    } catch (err) {
      const apiError = getApiError(err);
      setError({ code: apiError.code, message: apiError.message });
      setPhase('error');
    }
  }, []);

  // Read the one-time code from the link fragment, strip it from the address
  // bar so it does not linger on screen/history, and enroll straight away —
  // unless this PC is already enrolled, in which case replacing its identity
  // needs an explicit click (and must not burn the code by accident).
  useEffect(() => {
    const fromHash = parseEnrollmentCodeFromHash(window.location.hash);
    if (!fromHash) return;
    setCode(fromHash);
    window.history.replaceState(null, '', window.location.pathname);
    if (!getEnrolledDevice() && !autoStarted.current) {
      autoStarted.current = true;
      void enroll(fromHash);
    } else {
      setConfirmReenroll(true);
    }
  }, [enroll]);

  const removeEnrollment = () => {
    if (!existing) return;
    if (
      !window.confirm(
        `Remove the enrollment for ${existing.name} from this browser? This PC will not be able to run exams until it is enrolled again.`
      )
    ) {
      return;
    }
    clearEnrolledDevice();
    const stillThere = getEnrolledDevice();
    setExisting(stillThere);
    setEnrolled(null);
    setPhase('ready');
    if (stillThere) {
      toast.error('Could not remove the enrollment from this browser. Ask the admin for help.');
    } else {
      toast.success('Enrollment removed from this browser.');
    }
  };

  const explanation = error ? describeEnrollmentError(error.code, error.message) : null;
  const showForm = phase === 'ready' && (!existing || confirmReenroll);

  return (
    <div className="exam-shell flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md">
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          className="mb-7 text-center"
        >
          <div className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-brand-200 bg-brand-50">
            <Monitor className="h-7 w-7 text-brand-700" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Enroll this computer</h1>
          <p className="mt-1.5 text-sm text-slate-500">
            One-time setup so this laboratory PC can run exams. No sign-in needed.
          </p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3, delay: 0.05 }}
          className="exam-card p-6"
        >
          {phase === 'enrolling' && (
            <div className="py-8 text-center" role="status">
              <div className="mx-auto mb-4 h-12 w-12 animate-spin rounded-full border-4 border-slate-200 border-t-brand-700" />
              <p className="font-semibold text-slate-900">Enrolling this computer…</p>
              <p className="mt-1 text-sm text-slate-500">Keep this page open for a few seconds.</p>
            </div>
          )}

          {phase === 'success' && enrolled && (
            <div className="text-center" role="status">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-50">
                <CheckCircle2 className="h-9 w-9 text-green-700" />
              </div>
              <h2 className="text-xl font-bold text-green-700">This computer is enrolled</h2>
              <p className="mt-3 text-3xl font-bold tracking-tight text-slate-900">{enrolled.name}</p>
              {enrolled.labRoom && <p className="mt-1 text-sm text-slate-500">{enrolled.labRoom}</p>}
              <p className="mt-1 text-xs text-slate-400">{enrolled.deviceId}</p>
              <p className="mt-4 text-sm leading-relaxed text-slate-500">
                Setup is done for this PC. Students can now sign in here for their exam. Keep using
                this same browser on this computer.
              </p>
              <Link to="/student/login" className="exam-btn mt-6 block w-full text-center">
                Go to student sign in
              </Link>
            </div>
          )}

          {phase === 'error' && explanation && (
            <div role="alert">
              <div className="text-center">
                <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-red-200 bg-red-50">
                  <AlertTriangle className="h-7 w-7 text-red-600" />
                </div>
                <h2 className="text-lg font-bold text-slate-900">{explanation.title}</h2>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{explanation.what}</p>
              </div>
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">What to do</p>
                <p className="mt-1 text-sm leading-relaxed text-amber-900">{explanation.action}</p>
              </div>
              <label className="mt-5 block text-xs font-medium text-slate-500" htmlFor="enroll-code-retry">
                Enrollment code
              </label>
              <input
                id="enroll-code-retry"
                className="input-light mt-1 font-mono"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder="Paste the code for this PC"
                autoComplete="off"
              />
              <button
                onClick={() => void enroll(code)}
                className="exam-btn mt-4 flex w-full items-center justify-center gap-2"
              >
                <RefreshCw size={16} /> Retry enrollment
              </button>
              {existing && (
                <p className="mt-4 text-center text-xs text-slate-500">
                  This PC is still enrolled as{' '}
                  <span className="font-semibold text-slate-700">{existing.name}</span>.{' '}
                  <Link to="/student/login" className="font-medium text-brand-700 hover:text-brand-800">
                    Go to student sign in
                  </Link>
                </p>
              )}
            </div>
          )}

          {showForm && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void enroll(code);
              }}
            >
              {existing && confirmReenroll && (
                <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  This PC is already enrolled as{' '}
                  <span className="font-semibold">{existing.name}</span>
                  {existing.labRoom ? ` (${existing.labRoom})` : ''}. Enrolling again replaces that
                  identity with the new code’s computer.
                </div>
              )}
              <label className="block text-xs font-medium text-slate-500" htmlFor="enroll-code">
                Enrollment code for this PC
              </label>
              <div className="relative mt-1">
                <KeyRound className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="enroll-code"
                  className="input-light pl-10 font-mono"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder="Paste the one-time code"
                  autoComplete="off"
                  autoFocus={!code}
                />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                Normally you just open this PC’s enrollment link and this happens automatically. Use
                this box only if the admin gave you the code by hand. Open each link only on its own PC.
              </p>
              <button type="submit" className="exam-btn mt-4 w-full">
                {existing ? 'Re-enroll this computer' : 'Enroll this computer'}
              </button>
              {existing && (
                <button
                  type="button"
                  onClick={() => setConfirmReenroll(false)}
                  className="mt-3 w-full text-center text-xs text-slate-500 transition-colors hover:text-slate-800"
                >
                  Keep current enrollment ({existing.name})
                </button>
              )}
            </form>
          )}

          {phase === 'ready' && existing && !confirmReenroll && (
            <div className="text-center" role="status">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-green-50">
                <CheckCircle2 className="h-9 w-9 text-green-700" />
              </div>
              <h2 className="text-lg font-bold text-slate-900">Already enrolled</h2>
              <p className="mt-3 text-3xl font-bold tracking-tight text-slate-900">{existing.name}</p>
              {existing.labRoom && <p className="mt-1 text-sm text-slate-500">{existing.labRoom}</p>}
              <p className="mt-1 text-xs text-slate-400">{existing.deviceId}</p>
              <p className="mt-4 text-sm leading-relaxed text-slate-500">
                This computer is ready for exams. Nothing else to do here.
              </p>
              <Link to="/student/login" className="exam-btn mt-6 block w-full text-center">
                Go to student sign in
              </Link>
              <div className="mt-5 flex items-center justify-between border-t border-slate-200 pt-4 text-xs">
                <button
                  onClick={() => setConfirmReenroll(true)}
                  className="font-medium text-brand-700 transition-colors hover:text-brand-800"
                >
                  Re-enroll with a new code
                </button>
                <button
                  onClick={removeEnrollment}
                  className="text-slate-400 transition-colors hover:text-red-600"
                >
                  Remove enrollment
                </button>
              </div>
            </div>
          )}
        </motion.div>

        <p className="mt-6 text-center text-xs text-slate-400">
          Laboratory computers only · One enrollment link per PC
        </p>
      </div>
    </div>
  );
}
