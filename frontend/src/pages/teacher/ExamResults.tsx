import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import ExamStepNav from '../../components/teacher/ExamStepNav';
import {
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  Award,
  FileText,
  History,
  RefreshCw,
  Sparkles,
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
  percentage: number | null;
  grade: string | null;
  result: string;
  rank: number | null;
  wrongCount: number;
  skippedCount: number | null;
  section: string;
  classYear: string;
  certificateEligible: boolean;
  certificateSkipReason: string | null;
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
    passPercentage: number;
    resultsGeneratedAt: string | null;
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
    appeared: number;
    passed: number;
    failed: number;
    absent: number;
    passPercentage: number;
    averagePercentage: number;
    topper: { name: string; rollNo: string; score: number; percentage: number } | null;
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
  submitted: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30',
  under_review: 'bg-amber-500/15 text-amber-700 border-amber-500/30',
  disqualified: 'bg-red-500/15 text-red-700 border-red-500/30',
  active: 'bg-brand-500/15 text-brand-700 border-brand-500/30',
  not_started: 'bg-slate-100 text-slate-600 border-slate-200',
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
  const [generating, setGenerating] = useState(false);
  const [passPercentage, setPassPercentage] = useState('40');
  const [downloading, setDownloading] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!examId) return;
    setLoading(true);
    try {
      const [resultsRes, auditRes] = await Promise.all([
        api.get(`/exam/${examId}/results`),
        api.get(`/exam/${examId}/audit`),
      ]);
      setData(resultsRes.data);
      setPassPercentage(String(resultsRes.data.exam.passPercentage ?? 40));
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

  const downloadReport = async (path: string, filename: string, label = 'Report') => {
    if (!examId || downloading) return;
    setExporting(true);
    setDownloading(path);
    try {
      const res = await api.get(`/exam/${examId}/${path}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
      const included = res.headers?.['x-included-count'];
      const skipped = Number(res.headers?.['x-skipped-count'] || 0);
      toast.success(
        included
          ? `${label} downloaded: ${included} included${skipped ? `, ${skipped} skipped (see _skipped.txt in the ZIP)` : ''}.`
          : `${label} downloaded.`,
        { duration: skipped ? 7000 : 4000 }
      );
    } catch (error) {
      toast.error((await getBlobApiError(error)).message || 'Export failed.', { duration: 7000 });
    } finally {
      setExporting(false);
      setDownloading(null);
    }
  };

  const generateResults = async () => {
    if (!examId || generating) return;
    const value = Number(passPercentage);
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      toast.error('Pass percentage must be between 0 and 100.');
      return;
    }
    setGenerating(true);
    try {
      const res = await api.post(`/exam/${examId}/results/generate`, { passPercentage: value });
      toast.success(
        `Results generated: ${res.data.summary.passed} passed, ${res.data.summary.failed} failed, ${res.data.summary.absent} absent.`
      );
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setGenerating(false);
    }
  };

  const downloadCertificate = async (row: ResultRow) => {
    if (!row.sessionId || downloading) return;
    setDownloading(`cert-${row.studentId}`);
    try {
      const res = await api.get(`/certificate/${row.sessionId}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `certificate-${row.rollNo}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success(`Certificate downloaded for ${row.name}.`);
    } catch (error) {
      toast.error((await getBlobApiError(error)).message || 'Certificate download failed.', { duration: 7000 });
    } finally {
      setDownloading(null);
    }
  };

  const exportCsv = () => downloadReport('results/export', `results-${examId}.csv`);
  const exportAttendance = () => downloadReport('reports/attendance', `attendance-${examId}.csv`);
  const exportViolations = () => downloadReport('reports/violations', `violations-${examId}.csv`);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="app-header px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <BarChart3 className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">{data?.exam.title || 'Examination'}</h1>
          <span className="text-slate-500 text-sm">/ Results</span>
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
            onClick={() => downloadReport('results/pdf', `results-${examId}.pdf`, 'Results PDF')}
            disabled={!data || exporting}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <FileText size={15} /> {downloading === 'results/pdf' ? 'Preparing PDF...' : 'Results PDF'}
          </button>
          <button
            onClick={() => downloadReport('certificates.zip', `certificates-${examId}.zip`, 'Certificates ZIP')}
            disabled={!data || exporting}
            title={data?.exam.resultsPublished ? 'All certificates for this exam only, one PDF per student' : 'Publish results first'}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <Award size={15} /> {downloading === 'certificates.zip' ? 'Preparing ZIP...' : 'Certificates ZIP'}
          </button>
          <button
            onClick={() => downloadReport('results.zip', `results-${examId}.zip`, 'Results ZIP')}
            disabled={!data || exporting}
            title={data?.exam.resultsPublished ? 'All student marksheets for this exam only' : 'Publish results first'}
            className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
          >
            <Download size={15} /> {downloading === 'results.zip' ? 'Preparing ZIP...' : 'Results ZIP'}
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
            onClick={() => navigate(`/teacher/exam/${examId}/prepare`)}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <ArrowLeft size={15} /> Questions
          </button>
        </div>
      </header>

      <main className="app-page">
        {examId && <ExamStepNav examId={examId} current="results" examTitle={data?.exam?.title} />}
        {loading && !data ? (
          <p className="text-slate-500 text-sm py-16 text-center">Loading results...</p>
        ) : !data ? (
          <p className="text-red-700 text-sm py-16 text-center">Results could not be loaded.</p>
        ) : (
          <>
            <div className="card">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <p className="text-slate-600 text-xs uppercase tracking-wide">Result visibility</p>
                  <p className="text-slate-900 font-semibold mt-1 flex items-center gap-2">
                    {data.exam.resultsPublished ? (
                      <>
                        <CheckCircle2 size={16} className="text-emerald-700" /> Published to students
                      </>
                    ) : (
                      <>Not published — students cannot see these results</>
                    )}
                  </p>
                </div>
                <div className="text-sm text-slate-600">
                  Max marks: <span className="text-slate-900">{data.exam.maxMarks}</span> · Exam status:{' '}
                  <span className="text-slate-900 capitalize">{data.exam.status}</span>
                  {data.exam.negativeMarking > 0 && (
                    <span className="text-amber-700"> · Negative marking {Math.round(data.exam.negativeMarking * 100)}%</span>
                  )}
                </div>
              </div>
              {data.exam.scheduledEndAt && (
                <p className="text-slate-500 text-xs mt-3">
                  Window: {new Date(data.exam.scheduledStartAt || data.exam.scheduledEndAt).toLocaleString()} —{' '}
                  {new Date(data.exam.scheduledEndAt).toLocaleString()}
                </p>
              )}
              <div className="flex flex-wrap items-end gap-3 mt-4 pt-4 border-t border-slate-200">
                <label className="text-xs text-slate-600">
                  Pass percentage
                  <span className="flex items-center gap-1 mt-1">
                    <input
                      type="number" min={0} max={100} value={passPercentage}
                      onChange={(e) => setPassPercentage(e.target.value)}
                      className="w-20 rounded-lg bg-slate-50 border border-slate-200 px-2 py-1.5 text-sm text-slate-900"
                      aria-label="Pass percentage"
                    />
                    <span className="text-slate-600">%</span>
                  </span>
                </label>
                <button
                  onClick={generateResults}
                  disabled={generating}
                  className="btn-primary flex items-center gap-2 text-sm py-2 disabled:opacity-40"
                >
                  <Sparkles size={15} /> {generating ? 'Generating...' : 'Generate results'}
                </button>
                <p className="text-slate-500 text-xs">
                  {data.exam.resultsGeneratedAt
                    ? `Last generated ${new Date(data.exam.resultsGeneratedAt).toLocaleString()}. Safe to generate again after any change.`
                    : 'Computes rank, grade and pass/fail for this exam. Safe to generate again after any change.'}
                  {!data.exam.resultsPublished && ' Publish results to enable the certificates/results ZIP for this exam.'}
                </p>
              </div>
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
                { label: 'Passed', value: `${data.summary.passed} (${data.summary.passPercentage}%)` },
                { label: 'Topper', value: data.summary.topper ? data.summary.topper.name : '—' },
              ].map((stat) => (
                <div key={stat.label} className="card">
                  <p className="text-slate-600 text-xs">{stat.label}</p>
                  <p className="text-2xl font-bold text-slate-900 mt-1">{stat.value}</p>
                </div>
              ))}
            </div>

            <div className="card p-0 overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                  <Users size={16} className="text-brand-700" /> Candidate results
                </h2>
                <span className="text-slate-500 text-sm">
                  {data.summary.withViolations} with violation{data.summary.withViolations === 1 ? '' : 's'}
                </span>
              </div>

              {data.results.length === 0 ? (
                <p className="text-slate-500 text-sm py-10 text-center">No candidates assigned to this examination.</p>
              ) : (
                <div className="table-wrap">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-600 text-xs uppercase tracking-wider">
                      <tr>
                        <th className="text-left px-4 py-3">Rank</th>
                        <th className="text-left px-4 py-3">Candidate</th>
                        <th className="text-left px-4 py-3">State</th>
                        <th className="text-left px-4 py-3">Score</th>
                        <th className="text-left px-4 py-3">% / Grade</th>
                        <th className="text-left px-4 py-3">Result</th>
                        <th className="text-left px-4 py-3">Answered</th>
                        <th className="text-left px-4 py-3">Violations</th>
                        <th className="text-left px-4 py-3">Downloads</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.results.map((row) => (
                        <tr key={row.studentId} className="border-t border-slate-200">
                          <td className="px-4 py-3 text-slate-900 font-semibold">{row.rank ?? '—'}</td>
                          <td className="px-4 py-3">
                            <p className="text-slate-900 font-medium">{row.name}</p>
                            <p className="text-slate-600 text-xs">
                              {row.rollNo}
                              {row.section ? ` · ${row.section}` : ''}
                              {row.department ? ` · ${row.department}` : ''}
                            </p>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full border text-xs capitalize ${
                                STATUS_STYLES[row.sessionStatus] ?? STATUS_STYLES.not_started
                              }`}
                            >
                              {statusLabel(row.sessionStatus)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-slate-900">
                            {row.percentage === null ? '—' : `${row.score} / ${data.exam.maxMarks}`}
                          </td>
                          <td className="px-4 py-3 text-slate-700">
                            {row.percentage === null ? '—' : `${row.percentage}% · ${row.grade}`}
                          </td>
                          <td className={`px-4 py-3 font-medium ${
                            row.result === 'Pass' ? 'text-emerald-700'
                            : row.result === 'Fail' || row.result === 'Disqualified' ? 'text-red-700'
                            : 'text-slate-600'
                          }`}>
                            {row.result}
                          </td>
                          <td className="px-4 py-3 text-slate-700">
                            {row.answeredCount}
                            {row.answeredCount > 0 ? ` (${row.correctCount} correct)` : ''}
                          </td>
                          <td className={`px-4 py-3 ${row.violationCount > 0 ? 'text-amber-700' : 'text-slate-600'}`}>
                            {row.violationCount}
                          </td>
                          <td className="px-4 py-3">
                            <span className="flex gap-2">
                              <button
                                onClick={() => downloadReport(
                                  `results/student/${row.studentId}/pdf`,
                                  `result-${row.rollNo}.pdf`, 'Result PDF')}
                                disabled={!row.sessionId || downloading !== null}
                                title={row.sessionId ? 'Download this student result PDF' : 'No attempt yet'}
                                className="text-xs text-brand-700 hover:text-brand-700 disabled:opacity-30 flex items-center gap-1"
                              >
                                <FileText size={13} />
                                {downloading === `results/student/${row.studentId}/pdf` ? '...' : 'Result'}
                              </button>
                              <button
                                onClick={() => downloadCertificate(row)}
                                disabled={!row.certificateEligible || downloading !== null}
                                title={row.certificateEligible
                                  ? 'Download this student certificate'
                                  : row.certificateSkipReason || 'Not eligible'}
                                className="text-xs text-amber-700 hover:text-amber-800 disabled:opacity-30 flex items-center gap-1"
                              >
                                <Award size={13} />
                                {downloading === `cert-${row.studentId}` ? '...' : 'Certificate'}
                              </button>
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="card">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2 mb-1">
                <History size={16} className="text-brand-700" /> Examination activity
              </h2>
              <p className="text-slate-500 text-xs mb-4">
                Lifecycle events for this examination. The audit log is append-only and never records secrets.
              </p>

              {events.length === 0 ? (
                <p className="text-slate-500 text-sm py-6 text-center">No lifecycle events recorded yet.</p>
              ) : (
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-200">
                  {events.map((event) => (
                    <div key={event.id} className="py-2 flex items-start gap-3 text-xs">
                      <span className="text-slate-500 w-36 shrink-0">{event.createdAt}</span>
                      <span className="text-brand-700 font-mono w-52 shrink-0">{event.eventType}</span>
                      <span className="text-slate-600 w-20 shrink-0">{event.actorRole ?? 'system'}</span>
                      <span className="text-slate-500 truncate flex-1">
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
