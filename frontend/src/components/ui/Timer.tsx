import { useEffect, useState } from 'react';
import { clsx } from 'clsx';
import { Clock } from 'lucide-react';

interface TimerProps {
  seconds: number;
  onExpire?: () => void;
  className?: string;
  /** 'dark' for the operations consoles, 'light' for the exam header. */
  tone?: 'dark' | 'light';
}

export default function Timer({ seconds, onExpire, className, tone = 'dark' }: TimerProps) {
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    setRemaining(seconds);
  }, [seconds]);

  useEffect(() => {
    if (remaining <= 0) {
      onExpire?.();
      return;
    }
    const interval = setInterval(() => setRemaining((r) => r - 1), 1000);
    return () => clearInterval(interval);
  }, [remaining, onExpire]);

  const h = Math.floor(remaining / 3600);
  const m = Math.floor((remaining % 3600) / 60);
  const s = remaining % 60;
  const isUrgent = remaining < 300; // last 5 min
  const isCritical = remaining < 60;

  const palette =
    tone === 'light'
      ? clsx(
          isCritical
            ? 'border-red-200 bg-red-50 text-red-700 animate-pulse'
            : isUrgent
              ? 'border-amber-200 bg-amber-50 text-amber-700'
              : 'border-slate-200 bg-slate-100 text-slate-900'
        )
      : clsx(
          isCritical
            ? 'text-red-700 border-red-500/50 bg-red-500/10 animate-pulse'
            : isUrgent
              ? 'text-amber-700 border-amber-500/50 bg-amber-500/10'
              : 'text-brand-700 border-brand-500/30 bg-brand-500/10'
        );

  return (
    <div
      className={clsx(
        'flex items-center gap-2 rounded-xl border px-3 py-1.5 font-mono text-base font-bold tabular-nums transition-all',
        palette,
        className
      )}
      aria-label="Time remaining"
    >
      <Clock size={16} className={isCritical ? 'animate-spin' : ''} />
      {h > 0 && <span>{String(h).padStart(2, '0')}:</span>}
      <span>
        {String(m).padStart(2, '0')}:{String(s).padStart(2, '0')}
      </span>
    </div>
  );
}
