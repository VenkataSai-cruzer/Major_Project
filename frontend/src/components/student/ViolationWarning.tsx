import { motion } from 'framer-motion';
import { AlertTriangle } from 'lucide-react';

interface Props {
  type: string;
  count: number;
  /** Warnings allowed before the session goes under review. */
  threshold?: number;
}

/**
 * Non-blocking proctoring warning.
 *
 * A single accidental tab switch must never end an attempt. The student sees
 * which warning this is, how many remain, and what triggered it; the session is
 * only escalated once the configured threshold is reached.
 */
export default function ViolationWarning({ type, count, threshold = 3 }: Props) {
  const final = count >= threshold;
  const label = type.replace(/_/g, ' ').toLowerCase();

  return (
    <motion.div
      initial={{ opacity: 0, y: -16 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -16 }}
      transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      role="alert"
      aria-live="polite"
      className="pointer-events-none fixed left-1/2 top-20 z-50 w-[min(92vw,34rem)] -translate-x-1/2"
    >
      <div
        className={`flex items-start gap-3 rounded-xl border-l-4 bg-white px-4 py-3 shadow-[0_16px_40px_-24px_rgba(15,23,42,0.45)] ${
          final ? 'border-l-red-600 ring-1 ring-red-200' : 'border-l-amber-500 ring-1 ring-amber-200'
        }`}
      >
        <AlertTriangle
          size={18}
          className={`mt-0.5 shrink-0 ${final ? 'text-red-600' : 'text-amber-600'}`}
        />
        <div className="min-w-0">
          <p className={`text-sm font-semibold ${final ? 'text-red-700' : 'text-amber-800'}`}>
            Warning {Math.min(count, threshold)} of {threshold}
            {final ? ' — session flagged for review' : ''}
          </p>
          <p className="mt-0.5 text-xs capitalize text-slate-600">{label} detected</p>
          <p className="mt-1 text-[11px] text-slate-500">
            {final
              ? 'Your invigilator has been notified. Stay on this window.'
              : 'This is recorded. Further warnings affect your result.'}
          </p>
        </div>
      </div>
    </motion.div>
  );
}
