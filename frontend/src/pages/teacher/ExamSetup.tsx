import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Plus, Trash2, Users, Save, BookOpen,  } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError, getBlobApiError } from '../../lib/api';
import LockModeFields, { type LockMode } from '../../components/teacher/LockModeFields';
import DifficultyBadge from '../../components/ui/DifficultyBadge';
import ExamStepNav from '../../components/teacher/ExamStepNav';
import { PageHeader } from '../../components/ui/AppShell';
import UploadPDFModal from '../../components/teacher/UploadPDFModal';
import { AnimatePresence } from 'framer-motion';

interface Question {
  _id?: string;
  id?: string;
  text: string;
  options: string[];
  correctOption: number;
  difficulty: 'easy' | 'medium' | 'hard';
  topic: string;
  points: number;
}

const getQId = (q: Question) => q._id || q.id || '';

interface ExamMeta {
  title: string;
  status: string;
  instructions?: string;
  scheduledStartAt?: string | null;
  scheduledEndAt?: string | null;
  resultsPublished?: number;
  negativeMarking?: number;
  revealAnswers?: number;
  lockMode?: string;
  sebFallbackAllowed?: number;
}

/** ISO timestamp -> value accepted by <input type="datetime-local">. */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function ExamSetup() {
  const { examId } = useParams<{ examId: string }>();
  const navigate = useNavigate();
  const [exam, setExam] = useState<ExamMeta | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [settings, setSettings] = useState({ instructions: '', start: '', end: '', negativeMarking: '0', revealAnswers: false, lockMode: 'browser' as LockMode, sebFallbackAllowed: false });
  const [downloadingSeb, setDownloadingSeb] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [showUpload, setShowUpload] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [addingQuestion, setAddingQuestion] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [newQ, setNewQ] = useState({
    text: '', options: ['', '', '', ''], correctOption: 0,
    difficulty: 'easy' as 'easy' | 'medium' | 'hard', topic: '',
  });

  const load = useCallback(async () => {
    if (!examId) return;
    try {
      const [examRes, questionsRes] = await Promise.all([
        api.get(`/exam/${examId}`),
        api.get(`/questions/${examId}`),
      ]);
      setLoadError(null);
      setExam(examRes.data);
      setSettings({
        instructions: examRes.data.instructions ?? '',
        start: toLocalInput(examRes.data.scheduledStartAt),
        end: toLocalInput(examRes.data.scheduledEndAt),
        negativeMarking: String(examRes.data.negativeMarking ?? 0),
        revealAnswers: Number(examRes.data.revealAnswers) === 1,
        lockMode: examRes.data.lockMode === 'seb' ? 'seb' : 'browser',
        sebFallbackAllowed: Number(examRes.data.sebFallbackAllowed) === 1,
      });
      setQuestions(questionsRes.data);
    } catch (error) {
      // Was an unhandled rejection leaving "Loading..." + 0 questions forever.
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setLoadError(message);
        toast.error(message);
      }
    }
  }, [examId]);

  useEffect(() => { load(); }, [load]);

  const saveSettings = async () => {
    if (!examId) return;
    if (settings.start && settings.end && new Date(settings.end) <= new Date(settings.start)) {
      toast.error('The end time must be after the start time.');
      return;
    }

    setSavingSettings(true);
    try {
      const res = await api.patch(`/exam/${examId}/settings`, {
        instructions: settings.instructions,
        scheduledStartAt: settings.start ? new Date(settings.start).toISOString() : null,
        scheduledEndAt: settings.end ? new Date(settings.end).toISOString() : null,
        negativeMarking: Number(settings.negativeMarking),
        revealAnswers: settings.revealAnswers,
        lockMode: settings.lockMode,
        sebFallbackAllowed: settings.sebFallbackAllowed,
      });
      setExam((prev) => ({ ...(prev ?? { title: '', status: 'draft' }), ...res.data.exam }));
      toast.success('Examination schedule and instructions saved.');
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setSavingSettings(false);
    }
  };

  const downloadSebConfig = async () => {
    if (!examId || downloadingSeb) return;
    setDownloadingSeb(true);
    try {
      const res = await api.get(`/exam/${examId}/seb-config`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `secureassess-${examId}.seb`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success('SEB config downloaded. The Lab Agent normally fetches this automatically at launch.');
    } catch (error) {
      toast.error((await getBlobApiError(error)).message);
    } finally {
      setDownloadingSeb(false);
    }
  };

  const handleAddQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addingQuestion) return;
    setAddingQuestion(true);
    try {
      const res = await api.post('/questions', { ...newQ, examId });
      setQuestions((prev) => [...prev, res.data]);
      setNewQ({ text: '', options: ['', '', '', ''], correctOption: 0, difficulty: 'easy', topic: '' });
      setShowAddForm(false);
      toast.success('Question added');
    } catch (error) {
      toast.error(getApiError(error).message || 'Failed to add question');
    } finally {
      setAddingQuestion(false);
    }
  };

  const handleDelete = async (qid: string) => {
    if (!qid || deletingId) return;
    setDeletingId(qid);
    try {
      await api.delete(`/questions/${qid}`);
      setQuestions((prev) => prev.filter((q) => getQId(q) !== qid));
      toast.success('Question deleted');
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not delete the question');
    } finally {
      setDeletingId(null);
    }
  };

  const byDifficulty = (level: 'easy' | 'medium' | 'hard') =>
    questions.filter((q) => q.difficulty === level);

  return (
    <main className="app-page">
      <PageHeader eyebrow="1 Prepare" title={exam?.title || 'Loading...'}
        description={`${questions.length} questions total. Add questions, set instructions and timing, then add students & seats.`}
        action={(
          <div className="flex flex-wrap gap-2">
            <button onClick={() => setShowUpload(true)} className="btn-secondary text-sm py-2">Questions from PDF</button>
            <button onClick={() => navigate(`/teacher/exam/${examId}/prepare/students`)} className="btn-secondary text-sm py-2">
              <Users size={15} /> Students & seats
            </button>
            <button onClick={() => setShowAddForm(true)} className="btn-primary text-sm py-2">
              <Plus size={15} /> Add Question
            </button>
          </div>
        )} />
      {examId && <ExamStepNav examId={examId} current="prepare" examTitle={exam?.title} />}
      <div className="max-w-4xl">
        {loadError && (
          <div role="alert" className="card mb-6 flex items-center justify-between gap-4 border-red-200 bg-red-50">
            <p className="text-sm text-red-700">Could not load this examination: {loadError}</p>
            <button onClick={load} className="btn-secondary shrink-0 text-sm py-2">Retry</button>
          </div>
        )}
        <div className="card mb-8">
          <h2 className="font-semibold text-slate-900 mb-1">Schedule and instructions</h2>
          <p className="text-slate-600 text-xs mb-4">
            The server only accepts a start inside this window, and every session deadline is capped by the end time.
            Leave both empty to allow starting at any time and running for the full duration.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
            <div>
              <label className="text-xs text-slate-600 mb-1 block">Window opens</label>
              <input
                type="datetime-local"
                className="input"
                value={settings.start}
                onChange={(event) => setSettings({ ...settings, start: event.target.value })}
              />
            </div>
            <div>
              <label className="text-xs text-slate-600 mb-1 block">Window closes</label>
              <input
                type="datetime-local"
                className="input"
                value={settings.end}
                onChange={(event) => setSettings({ ...settings, end: event.target.value })}
              />
            </div>
          </div>

          <label className="text-xs text-slate-600 mb-1 block">Examination instructions</label>
          <textarea
            className="input resize-none h-28"
            placeholder="Rules, permitted items and what students should do before starting"
            value={settings.instructions}
            onChange={(event) => setSettings({ ...settings, instructions: event.target.value })}
          />

          <div className="mt-3 max-w-xs">
            <label className="text-xs text-slate-600 mb-1 block">Negative marking for wrong answers</label>
            <select
              className="input"
              value={settings.negativeMarking}
              onChange={(event) => setSettings({ ...settings, negativeMarking: event.target.value })}
            >
              <option value="0">Off — no penalty</option>
              <option value="0.25">25% of the question's points</option>
              <option value="0.33">33% of the question's points</option>
              <option value="0.5">50% of the question's points</option>
              <option value="1">100% of the question's points</option>
            </select>
            <p className="text-slate-500 text-xs mt-1">
              A wrong answer removes this fraction of that question's points. The session score never falls below zero.
            </p>
          </div>

          <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
            <input
              type="checkbox"
              className="mt-1"
              checked={settings.revealAnswers}
              onChange={(event) => setSettings({ ...settings, revealAnswers: event.target.checked })}
            />
            <span>
              Show correct answer after each question (practice mode)
              <span className="block text-xs text-slate-500">
                Off is recommended for graded exams: students see only that the answer was saved.
              </span>
            </span>
          </label>

          <div className="mt-4">
            <LockModeFields
              lockMode={settings.lockMode}
              sebFallbackAllowed={settings.sebFallbackAllowed}
              onChange={(lockMode, sebFallbackAllowed) =>
                setSettings({ ...settings, lockMode, sebFallbackAllowed })
              }
            />
            {settings.lockMode === 'seb' && (
              <button
                onClick={downloadSebConfig}
                disabled={downloadingSeb}
                className="btn-secondary mt-2 text-sm py-1.5 disabled:opacity-50"
              >
                {downloadingSeb ? 'Preparing…' : 'Download SEB config (.seb) for pilot PC'}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 mt-3">
            <p className="text-slate-500 text-xs">
              Instructions are shown to assigned students. Schedule values are interpreted in your browser timezone.
            </p>
            <button
              onClick={saveSettings}
              disabled={savingSettings}
              className="btn-primary text-sm py-2 flex items-center gap-2 disabled:opacity-50 whitespace-nowrap"
            >
              <Save size={14} /> {savingSettings ? 'Saving...' : 'Save settings'}
            </button>
          </div>
        </div>

        {(['easy', 'medium', 'hard'] as const).map((level) => (
          <div key={level} className="mb-8">
            <div className="flex items-center gap-3 mb-4">
              <DifficultyBadge level={level} size="lg" />
              <span className="text-slate-600 text-sm">{byDifficulty(level).length} questions</span>
            </div>
            <div className="space-y-3">
              {byDifficulty(level).map((q, i) => (
                <motion.div key={getQId(q) || i} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="card">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1">
                      <p className="font-medium text-slate-900 text-sm mb-3">
                        <span className="text-slate-500 mr-2">{i + 1}.</span>{q.text}
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        {q.options.map((opt, oi) => (
                          <div key={oi} className={`text-xs px-3 py-2 rounded-lg ${
                            oi === q.correctOption
                              ? 'bg-emerald-500/20 text-emerald-700 border border-emerald-500/30'
                              : 'bg-slate-50 text-slate-600'
                          }`}>
                            {['A', 'B', 'C', 'D'][oi]}. {opt}
                          </div>
                        ))}
                      </div>
                      <p className="text-slate-500 text-xs mt-2">Topic: {q.topic} · {q.points} pts</p>
                    </div>
                    <button
                      onClick={() => handleDelete(getQId(q))}
                      disabled={deletingId === getQId(q)}
                      title="Delete question"
                      className="text-slate-500 hover:text-red-700 transition-colors flex-shrink-0 disabled:opacity-40"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                </motion.div>
              ))}
              {byDifficulty(level).length === 0 && (
                <div className="card text-center py-6 text-slate-500 text-sm">No {level} questions yet</div>
              )}
            </div>
          </div>
        ))}
      </div>

      {showAddForm && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="modal-overlay"
          onClick={(e) => e.target === e.currentTarget && setShowAddForm(false)}
        >
          <motion.div initial={{ scale: 0.9 }} animate={{ scale: 1 }} className="card modal-panel max-w-2xl">
            <div className="flex items-center justify-between mb-6">
              <h2 className="font-bold text-lg flex items-center gap-2">
                <BookOpen size={18} className="text-brand-700" /> Add Question
              </h2>
              <button onClick={() => setShowAddForm(false)} className="text-slate-600 hover:text-slate-900">✕</button>
            </div>

            <form onSubmit={handleAddQuestion} className="space-y-4">
              <div>
                <label className="text-xs text-slate-600 mb-1 block">Question Text *</label>
                <textarea className="input resize-none h-24" value={newQ.text}
                  onChange={(e) => setNewQ({ ...newQ, text: e.target.value })} required />
              </div>

              {newQ.options.map((opt, i) => (
                <div key={i}>
                  <label className="text-xs text-slate-600 mb-1 block flex items-center gap-2">
                    Option {['A', 'B', 'C', 'D'][i]}
                    {i === newQ.correctOption && <span className="text-emerald-700 text-xs">✓ Correct</span>}
                  </label>
                  <div className="flex gap-2">
                    <input className="input flex-1" value={opt}
                      onChange={(e) => {
                        const opts = [...newQ.options];
                        opts[i] = e.target.value;
                        setNewQ({ ...newQ, options: opts });
                      }}
                      required />
                    <button
                      type="button"
                      onClick={() => setNewQ({ ...newQ, correctOption: i })}
                      className={`px-3 rounded-lg border text-xs font-semibold transition-all ${
                        i === newQ.correctOption
                          ? 'bg-emerald-600/30 border-emerald-500/50 text-emerald-700'
                          : 'border-slate-200 text-slate-500 hover:border-slate-300'
                      }`}
                    >
                      Correct
                    </button>
                  </div>
                </div>
              ))}

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">Difficulty</label>
                  <select className="input" value={newQ.difficulty}
                    onChange={(e) => setNewQ({ ...newQ, difficulty: e.target.value as 'easy' | 'medium' | 'hard' })}>
                    <option value="easy">Easy (10 pts)</option>
                    <option value="medium">Medium (20 pts)</option>
                    <option value="hard">Hard (30 pts)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-slate-600 mb-1 block">Topic</label>
                  <input className="input" value={newQ.topic}
                    onChange={(e) => setNewQ({ ...newQ, topic: e.target.value })
                    } placeholder="e.g. Networking" />
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowAddForm(false)} className="btn-secondary flex-1">Cancel</button>
                <button type="submit" className="btn-primary flex-1" disabled={addingQuestion}>
                  {addingQuestion ? 'Adding...' : 'Add Question'}
                </button>
              </div>
            </form>
          </motion.div>
        </motion.div>
      )}
      <AnimatePresence>
        {showUpload && examId && (
          <UploadPDFModal examId={examId} onClose={() => { setShowUpload(false); void load(); }} />
        )}
      </AnimatePresence>
    </main>
  );
}
