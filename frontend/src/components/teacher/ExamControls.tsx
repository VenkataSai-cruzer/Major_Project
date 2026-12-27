import { Play, Pause, Square, RotateCcw, Rocket } from 'lucide-react';

interface Props {
  examStatus: string;
  onControl: (action: string) => void;
  /** True while a control action awaits the server ack, or while offline. */
  disabled?: boolean;
  /** Teacher already pressed Launch (room open, exam not started). */
  launched?: boolean;
  /** Teacher already pressed Start. */
  started?: boolean;
}

export default function ExamControls({ examStatus, onControl, disabled = false, launched = false, started = false }: Props) {
  if (examStatus === 'none') {
    return (
      <button disabled className="flex items-center gap-2 bg-emerald-600/80 text-white px-4 py-2.5 rounded-xl text-sm font-semibold opacity-40">
        <Play size={14} /> Start Exam
      </button>
    );
  }
  if (examStatus === 'paused') {
    return (
      <div className="flex items-center gap-2">
        <button
          onClick={() => onControl('resume')}
          disabled={disabled}
          className="flex items-center gap-2 bg-emerald-600/80 hover:bg-emerald-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
        >
          <RotateCcw size={14} /> Resume
        </button>
        <button
          onClick={() => { if (confirm('Stop exam for ALL students?')) onControl('stop'); }}
          disabled={disabled}
          className="flex items-center gap-2 bg-red-600/80 hover:bg-red-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
        >
          <Square size={14} /> Stop
        </button>
      </div>
    );
  }
  if (examStatus === 'active' && started) {
    return (
      <div className="flex items-center gap-2">
        <button
          onClick={() => onControl('pause')}
          disabled={disabled}
          className="flex items-center gap-2 bg-amber-600/80 hover:bg-amber-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
        >
          <Pause size={14} /> Pause
        </button>
        <button
          onClick={() => { if (confirm('Stop exam for ALL students?')) onControl('stop'); }}
          disabled={disabled}
          className="flex items-center gap-2 bg-red-600/80 hover:bg-red-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
        >
          <Square size={14} /> Stop
        </button>
      </div>
    );
  }
  // Draft, or active but not started: Launch opens the room on every student
  // PC (identity screen, no Start button there); Start begins the exam.
  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => onControl('launch')}
        disabled={disabled}
        className="flex items-center gap-2 bg-indigo-600/90 hover:bg-indigo-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
        title="Open the exam room full-window on every student PC (identity + exam details, no Start until you press Start)"
      >
        <Rocket size={14} /> {launched ? 'Retry launch' : 'Launch exam'}
      </button>
      <button
        onClick={() => onControl('start')}
        disabled={disabled}
        className="flex items-center gap-2 bg-emerald-600/80 hover:bg-emerald-600 text-white px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40"
      >
        <Play size={14} /> Start Exam
      </button>
    </div>
  );
}
