import { motion } from 'framer-motion';
import { Monitor, AlertTriangle, CheckCircle, XCircle, Send, ArrowRightLeft } from 'lucide-react';
import DifficultyBadge from '../ui/DifficultyBadge';
import { clsx } from 'clsx';

interface StudentState {
  userId: string;
  systemNo: number;
  name: string;
  rollNo: string;
  currentLevel: 'easy' | 'medium' | 'hard';
  score: number;
  questionsAnswered: number;
  violationCount: number;
  status: string;
  connected: boolean;
}

interface Props {
  student: StudentState;
  onForceSubmit: () => void;
  onRelease?: () => void;
  /** Approve moving this student's session to a spare lab PC (PC failed). */
  onApproveTransfer?: () => void;
  /** True while the transfer approval for this student is in flight. */
  transferPending?: boolean;
  /** True while this student's release/force-submit/transfer is in flight. */
  disabled?: boolean;
}

const STATUS_COLORS: Record<string, string> = {
  active: 'border-emerald-500/40 bg-emerald-500/5',
  under_review: 'border-amber-500/40 bg-amber-500/5',
  disqualified: 'border-red-500/40 bg-red-500/5',
  submitted: 'border-brand-500/40 bg-brand-500/5',
  pending: 'border-slate-200',
};

export default function StudentCard({
  student,
  onForceSubmit,
  onRelease,
  onApproveTransfer,
  transferPending = false,
  disabled = false,
}: Props) {
  const violationColor =
    student.violationCount === 0 ? 'text-emerald-700' :
    student.violationCount <= 2 ? 'text-amber-700' : 'text-red-700';

  const violationBg =
    student.violationCount === 0 ? 'bg-emerald-500/10 border-emerald-500/30' :
    student.violationCount <= 2 ? 'bg-amber-500/10 border-amber-500/30' : 'bg-red-500/10 border-red-500/30';

  const statusBorder = STATUS_COLORS[student.status] || 'border-slate-200';

  return (
    <motion.div
      whileHover={{ scale: 1.02 }}
      className={clsx(
        'rounded-2xl border p-4 transition-all duration-300 relative overflow-hidden',
        statusBorder,
        !student.connected && 'opacity-50'
      )}
    >
      {/* Status dot */}
      <div className={clsx(
        'absolute top-3 right-3 w-2.5 h-2.5 rounded-full',
        student.connected ? 'bg-emerald-400 shadow-sm shadow-emerald-400/50' : 'bg-slate-600'
      )} />

      {/* Header */}
      <div className="flex items-start gap-3 mb-4">
        <div className="w-10 h-10 rounded-xl bg-brand-600/20 flex items-center justify-center flex-shrink-0">
          <Monitor size={18} className="text-brand-700" />
        </div>
        <div className="min-w-0">
          <p className="font-bold text-slate-900 text-sm truncate">{student.name}</p>
          <p className="text-slate-600 text-xs">{student.rollNo} · Sys {student.systemNo}</p>
        </div>
      </div>

      {/* Level badge */}
      <div className="mb-3">
        <DifficultyBadge level={student.currentLevel} />
      </div>

      {/* Score + Questions */}
      <div className="grid grid-cols-2 gap-2 mb-3">
        <div className="bg-slate-50 rounded-lg p-2 text-center">
          <p className="text-slate-900 font-bold text-lg">{student.score}</p>
          <p className="text-slate-600 text-xs">Score</p>
        </div>
        <div className="bg-slate-50 rounded-lg p-2 text-center">
          <p className="text-slate-900 font-bold text-lg">{student.questionsAnswered}</p>
          <p className="text-slate-600 text-xs">Answered</p>
        </div>
      </div>

      {/* Violation badge */}
      <div className={clsx('flex items-center justify-between rounded-lg border px-3 py-2 mb-3', violationBg)}>
        <div className="flex items-center gap-1.5">
          {student.violationCount === 0 ? (
            <CheckCircle size={13} className="text-emerald-700" />
          ) : (
            <AlertTriangle size={13} className={violationColor} />
          )}
          <span className={clsx('text-xs font-semibold', violationColor)}>
            {student.violationCount} violation{student.violationCount !== 1 ? 's' : ''}
          </span>
        </div>
        {student.status === 'under_review' && (
          <span className="text-amber-700 text-xs font-bold">REVIEW</span>
        )}
      </div>

      {/* Status + Force Submit */}
      <div className="flex items-center justify-between">
        <span className={clsx('text-xs px-2 py-0.5 rounded-full font-medium capitalize', {
          'text-emerald-700 bg-emerald-500/10': student.status === 'active',
          'text-amber-700 bg-amber-500/10': student.status === 'under_review',
          'text-red-700 bg-red-500/10': student.status === 'disqualified',
          'text-brand-700 bg-brand-500/10': student.status === 'submitted',
          'text-slate-600 bg-slate-50': student.status === 'pending',
        })}>
          {student.status}
        </span>
        {student.status === 'under_review' && onRelease && (
          <button
            onClick={(e) => { e.stopPropagation(); onRelease(); }}
            disabled={disabled}
            className="flex items-center gap-1 text-xs text-amber-700 hover:text-amber-700 transition-colors disabled:opacity-40"
            title="Release under-review session"
          >
            Release
          </button>
        )}
        {student.status === 'active' && (
          <button
            onClick={(e) => { e.stopPropagation(); onForceSubmit(); }}
            disabled={disabled}
            className="flex items-center gap-1 text-xs text-slate-600 hover:text-red-700 transition-colors disabled:opacity-40"
            title="Force Submit"
          >
            <Send size={12} /> Submit
          </button>
        )}
      </div>

      {/* PC failed mid-exam: let the student resume on a spare lab PC.
          Saved answers stay on the server; only the bound computer changes. */}
      {(student.status === 'active' || student.status === 'under_review') && onApproveTransfer && (
        <button
          onClick={(e) => { e.stopPropagation(); onApproveTransfer(); }}
          disabled={disabled || transferPending}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border border-brand-500/30 bg-brand-500/10 px-3 py-2 text-xs font-medium text-brand-700 transition-colors hover:bg-brand-500/20 hover:text-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
          title="Allow this student to resume on a different lab computer"
        >
          <ArrowRightLeft size={13} />
          {transferPending ? 'Approving transfer…' : 'Approve PC transfer'}
        </button>
      )}
    </motion.div>
  );
}
