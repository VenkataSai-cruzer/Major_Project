import { BadgeCheck, Clock, FileText, Hourglass, Lock, Maximize, Monitor, Play, ShieldCheck } from 'lucide-react';
import StudentAvatar from '../ui/StudentAvatar';
import { formatDuration, type LaunchState } from '../../lib/launch';

interface Props {
  state: LaunchState;
  fullscreen: boolean;
  starting: boolean;
  onEnterFullscreen: () => void;
  onStart: () => void;
}

/**
 * Full-window launch screen (NPTEL-style): student identity + exam details
 * after the teacher's Launch command. There is deliberately NO Start button
 * until the teacher presses Start; after Start it appears, and identity
 * approval / assigned-PC rules still gate it (server re-checks anyway).
 */
export default function LaunchScreen({ state, fullscreen, starting, onEnterFullscreen, onStart }: Props) {
  const { student, exam } = state;
  // Phase 5 strong lock: SEB exam opened in Chrome — clear screen, no Start.
  const sebBlocked = !!state.sebRequired && !state.sebVerified && !state.sebFallbackAllowed;
  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-slate-100 p-4" role="dialog" aria-label="Exam launch screen">
      <div className="mx-auto my-6 w-full max-w-2xl rounded-3xl bg-white p-6 shadow-xl sm:p-8">
        <div className="flex items-center justify-center gap-2 text-brand-700">
          <ShieldCheck size={20} />
          <p className="text-xs font-bold uppercase tracking-[0.2em]">SecureAssess · Exam room</p>
        </div>

        <div className="mt-6 flex flex-col items-center text-center">
          <StudentAvatar name={student.name} photoUrl={student.photoUrl} className="h-28 w-28 text-4xl" />
          <h1 className="mt-3 text-2xl font-bold text-slate-900">{student.name}</h1>
          <p className="text-sm text-slate-500">
            Registered number: <span className="font-semibold text-slate-800">{student.rollNo}</span>
          </p>
          {student.seatNo !== null && (
            <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-brand-50 px-4 py-1.5 text-base font-bold text-slate-900 ring-1 ring-brand-200">
              <Monitor size={16} className="text-brand-700" />
              Seat {student.seatNo}
              {student.deviceName ? ` · ${student.deviceName}` : ''}
              {student.labRoom ? ` · ${student.labRoom}` : ''}
            </p>
          )}
          {state.seatAssigned &&
            (state.identityApproved ? (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-green-200 bg-green-50 px-3 py-1 text-sm font-semibold text-green-800">
                <BadgeCheck size={15} /> Identity approved
              </p>
            ) : (
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">
                <Hourglass size={15} /> Waiting for invigilator identity check — show your ID card
              </p>
            ))}
          {state.onAssignedPc === false && (
            <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700">
              This is not your assigned computer. Go to your seat or ask the invigilator.
            </p>
          )}
        </div>

        <div className="mt-7 rounded-2xl border border-slate-200 bg-slate-50 p-5">
          <h2 className="text-lg font-bold text-slate-900">{exam.title}</h2>
          {exam.subject && exam.subject !== exam.title && (
            <p className="mt-0.5 text-sm font-medium text-slate-600">{exam.subject}</p>
          )}
          <div className="mt-4 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
              <Clock className="mx-auto text-brand-700" size={18} />
              <p className="mt-1 text-sm font-bold text-slate-900">{formatDuration(exam.durationSeconds)}</p>
              <p className="text-[11px] uppercase tracking-wide text-slate-500">Duration</p>
            </div>
            <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
              <FileText className="mx-auto text-brand-700" size={18} />
              <p className="mt-1 text-sm font-bold text-slate-900">{exam.questionCount} questions</p>
              <p className="text-[11px] uppercase tracking-wide text-slate-500">Questions</p>
            </div>
            <div className="rounded-xl bg-white p-3 ring-1 ring-slate-200">
              <ShieldCheck className="mx-auto text-brand-700" size={18} />
              <p className="mt-1 text-sm font-bold text-slate-900">{exam.totalMarks} marks</p>
              <p className="text-[11px] uppercase tracking-wide text-slate-500">Total marks</p>
            </div>
          </div>
          {exam.instructions && (
            <div className="mt-4 rounded-xl bg-white p-4 ring-1 ring-slate-200">
              <p className="text-sm font-semibold text-slate-900">Instructions</p>
              <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                {exam.instructions}
              </p>
            </div>
          )}
          <p className="mt-3 text-xs leading-relaxed text-slate-500">
            Do not switch windows or press exit keys. Every exit attempt is recorded and shown to
            your teacher. {exam.violationThreshold} warnings will put your exam under review.
          </p>
        </div>

        {sebBlocked ? (
          <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-center" role="alert">
            <p className="flex items-center justify-center gap-2 font-semibold text-amber-900">
              <Lock size={17} /> This exam needs Safe Exam Browser
            </p>
            <p className="mt-1 text-sm text-amber-800">
              It cannot be written in Chrome. Wait at your seat — when your teacher presses
              Launch, the exam window opens by itself. If it does not open, call the invigilator.
            </p>
          </div>
        ) : (
          <>
            {!fullscreen && (
              <button onClick={onEnterFullscreen} className="exam-btn mt-6 w-full text-base">
                <Maximize size={17} /> Click to enter exam window
              </button>
            )}

            {state.started ? (
          <button
            onClick={onStart}
            disabled={starting || !state.canStart}
            className="exam-btn mt-4 w-full text-base disabled:opacity-50"
          >
            <Play size={17} />
            {starting
              ? 'Starting…'
              : state.canStart
                ? 'Start Exam'
                : state.onAssignedPc === false
                  ? 'Wrong computer — ask the invigilator'
                  : 'Waiting for invigilator approval'}
          </button>
        ) : (
          <div className="mt-6 rounded-2xl border border-brand-200 bg-brand-50 px-5 py-4 text-center" role="status">
            <p className="flex items-center justify-center gap-2 font-semibold text-brand-900">
              <Hourglass size={17} /> Waiting for your teacher to start the exam
            </p>
            <p className="mt-1 text-sm text-brand-800/80">
              Stay on this screen. The Start button will appear here automatically.
            </p>
          </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
