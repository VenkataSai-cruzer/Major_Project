import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  History,
  RefreshCw,
  Users,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError, getBlobApiError } from '../../lib/api';

interface ResultRow {
  studentId: string;
  name: string;
  rollNo: string;
  systemNo: number;
  department: string;
  assignedAt: string | null;
  sessionId: string | null;
  sessionStatus: string;
  score: number;
  answeredCount: number;
  correctCount: number;
  accuracy: number;
  violationCount: number;
  startedAt: string | null;
  endedAt: string | null;
  certificateCode: string | null;
}

interface ResultsPayload {
  exam: {
    id: string;
    title: string;
    status: string;
    resultsPublished: boolean;
    scheduledStartAt: string | null;
    scheduledEndAt: string | null;
    maxMarks: number;
    negativeMarking: number;
  };
  summary: {
    assigned: number;
    notStarted: number;
    inProgress: number;
    submitted: number;
    underReview: number;
    disqualified: number;
    withViolations: number;
    averageScore: number;
    highestScore: number;
  };
  results: ResultRow[];
}

interface AuditEvent {
  id: string;
  eventType: string;
  actorRole: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}

const STATUS_STYLES: Record<string, string> = {
  submitted: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  under_review: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  disqualified: 'bg-red-500/15 text-red-400 border-red-500/30',
  active: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  not_started: 'bg-white/10 text-white/50 border-white/20',
};

const statusLabel = (status: string) => status.replace(/_/g, ' ');

