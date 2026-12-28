import { Link } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check } from 'lucide-react';

export type ExamStep = 'prepare' | 'launch' | 'monitor' | 'results';

const STEPS: Array<{ id: ExamStep; n: number; label: string; hint: string; path: (id: string) => string }> = [
  { id: 'prepare', n: 1, label: 'Prepare', hint: 'Questions, students & seats', path: (id) => `/teacher/exam/${id}/prepare` },
  { id: 'launch', n: 2, label: 'Launch', hint: 'Open on student computers', path: (id) => `/teacher/exam/${id}/launch` },
  { id: 'monitor', n: 3, label: 'Monitor', hint: 'Watch students & warnings', path: (id) => `/teacher/exam/${id}/monitor` },
  { id: 'results', n: 4, label: 'Results', hint: 'Marks & certificates', path: (id) => `/teacher/exam/${id}/results` },
];

/** Ordered exam flow. Every step is its own page; this shows where you are. */
export default function ExamStepNav({ examId, current, examTitle }: {
  examId: string; current: ExamStep; examTitle?: string;
}) {
  const index = STEPS.findIndex((s) => s.id === current);
  const prev = STEPS[index - 1];
  const next = STEPS[index + 1];
  return (
    <div className="mb-6">
      <p className="mb-2 text-sm text-slate-600">
        <Link to="/teacher/exams" className="font-medium text-brand-700 hover:underline">Exams</Link>
        {examTitle ? <> <span aria-hidden>/</span> {examTitle}</> : null}
      </p>
      <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Exam steps">
        {STEPS.map((step) => {
          const state = step.id === current ? 'current' : step.n < STEPS[index].n ? 'done' : 'todo';
          return (
            <li key={step.id}>
              <Link to={step.path(examId)} aria-current={state === 'current' ? 'step' : undefined}
                className={`flex items-center gap-3 rounded-lg border px-3.5 py-3 transition-colors ${
                  state === 'current'
                    ? 'border-brand-700 bg-brand-700 text-white'
                    : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'}`}>
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  state === 'current' ? 'bg-white text-brand-800'
                    : state === 'done' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                  {state === 'done' ? <Check size={14} /> : step.n}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold leading-tight">{step.n} {step.label}</span>
                  <span className={`block truncate text-xs ${state === 'current' ? 'text-blue-100' : 'text-slate-500'}`}>{step.hint}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex items-center justify-between">
        {prev ? (
          <Link to={prev.path(examId)} className="btn-ghost text-sm"><ArrowLeft size={15} /> Back: {prev.label}</Link>
        ) : <span />}
        {next && (
          <Link to={next.path(examId)} className="btn-secondary text-sm py-2">Next: {next.label} <ArrowRight size={15} /></Link>
        )}
      </div>
    </div>
  );
}
