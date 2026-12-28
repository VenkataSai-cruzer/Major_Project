import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { BookOpenCheck, Upload } from 'lucide-react';
import api, { getApiError } from '../../lib/api';
import { PageHeader } from '../../components/ui/AppShell';
import DifficultyBadge from '../../components/ui/DifficultyBadge';
import UploadPDFModal from '../../components/teacher/UploadPDFModal';
import { AnimatePresence } from 'framer-motion';

interface Exam { id?: string; _id?: string; title: string; status: string }
interface Question { id?: string; _id?: string; text: string; difficulty: 'easy' | 'medium' | 'hard'; topic?: string; points?: number }

/** Question Bank: pick an exam, see its questions, add more. Editing lives in Prepare. */
export default function QuestionBankPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showUpload, setShowUpload] = useState(false);

  const loadExams = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/exam');
      setExams(res.data);
      setError(null);
      if (res.data[0]) setExamId((prev) => prev || res.data[0]._id || res.data[0].id);
    } catch (e) {
      const { status, message } = getApiError(e);
      if (status !== 401 && status !== 403) { setError(message); toast.error(message); }
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void loadExams(); }, [loadExams]);

  const loadQuestions = useCallback(async () => {
    if (!examId) { setQuestions([]); return; }
    try {
      const res = await api.get(`/questions/${examId}`);
      setQuestions(res.data);
    } catch (e) {
      const { status, message } = getApiError(e);
      if (status !== 401 && status !== 403) toast.error(message);
    }
  }, [examId]);
  useEffect(() => { void loadQuestions(); }, [loadQuestions]);

  return (
    <main className="app-page">
      <PageHeader eyebrow="Teacher" title="Question Bank"
        description="Questions are kept with each exam. Choose an exam to see its questions, or add questions from a PDF."
        action={examId ? (
          <button onClick={() => setShowUpload(true)} className="btn-primary text-sm py-2">
            <Upload size={15} /> Questions from PDF
          </button>) : undefined} />
      {error ? (
        <div role="alert" className="card flex items-center justify-between gap-4 border-red-200 bg-red-50">
          <p className="text-sm text-red-700">Could not load exams: {error}</p>
          <button onClick={() => void loadExams()} className="btn-secondary text-sm py-2">Retry</button>
        </div>
      ) : loading ? (
        <div className="space-y-3" aria-label="Loading"><div className="skeleton h-12" /><div className="skeleton h-40" /></div>
      ) : exams.length === 0 ? (
        <div className="card py-14 text-center">
          <BookOpenCheck className="mx-auto mb-3 h-10 w-10 text-slate-300" />
          <p className="font-medium">No exams yet</p>
          <p className="mt-1 text-sm text-slate-600">Create an exam first, then add its questions here or in Prepare.</p>
          <Link to="/teacher/exams" className="btn-primary mt-4 text-sm py-2">Go to Exams</Link>
        </div>
      ) : (
        <>
          <div className="card mb-6 flex flex-wrap items-center gap-3 py-4">
            <label htmlFor="qb-exam" className="text-sm font-medium">Exam</label>
            <select id="qb-exam" className="input max-w-md flex-1" value={examId} onChange={(e) => setExamId(e.target.value)}>
              {exams.map((exam) => (
                <option key={exam._id || exam.id} value={exam._id || exam.id}>{exam.title} ({exam.status})</option>
              ))}
            </select>
            <Link to={`/teacher/exam/${examId}/prepare`} className="btn-secondary text-sm py-2">Edit in Prepare</Link>
            <span className="text-sm text-slate-600">{questions.length} questions</span>
          </div>
          {questions.length === 0 ? (
            <div className="card py-12 text-center text-slate-600">
              <p>No questions in this exam yet.</p>
              <Link to={`/teacher/exam/${examId}/prepare`} className="btn-primary mt-4 text-sm py-2">Add questions in Prepare</Link>
            </div>
          ) : (
            <div className="card p-0 overflow-hidden"><div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>#</th><th>Question</th><th>Topic</th><th>Level</th><th>Marks</th></tr></thead>
                <tbody>
                  {questions.map((q, i) => (
                    <tr key={q._id || q.id || i}>
                      <td>{i + 1}</td><td className="font-medium text-slate-900">{q.text}</td>
                      <td>{q.topic || '—'}</td><td><DifficultyBadge level={q.difficulty} /></td><td>{q.points ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div></div>
          )}
        </>
      )}
      <AnimatePresence>
        {showUpload && examId && (
          <UploadPDFModal examId={examId} onClose={() => { setShowUpload(false); void loadQuestions(); }} />
        )}
      </AnimatePresence>
    </main>
  );
}