export default function ExamResults() {
  const { examId } = useParams<{ examId: string }>();
  const navigate = useNavigate();

  const [data, setData] = useState<ResultsPayload | null>(null);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    if (!examId) return;
    setLoading(true);
    try {
      const [resultsRes, auditRes] = await Promise.all([
        api.get(`/exam/${examId}/results`),
        api.get(`/exam/${examId}/audit`),
      ]);
      setData(resultsRes.data);
      setEvents(auditRes.data.events);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load results.');
    } finally {
      setLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    load();
  }, [load]);

  const togglePublish = async () => {
    if (!examId || !data) return;
    const next = !data.exam.resultsPublished;
    if (!window.confirm(next ? 'Publish results to students?' : 'Hide results from students?')) return;

    setPublishing(true);
    try {
      await api.patch(`/exam/${examId}/results/publish`, { published: next });
      toast.success(next ? 'Results published.' : 'Results hidden.');
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setPublishing(false);
    }
  };

  const downloadReport = async (path: string, filename: string) => {
    if (!examId) return;
    setExporting(true);
    try {
      const res = await api.get(`/exam/${examId}/${path}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
      toast.success('Report downloaded.');
    } catch (error) {
      toast.error((await getBlobApiError(error)).message || 'Export failed.');
    } finally {
      setExporting(false);
    }
  };

  const exportCsv = () => downloadReport('results/export', `results-${examId}.csv`);
  const exportAttendance = () => downloadReport('reports/attendance', `attendance-${examId}.csv`);
  const exportViolations = () => downloadReport('reports/violations', `violations-${examId}.csv`);

  return (
    <div className="min-h-screen bg-navy-950 flex flex-col">
      <header className="border-b border-navy-800/50 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <BarChart3 className="w-7 h-7 text-indigo-400" />
          <h1 className="text-xl font-bold text-white">{data?.exam.title || 'Examination'}</h1>
          <span className="text-white/30 text-sm">/ Results</span>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={togglePublish}
            disabled={!data || publishing}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            {data?.exam.resultsPublished ? <EyeOff size={15} /> : <Eye size={15} />}
            {data?.exam.resultsPublished ? 'Hide from students' : 'Publish results'}
          </button>
          <button
            onClick={exportCsv}
            disabled={!data || exporting}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <Download size={15} /> {exporting ? 'Exporting...' : 'Results CSV'}
          </button>
          <button
            onClick={exportAttendance}
            disabled={!data || exporting}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <Download size={15} /> Attendance
          </button>
          <button
            onClick={exportViolations}
            disabled={!data || exporting}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <Download size={15} /> Violations
          </button>
          <button
            onClick={load}
            disabled={loading}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          <button
            onClick={() => navigate(`/teacher/exam/${examId}`)}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <ArrowLeft size={15} /> Questions
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        {loading && !data ? (
          <p className="text-white/30 text-sm py-16 text-center">Loading results...</p>
        ) : !data ? (
          <p className="text-red-400 text-sm py-16 text-center">Results could not be loaded.</p>
        ) : (
          <>
            <div className="card">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <p className="text-white/40 text-xs uppercase tracking-wide">Result visibility</p>
                  <p className="text-white font-semibold mt-1 flex items-center gap-2">
                    {data.exam.resultsPublished ? (
                      <>
                        <CheckCircle2 size={16} className="text-emerald-400" /> Published to students
                      </>
                    ) : (
                      <>Not published — students cannot see these results</>
                    )}
                  </p>
                </div>
                <div className="text-sm text-white/50">
                  Max marks: <span className="text-white">{data.exam.maxMarks}</span> · Exam status:{' '}
                  <span className="text-white capitalize">{data.exam.status}</span>
                  {data.exam.negativeMarking > 0 && (
                    <span className="text-amber-300"> · Negative marking {Math.round(data.exam.negativeMarking * 100)}%</span>
                  )}
                </div>
              </div>
              {data.exam.scheduledEndAt && (
                <p className="text-white/30 text-xs mt-3">
                  Window: {new Date(data.exam.scheduledStartAt || data.exam.scheduledEndAt).toLocaleString()} —{' '}
                  {new Date(data.exam.scheduledEndAt).toLocaleString()}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Assigned', value: data.summary.assigned },
                { label: 'Submitted', value: data.summary.submitted },
                { label: 'Not started', value: data.summary.notStarted },
                { label: 'In progress', value: data.summary.inProgress },
                { label: 'Under review', value: data.summary.underReview },
                { label: 'Disqualified', value: data.summary.disqualified },
                { label: 'Average score', value: data.summary.averageScore },
                { label: 'Highest score', value: data.summary.highestScore },
              ].map((stat) => (
                <div key={stat.label} className="card">
                  <p className="text-white/40 text-xs">{stat.label}</p>
                  <p className="text-2xl font-bold text-white mt-1">{stat.value}</p>
                </div>
              ))}
            </div>

            <div className="card p-0 overflow-hidden">
              <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
                <h2 className="font-semibold text-white flex items-center gap-2">
                  <Users size={16} className="text-indigo-400" /> Candidate results
                </h2>
                <span className="text-white/30 text-sm">
                  {data.summary.withViolations} with violation{data.summary.withViolations === 1 ? '' : 's'}
                </span>
              </div>

              {data.results.length === 0 ? (
                <p className="text-white/30 text-sm py-10 text-center">No candidates assigned to this examination.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-white/5 text-white/40 text-xs uppercase tracking-wider">
                      <tr>
                        <th className="text-left px-6 py-3">Candidate</th>
                        <th className="text-left px-6 py-3">System</th>
                        <th className="text-left px-6 py-3">State</th>
                        <th className="text-left px-6 py-3">Score</th>
                        <th className="text-left px-6 py-3">Answered</th>
                        <th className="text-left px-6 py-3">Accuracy</th>
                        <th className="text-left px-6 py-3">Violations</th>
                        <th className="text-left px-6 py-3">Ended</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.results.map((row) => (
                        <tr key={row.studentId} className="border-t border-white/5">
                          <td className="px-6 py-3">
                            <p className="text-white font-medium">{row.name}</p>
                            <p className="text-white/40 text-xs">
                              {row.rollNo}
                              {row.department ? ` · ${row.department}` : ''}
                            </p>
                          </td>
                          <td className="px-6 py-3 text-white/60">{row.systemNo || '—'}</td>
                          <td className="px-6 py-3">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full border text-xs capitalize ${
                                STATUS_STYLES[row.sessionStatus] ?? STATUS_STYLES.not_started
                              }`}
                            >
                              {statusLabel(row.sessionStatus)}
                            </span>
                          </td>
                          <td className="px-6 py-3 text-white">
                            {row.sessionStatus === 'not_started' ? '—' : `${row.score} / ${data.exam.maxMarks}`}
                          </td>
                          <td className="px-6 py-3 text-white/60">
                            {row.answeredCount}
                            {row.answeredCount > 0 ? ` (${row.correctCount} correct)` : ''}
                          </td>
                          <td className="px-6 py-3 text-white/60">
                            {row.answeredCount > 0 ? `${row.accuracy}%` : '—'}
                          </td>
                          <td className={`px-6 py-3 ${row.violationCount > 0 ? 'text-amber-300' : 'text-white/40'}`}>
                            {row.violationCount}
                          </td>
                          <td className="px-6 py-3 text-white/40 text-xs">{row.endedAt || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="card">
              <h2 className="font-semibold text-white flex items-center gap-2 mb-1">
                <History size={16} className="text-indigo-400" /> Examination activity
              </h2>
              <p className="text-white/30 text-xs mb-4">
                Lifecycle events for this examination. The audit log is append-only and never records secrets.
              </p>

              {events.length === 0 ? (
                <p className="text-white/30 text-sm py-6 text-center">No lifecycle events recorded yet.</p>
              ) : (
                <div className="max-h-80 overflow-y-auto divide-y divide-white/5">
                  {events.map((event) => (
                    <div key={event.id} className="py-2 flex items-start gap-3 text-xs">
                      <span className="text-white/30 w-36 shrink-0">{event.createdAt}</span>
                      <span className="text-indigo-300 font-mono w-52 shrink-0">{event.eventType}</span>
                      <span className="text-white/40 w-20 shrink-0">{event.actorRole ?? 'system'}</span>
                      <span className="text-white/30 truncate flex-1">
                        {Object.entries(event.metadata || {})
                          .filter(([key]) => key !== 'examId')
                          .map(([key, value]) => `${key}=${String(value)}`)
                          .join(' · ') || '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
