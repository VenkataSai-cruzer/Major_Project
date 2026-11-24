import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  RefreshCw,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';

interface AssignedCandidate {
  assignmentId: string;
  assignedAt: string;
  assignedBy: string | null;
  studentId: string;
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  status: string;
  sessionId: string | null;
  sessionStatus: string | null;
}

interface AvailableCandidate {
  id: string;
  name: string;
  rollNo: string;
  email: string | null;
  department: string;
  systemNo: number;
  status: string;
}

interface CandidatePayload {
  examId: string;
  examTitle: string;
  examStatus: string;
  assignedTeacher: { id: string; name: string; rollNo: string } | null;
  canStart: boolean;
  assigned: AssignedCandidate[];
  available: AvailableCandidate[];
  departments: Array<{ department: string; count: number }>;
  summary: { assigned: number; available: number; started: number };
}

export default function ExamCandidates() {
  const { examId } = useParams<{ examId: string }>();
  const navigate = useNavigate();

  const [data, setData] = useState<CandidatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [department, setDepartment] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async () => {
    if (!examId) return;
    setLoading(true);
    try {
      const res = await api.get(`/exam/${examId}/candidates`);
      setData(res.data);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) toast.error(status ? message : 'Cannot load candidates.');
    } finally {
      setLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    load();
  }, [load]);

  const available = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    if (!term) return data.available;
    return data.available.filter((candidate) =>
      [candidate.name, candidate.rollNo, candidate.email ?? '', candidate.department ?? '']
        .join(' ')
        .toLowerCase()
        .includes(term)
    );
  }, [data, search]);

  const toggle = (studentId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId);
      else next.add(studentId);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const candidate of available) next.add(candidate.id);
      return next;
    });
  };

  const assignSelected = async () => {
    if (!examId || selected.size === 0) return;
    setBusy(true);
    try {
      const res = await api.post(`/exam/${examId}/candidates`, { studentIds: Array.from(selected) });
      toast.success(
        res.data.added > 0
          ? `${res.data.added} candidate${res.data.added === 1 ? '' : 's'} assigned.`
          : 'Those candidates were already assigned.'
      );
      setSelected(new Set());
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBusy(false);
    }
  };

  const assignDepartment = async () => {
    if (!examId || !department) return;
    setBatchBusy(true);
    try {
      const res = await api.post(`/exam/${examId}/candidates/batch`, { department });
      toast.success(
        res.data.added > 0
          ? `${res.data.added} ${department} student${res.data.added === 1 ? '' : 's'} assigned.`
          : `Every active ${department} student is already assigned.`
      );
      setDepartment('');
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setBatchBusy(false);
    }
  };

  const removeCandidate = async (candidate: AssignedCandidate) => {
    if (!examId) return;
    const message = candidate.sessionId
      ? `Remove ${candidate.name} from this examination? Their session (${candidate.sessionStatus}) is kept, but any further start or resume will be refused.`
      : `Remove ${candidate.name} from this examination? They will not be able to start it unless assigned again.`;
    if (!window.confirm(message)) return;

    setRemovingId(candidate.studentId);
    try {
      await api.delete(`/exam/${examId}/candidates/${candidate.studentId}`);
      toast.success(`${candidate.name} removed.`);
      await load();
    } catch (error) {
      toast.error(getApiError(error).message);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="min-h-screen bg-navy-950 flex flex-col">
      <header className="border-b border-navy-800/50 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <Users className="w-7 h-7 text-indigo-400" />
          <h1 className="text-xl font-bold text-white">{data?.examTitle || 'Examination'}</h1>
          <span className="text-white/30 text-sm">/ Candidates</span>
        </div>
        <div className="flex items-center gap-3">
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
          <button onClick={() => navigate('/teacher')} className="btn-secondary text-sm py-2">
            Dashboard
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto p-6 space-y-6">
        {loading && !data ? (
          <p className="text-white/30 text-sm py-16 text-center">Loading candidates...</p>
        ) : !data ? (
          <p className="text-red-400 text-sm py-16 text-center">Candidates could not be loaded.</p>
        ) : (
          <>
            {!data.canStart && (
              <div className="card border-amber-500/30 bg-amber-500/5">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-amber-200">No assigned teacher</p>
                    <p className="text-white/50 text-sm mt-1">
                      Students cannot start this examination until it has an assigned teacher. An administrator must
                      assign one; the student start gate rejects every candidate otherwise.
                    </p>
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: 'Assigned', value: data.summary.assigned },
                { label: 'Assignable', value: data.summary.available },
                { label: 'Sessions started', value: data.summary.started },
                { label: 'Exam status', value: data.examStatus },
              ].map((stat) => (
                <div key={stat.label} className="card">
                  <p className="text-white/40 text-xs">{stat.label}</p>
                  <p className="text-2xl font-bold text-white mt-1 capitalize">{stat.value}</p>
                </div>
              ))}
            </div>

            <div className="card p-0 overflow-hidden">
              <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
                <div>
                  <h2 className="font-semibold text-white">Assigned candidates</h2>
                  <p className="text-white/40 text-xs mt-1">
                    Only assigned active students can start this examination. Assigned teacher:{' '}
                    {data.assignedTeacher ? `${data.assignedTeacher.name} (${data.assignedTeacher.rollNo})` : 'none'}
                  </p>
                </div>
              </div>

              {data.assigned.length === 0 ? (
                <p className="text-white/30 text-sm py-10 text-center">No candidates assigned yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-white/5 text-white/40 text-xs uppercase tracking-wider">
                      <tr>
                        <th className="text-left px-6 py-3">Candidate</th>
                        <th className="text-left px-6 py-3">System</th>
                        <th className="text-left px-6 py-3">Account</th>
                        <th className="text-left px-6 py-3">Session</th>
                        <th className="text-left px-6 py-3">Assigned</th>
                        <th className="text-right px-6 py-3">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.assigned.map((candidate) => (
                        <tr key={candidate.assignmentId} className="border-t border-white/5">
                          <td className="px-6 py-3">
                            <p className="text-white font-medium">{candidate.name}</p>
                            <p className="text-white/40 text-xs">
                              {candidate.rollNo}
                              {candidate.department ? ` · ${candidate.department}` : ''}
                            </p>
                          </td>
                          <td className="px-6 py-3 text-white/60">{candidate.systemNo || '—'}</td>
                          <td className="px-6 py-3 text-white/60 capitalize">{candidate.status}</td>
                          <td className="px-6 py-3 text-white/50 text-xs capitalize">
                            {candidate.sessionStatus ?? 'Not started'}
                          </td>
                          <td className="px-6 py-3 text-white/40 text-xs">{candidate.assignedAt}</td>
                          <td className="px-6 py-3 text-right">
                            <button
                              onClick={() => removeCandidate(candidate)}
                              disabled={removingId === candidate.studentId}
                              className="text-red-300 hover:text-red-200 text-xs inline-flex items-center gap-1 disabled:opacity-40"
                            >
                              <UserMinus size={13} />
                              {removingId === candidate.studentId ? 'Removing...' : 'Remove'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
              <div className="xl:col-span-2 card p-0 overflow-hidden">
                <div className="px-6 py-4 border-b border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <h2 className="font-semibold text-white">Available students</h2>
                  <div className="flex items-center gap-2">
                    <input
                      className="input py-2 text-sm"
                      placeholder="Search name, roll no, department"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                    />
                    <button onClick={selectAllVisible} className="btn-secondary text-xs py-2 whitespace-nowrap">
                      Select all shown
                    </button>
                  </div>
                </div>

                {available.length === 0 ? (
                  <p className="text-white/30 text-sm py-10 text-center">
                    {data.available.length === 0
                      ? 'Every active student is already assigned.'
                      : 'No students match this search.'}
                  </p>
                ) : (
                  <div className="max-h-[520px] overflow-y-auto">
                    {available.map((candidate) => (
                      <label
                        key={candidate.id}
                        className="flex items-center gap-3 px-6 py-3 border-b border-white/5 last:border-0 cursor-pointer hover:bg-white/5"
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(candidate.id)}
                          onChange={() => toggle(candidate.id)}
                        />
                        <span className="flex-1">
                          <span className="block text-white text-sm">{candidate.name}</span>
                          <span className="block text-white/40 text-xs">
                            {candidate.rollNo}
                            {candidate.department ? ` · ${candidate.department}` : ''}
                          </span>
                        </span>
                        <span className="text-white/40 text-xs">System {candidate.systemNo || '—'}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="card h-fit">
                <h2 className="font-semibold text-white flex items-center gap-2">
                  <UserPlus size={16} className="text-indigo-400" /> Assign candidates
                </h2>
                <p className="text-white/40 text-xs mt-2">
                  {selected.size} selected. Only active student accounts can be assigned.
                </p>
                <div className="flex gap-2 mt-4">
                  <button
                    onClick={assignSelected}
                    disabled={busy || selected.size === 0}
                    className="btn-primary flex-1 text-sm py-2 flex items-center justify-center gap-2 disabled:opacity-40"
                  >
                    <CheckCircle2 size={14} />
                    {busy ? 'Assigning...' : `Assign ${selected.size || ''}`.trim()}
                  </button>
                  <button
                    onClick={() => setSelected(new Set())}
                    disabled={selected.size === 0}
                    className="btn-secondary text-sm py-2 disabled:opacity-40"
                  >
                    Clear
                  </button>
                </div>
                <div className="border-t border-white/10 mt-4 pt-4">
                  <p className="font-semibold text-white text-sm">Assign a whole department</p>
                  <p className="text-white/40 text-xs mt-1">
                    Adds every active, unassigned student in that department in one audited action.
                  </p>
                  <select
                    className="input mt-3 text-sm"
                    value={department}
                    onChange={(event) => setDepartment(event.target.value)}
                  >
                    <option value="">Choose department</option>
                    {data.departments.map((entry) => (
                      <option key={entry.department} value={entry.department}>
                        {entry.department} ({entry.count} assignable)
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={assignDepartment}
                    disabled={batchBusy || !department}
                    className="btn-secondary w-full text-sm py-2 mt-2 disabled:opacity-40"
                  >
                    {batchBusy ? 'Assigning...' : 'Assign department'}
                  </button>
                </div>

                <p className="text-white/30 text-xs mt-4">
                  Removing an assignment refuses any further start or resume for that student. An examination already
                  open in the browser keeps its session until submission or the deadline. Every assignment change is
                  written to the audit log.
                </p>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
