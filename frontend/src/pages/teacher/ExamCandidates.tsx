import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import ExamStepNav from '../../components/teacher/ExamStepNav';
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  CheckCircle2,
  Copy,
  ListOrdered,
  Printer,
  RefreshCw,
  Shuffle,
  Upload,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';
import StudentAvatar from '../../components/ui/StudentAvatar';
import {
  describeSeatingAssignError,
  formatRejectedRow,
  formatSeatingList,
  sectionKey,
  sectionLabel,
  sortAssignments,
  type CsvImportResult,
  type SeatAssignment,
  type SeatingMode,
  type SectionSummary,
} from '../../lib/seating';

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

  // Anti-proxy seating: CSV import + seat/PC assignment + identity approval.
  const [csvText, setCsvText] = useState('');
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<CsvImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [seatingMode, setSeatingMode] = useState<SeatingMode>('shuffle');
  const [seatingLabRoom, setSeatingLabRoom] = useState('');
  const [assignments, setAssignments] = useState<SeatAssignment[]>([]);
  const [assignedMode, setAssignedMode] = useState<string | null>(null);
  const [seatingLoading, setSeatingLoading] = useState(true);
  const [seatingError, setSeatingError] = useState<string | null>(null);
  const [assigningSeats, setAssigningSeats] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);

  // Main path: pick class/section(s) from the master registry (timetable
  // slot = which lab sitting this exam is). CSV import below is fallback.
  const [registrySections, setRegistrySections] = useState<SectionSummary[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState(true);
  const [sectionsError, setSectionsError] = useState<string | null>(null);
  const [selectedSections, setSelectedSections] = useState<Set<string>>(new Set());
  const [timetableSlot, setTimetableSlot] = useState('');
  const [addingSections, setAddingSections] = useState(false);
  const [sectionsResult, setSectionsResult] = useState<string | null>(null);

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

  const loadSeating = useCallback(async () => {
    if (!examId) return;
    setSeatingLoading(true);
    try {
      const res = await api.get(`/exam/${examId}/seating`);
      setAssignments(Array.isArray(res.data.assignments) ? res.data.assignments : []);
      setAssignedMode(res.data.mode ?? null);
      if (res.data.mode === 'shuffle' || res.data.mode === 'roll') setSeatingMode(res.data.mode);
      setSeatingError(null);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setSeatingError(message || 'Could not load the seating list.');
      }
    } finally {
      setSeatingLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    loadSeating();
  }, [loadSeating]);

  const importCsv = async () => {
    if (!examId || importing) return;
    if (!csvFile && !csvText.trim()) {
      toast.error('Choose a CSV file or paste the CSV text first.');
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const res = csvFile
        ? await api.post(
            `/exam/${examId}/candidates/import-csv`,
            (() => {
              const form = new FormData();
              form.append('file', csvFile);
              return form;
            })(),
            { headers: { 'Content-Type': 'multipart/form-data' } }
          )
        : await api.post(`/exam/${examId}/candidates/import-csv`, { csvText });
      const result = res.data as CsvImportResult;
      setImportResult(result);
      toast.success(
        `CSV imported: ${result.summary.created} created, ${result.summary.reused} already existed, ${result.summary.rejected} rejected.`,
        { duration: 8000 }
      );
      setCsvFile(null);
      setCsvText('');
      await Promise.all([load(), loadSeating()]);
    } catch (error) {
      const { message } = getApiError(error);
      setImportError(message || 'CSV import failed. Check the file and try again.');
      toast.error(message || 'CSV import failed.');
    } finally {
      setImporting(false);
    }
  };

  const assignSeats = async () => {
    if (!examId || assigningSeats) return;
    if (
      assignments.length > 0 &&
      !window.confirm(
        'Seats are already assigned. Assigning again changes students’ seats/PCs and identity approvals may reset. Continue?'
      )
    ) {
      return;
    }
    setAssigningSeats(true);
    setSeatingError(null);
    try {
      const res = await api.post(`/exam/${examId}/seating/assign`, {
        mode: seatingMode,
        ...(seatingLabRoom.trim() ? { labRoom: seatingLabRoom.trim() } : {}),
      });
      const next: SeatAssignment[] = Array.isArray(res.data.assignments) ? res.data.assignments : [];
      setAssignments(next);
      setAssignedMode(res.data.mode ?? seatingMode);
      toast.success(
        `Seats assigned for ${next.length} student${next.length === 1 ? '' : 's'} (${
          seatingMode === 'shuffle' ? 'shuffled' : 'roll-number order'
        }). Print the list and approve identities at the door.`,
        { duration: 8000 }
      );
    } catch (error) {
      const { code, message } = getApiError(error);
      const explanation = describeSeatingAssignError(code, message);
      setSeatingError(explanation);
      toast.error(explanation, { duration: 8000 });
    } finally {
      setAssigningSeats(false);
    }
  };

  const approveIdentity = async (assignment: SeatAssignment) => {
    if (!examId || approvingId) return;
    setApprovingId(assignment.studentId);
    try {
      await api.post(`/exam/${examId}/seating/${assignment.studentId}/approve-identity`);
      setAssignments((prev) =>
        prev.map((a) => (a.studentId === assignment.studentId ? { ...a, identityApproved: true } : a))
      );
      toast.success(`Identity approved: ${assignment.name} (${assignment.rollNo}), Seat ${assignment.seatNo}.`);
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not approve identity. Please try again.');
    } finally {
      setApprovingId(null);
    }
  };

  const approveAllIdentities = async () => {
    if (!examId || approvingAll) return;
    const pending = assignments.filter((a) => !a.identityApproved).length;
    if (pending === 0) {
      toast.success('Every seated student is already identity-approved.');
      return;
    }
    if (
      !window.confirm(
        `Approve identity for all ${pending} waiting student${pending === 1 ? '' : 's'}? ` +
          'Only do this after the invigilator has checked each student’s photo and registered number.'
      )
    ) {
      return;
    }
    setApprovingAll(true);
    try {
      const res = await api.post(`/exam/${examId}/seating/approve-all`);
      setAssignments((prev) => prev.map((a) => ({ ...a, identityApproved: true })));
      toast.success(`Identity approved for ${res.data.approved ?? pending} student(s).`);
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not approve all identities. Please try again.');
    } finally {
      setApprovingAll(false);
    }
  };

  const copySeatingList = async () => {
    try {
      await navigator.clipboard.writeText(
        formatSeatingList(assignments, data?.examTitle, assignedMode ?? seatingMode)
      );
      toast.success('Seating list copied. Paste it anywhere to print or share with the invigilator.');
    } catch {
      toast.error('Copy failed. Use Print seating list instead.');
    }
  };

  const loadSections = useCallback(async () => {
    setSectionsLoading(true);
    try {
      const res = await api.get('/exam/sections');
      setRegistrySections(Array.isArray(res.data.sections) ? res.data.sections : []);
      setSectionsError(null);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setSectionsError(message || 'Could not load class/section list from the registry.');
      }
    } finally {
      setSectionsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSections();
  }, [loadSections]);

  const toggleSection = (entry: SectionSummary) => {
    const key = sectionKey(entry);
    setSelectedSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const addSectionStudents = async () => {
    if (!examId || addingSections) return;
    const chosen = registrySections.filter((entry) => selectedSections.has(sectionKey(entry)));
    if (chosen.length === 0) {
      toast.error('Select at least one class/section first.');
      return;
    }
    setAddingSections(true);
    setSectionsResult(null);
    try {
      const res = await api.post(`/exam/${examId}/candidates/from-sections`, {
        sections: chosen.map((entry) => ({ classYear: entry.classYear, section: entry.section })),
        ...(timetableSlot.trim() ? { timetableSlot: timetableSlot.trim() } : {}),
      });
      const message = `${res.data.assigned} student(s) added from ${chosen
        .map((entry) => sectionLabel(entry))
        .join(', ')} (${res.data.total} in those sections). Now assign seats.`;
      setSectionsResult(message);
      toast.success(message, { duration: 8000 });
      await Promise.all([load(), loadSeating()]);
    } catch (error) {
      const { message } = getApiError(error);
      setSectionsResult(null);
      toast.error(message || 'Could not add section students. Please try again.', { duration: 7000 });
    } finally {
      setAddingSections(false);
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
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="app-header px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Users className="w-7 h-7 text-brand-700" />
          <h1 className="text-xl font-bold text-slate-900">{data?.examTitle || 'Examination'}</h1>
          <span className="text-slate-500 text-sm">/ Students & seats</span>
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
            onClick={() => navigate(`/teacher/exam/${examId}/prepare`)}
            className="btn-secondary flex items-center gap-2 text-sm py-2"
          >
            <ArrowLeft size={15} /> Questions
          </button>
          <button onClick={() => navigate(`/teacher/exam/${examId}/launch`)} className="btn-primary text-sm py-2">
            Next: Launch
          </button>
        </div>
      </header>

      <main className="app-page">
        {examId && <ExamStepNav examId={examId} current="prepare" examTitle={data?.examTitle} />}
        {loading && !data ? (
          <p className="text-slate-500 text-sm py-16 text-center">Loading candidates...</p>
        ) : !data ? (
          <p className="text-red-700 text-sm py-16 text-center">Students could not be loaded.</p>
        ) : (
          <>
            {!data.canStart && (
              <div className="card border-amber-500/30 bg-amber-500/5">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="w-5 h-5 text-amber-700 flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="font-semibold text-amber-800">No assigned teacher</p>
                    <p className="text-slate-600 text-sm mt-1">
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
                  <p className="text-slate-600 text-xs">{stat.label}</p>
                  <p className="text-2xl font-bold text-slate-900 mt-1 capitalize">{stat.value}</p>
                </div>
              ))}
            </div>

            {/* Anti-proxy seating: import registered students, assign seat+PC,
                invigilator approves identity before start. */}
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
              <div className="space-y-6">
              <div className="card h-fit">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                  <Users size={16} className="text-brand-700" /> Add students from registry
                </h2>
                <p className="text-slate-600 text-xs mt-2 leading-relaxed">
                  Main path: students are imported once into the master registry. Pick the
                  class/section(s) writing this exam in this lab slot, add them, then assign seats.
                </p>

                {sectionsLoading && registrySections.length === 0 ? (
                  <p className="text-slate-500 text-sm py-6 text-center">Loading sections…</p>
                ) : sectionsError ? (
                  <div role="alert" className="mt-4 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
                    <p className="text-red-700 text-xs">{sectionsError}</p>
                    <button
                      onClick={loadSections}
                      disabled={sectionsLoading}
                      className="text-red-700 text-xs font-semibold mt-1 disabled:opacity-40"
                    >
                      Retry loading sections
                    </button>
                  </div>
                ) : registrySections.length === 0 ? (
                  <p className="text-slate-500 text-sm py-6 text-center">
                    No class/sections in the registry yet. An admin imports students once
                    (Admin → Student Registry), or use the CSV fallback below.
                  </p>
                ) : (
                  <div className="mt-4 space-y-1 max-h-56 overflow-y-auto">
                    {registrySections.map((entry) => {
                      const key = sectionKey(entry);
                      return (
                        <label
                          key={key}
                          className="flex items-center gap-3 rounded-lg px-3 py-2 cursor-pointer hover:bg-slate-50 border border-slate-200"
                        >
                          <input
                            type="checkbox"
                            checked={selectedSections.has(key)}
                            onChange={() => toggleSection(entry)}
                          />
                          <span className="flex-1 text-slate-900 text-sm">{sectionLabel(entry)}</span>
                          <span className="text-slate-600 text-xs">{entry.count} students</span>
                        </label>
                      );
                    })}
                  </div>
                )}

                <label className="text-xs text-slate-600 mt-4 mb-1 block" htmlFor="timetable-slot">
                  Timetable slot (optional)
                </label>
                <input
                  id="timetable-slot"
                  className="input py-2 text-sm"
                  value={timetableSlot}
                  onChange={(event) => setTimetableSlot(event.target.value)}
                  placeholder="e.g. Mon 10:00 Lab A"
                />

                <button
                  onClick={addSectionStudents}
                  disabled={addingSections || selectedSections.size === 0}
                  className="btn-primary w-full text-sm py-2 mt-3 flex items-center justify-center gap-2 disabled:opacity-40"
                >
                  <UserPlus size={14} />
                  {addingSections
                    ? 'Adding students…'
                    : `Add section students${selectedSections.size ? ` (${selectedSections.size} section${selectedSections.size === 1 ? '' : 's'})` : ''}`}
                </button>

                {sectionsResult && (
                  <p role="status" className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-700">
                    {sectionsResult}
                  </p>
                )}
              </div>

              <div className="card h-fit">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                  <Upload size={16} className="text-brand-700" /> Import candidates (CSV fallback)
                </h2>
                <p className="text-slate-600 text-xs mt-2 leading-relaxed">
                  Fallback only — prefer the registry above. Columns:{' '}
                  <span className="font-mono text-slate-700">registeredNumber</span> (or rollNo),{' '}
                  <span className="font-mono text-slate-700">name</span>, and optionally email, department,
                  classYear, section, photoUrl. Students are created/reused by registered number and
                  assigned to this exam.
                </p>
                <code className="block mt-3 bg-slate-900/50 border border-slate-200 rounded-lg px-3 py-2 text-[11px] font-mono text-slate-700 overflow-x-auto whitespace-nowrap">
                  registeredNumber,name,classYear,section,email,department,photoUrl
                </code>

                <label className="btn-secondary mt-4 flex cursor-pointer items-center justify-center gap-2 text-sm py-2">
                  <Upload size={14} />
                  {csvFile ? csvFile.name : 'Choose CSV file'}
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    aria-label="Choose CSV file"
                    onChange={(event) => setCsvFile(event.target.files?.[0] ?? null)}
                  />
                </label>
                {csvFile && (
                  <button
                    onClick={() => setCsvFile(null)}
                    className="mt-2 w-full text-center text-xs text-slate-600 hover:text-slate-700"
                  >
                    Clear file (paste text instead)
                  </button>
                )}

                <label className="text-xs text-slate-600 mt-4 mb-1 block" htmlFor="csv-paste">
                  …or paste CSV text
                </label>
                <textarea
                  id="csv-paste"
                  className="input resize-none h-28 font-mono text-xs"
                  value={csvText}
                  onChange={(event) => setCsvText(event.target.value)}
                  placeholder={'registeredNumber,name\n2026CS001,Asha Rao\n2026CS002,Bala Kumar'}
                  disabled={!!csvFile}
                />

                <button
                  onClick={importCsv}
                  disabled={importing || (!csvFile && !csvText.trim())}
                  className="btn-primary w-full text-sm py-2 mt-3 flex items-center justify-center gap-2 disabled:opacity-40"
                >
                  <Upload size={14} /> {importing ? 'Importing…' : 'Import candidates'}
                </button>

                {importError && (
                  <div role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
                    <p className="text-red-700 text-xs">{importError}</p>
                    <button onClick={importCsv} disabled={importing} className="text-red-700 text-xs font-semibold mt-1 disabled:opacity-40">
                      Retry import
                    </button>
                  </div>
                )}

                {importResult && (
                  <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-3" role="status">
                    <p className="text-slate-900 text-sm font-medium">Import result</p>
                    <div className="flex flex-wrap gap-1.5 mt-2 text-xs">
                      <span className="bg-slate-50 border border-slate-200 rounded-full px-2.5 py-1 text-slate-700">
                        {importResult.summary.totalRows} rows
                      </span>
                      <span className="bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2.5 py-1 text-emerald-700">
                        {importResult.summary.created} created
                      </span>
                      <span className="bg-brand-500/10 border border-brand-500/30 rounded-full px-2.5 py-1 text-brand-700">
                        {importResult.summary.reused} reused
                      </span>
                      <span className="bg-red-500/10 border border-red-500/30 rounded-full px-2.5 py-1 text-red-700">
                        {importResult.summary.rejected} rejected
                      </span>
                    </div>
                    {importResult.rejected.length > 0 && (
                      <ul className="mt-3 space-y-1 text-xs text-red-700/90 max-h-32 overflow-y-auto">
                        {importResult.rejected.map((row, index) => (
                          <li key={index}>{formatRejectedRow(row)}</li>
                        ))}
                      </ul>
                    )}
                    <p className="text-slate-600 text-xs mt-3">
                      Next: choose Shuffle or Roll-number order and assign seats.
                    </p>
                  </div>
                )}
              </div>
              </div>

              <div className="xl:col-span-2 card p-0 overflow-hidden" id="seating-print-area">
                <div className="px-6 py-4 border-b border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-semibold text-slate-900">Seating &amp; identity approval</h2>
                      <p className="text-slate-600 text-xs mt-1">
                        {data.examTitle} · each student gets one seat on one enrolled lab PC. The
                        invigilator checks photo + registered number, then approves identity — the
                        exam cannot start on the wrong PC or without approval.
                      </p>
                    </div>
                    <span className="text-slate-600 text-sm">
                      {assignments.length} seated · {assignments.filter((a) => a.identityApproved).length} approved
                    </span>
                  </div>

                  <div className="no-print mt-4 flex flex-col lg:flex-row lg:items-end gap-3">
                    <div className="flex gap-2" role="radiogroup" aria-label="Seating order">
                      <button
                        role="radio"
                        aria-checked={seatingMode === 'shuffle'}
                        onClick={() => setSeatingMode('shuffle')}
                        className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm transition-colors ${
                          seatingMode === 'shuffle'
                            ? 'border-brand-500/60 bg-brand-500/15 text-slate-900'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Shuffle size={15} /> Shuffle
                        <span className="text-xs opacity-70">(anti-proxy)</span>
                      </button>
                      <button
                        role="radio"
                        aria-checked={seatingMode === 'roll'}
                        onClick={() => setSeatingMode('roll')}
                        className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-sm transition-colors ${
                          seatingMode === 'roll'
                            ? 'border-brand-500/60 bg-brand-500/15 text-slate-900'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <ListOrdered size={15} /> Roll-number order
                      </button>
                    </div>
                    <div className="flex-1 min-w-[10rem]">
                      <label className="text-xs text-slate-600 mb-1 block" htmlFor="seating-lab-room">
                        Lab room (optional)
                      </label>
                      <input
                        id="seating-lab-room"
                        className="input py-2 text-sm"
                        value={seatingLabRoom}
                        onChange={(event) => setSeatingLabRoom(event.target.value)}
                        placeholder="Lab A"
                      />
                    </div>
                    <button
                      onClick={assignSeats}
                      disabled={assigningSeats}
                      className="btn-primary text-sm py-2 flex items-center justify-center gap-2 disabled:opacity-40 whitespace-nowrap"
                    >
                      {seatingMode === 'shuffle' ? <Shuffle size={14} /> : <ListOrdered size={14} />}
                      {assigningSeats ? 'Assigning seats…' : assignments.length > 0 ? 'Re-assign seats' : 'Assign seats'}
                    </button>
                  </div>

                  {seatingError && (
                    <div role="alert" className="no-print mt-3 flex items-start justify-between gap-3 rounded-lg border border-red-500/30 bg-red-500/5 px-3 py-2">
                      <p className="text-red-700 text-xs leading-relaxed">{seatingError}</p>
                      <button
                        onClick={loadSeating}
                        disabled={seatingLoading}
                        className="shrink-0 text-red-700 text-xs font-semibold disabled:opacity-40"
                      >
                        Retry
                      </button>
                    </div>
                  )}

                  {assignments.length > 0 && (
                    <div className="no-print mt-3 flex flex-wrap gap-2">
                      <button
                        onClick={approveAllIdentities}
                        disabled={approvingAll}
                        className="btn-secondary text-xs py-2 flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <BadgeCheck size={14} /> {approvingAll ? 'Approving all…' : 'Approve all identities'}
                      </button>
                      <button
                        onClick={() => window.print()}
                        className="btn-secondary text-xs py-2 flex items-center gap-1.5"
                      >
                        <Printer size={14} /> Print seating list
                      </button>
                      <button
                        onClick={copySeatingList}
                        className="btn-secondary text-xs py-2 flex items-center gap-1.5"
                      >
                        <Copy size={14} /> Copy seating list
                      </button>
                      <button
                        onClick={loadSeating}
                        disabled={seatingLoading}
                        className="btn-secondary text-xs py-2 flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <RefreshCw size={14} className={seatingLoading ? 'animate-spin' : ''} /> Refresh seating
                      </button>
                    </div>
                  )}
                </div>

                {seatingLoading && assignments.length === 0 ? (
                  <p className="text-slate-500 text-sm py-10 text-center">Loading seating…</p>
                ) : assignments.length === 0 ? (
                  <p className="text-slate-500 text-sm py-10 text-center px-6">
                    No seats assigned yet. Import candidates, then Assign seats. Without seating,
                    the existing candidate flow works as before.
                  </p>
                ) : (
                  <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 text-slate-600 text-xs uppercase tracking-wider">
                        <tr>
                          <th className="text-left px-6 py-3">Seat</th>
                          <th className="text-left px-6 py-3">PC</th>
                          <th className="text-left px-6 py-3">Student</th>
                          <th className="text-left px-6 py-3">Identity</th>
                          <th className="text-right px-6 py-3 no-print">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sortAssignments(assignments).map((assignment) => (
                          <tr key={assignment.studentId} className="border-t border-slate-200">
                            <td className="px-6 py-3 text-slate-900 font-bold">{assignment.seatNo}</td>
                            <td className="px-6 py-3">
                              <p className="text-slate-700">{assignment.deviceName || assignment.deviceId}</p>
                              {assignment.deviceName && assignment.deviceName !== assignment.deviceId && (
                                <p className="text-slate-500 text-xs font-mono">{assignment.deviceId}</p>
                              )}
                            </td>
                            <td className="px-6 py-3">
                              <div className="flex items-center gap-3">
                                <StudentAvatar name={assignment.name} photoUrl={assignment.photoUrl} />
                                <div>
                                  <p className="text-slate-900 font-medium">{assignment.name}</p>
                                  <p className="text-slate-600 text-xs">
                                    {assignment.rollNo}
                                    {assignment.sessionStatus ? ` · ${assignment.sessionStatus}` : ''}
                                  </p>
                                </div>
                              </div>
                            </td>
                            <td className="px-6 py-3">
                              {assignment.identityApproved ? (
                                <span className="inline-flex items-center gap-1.5 text-emerald-700 text-xs bg-emerald-500/10 border border-emerald-500/30 rounded-full px-2.5 py-1">
                                  <BadgeCheck size={12} /> Approved
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5 text-amber-700 text-xs bg-amber-500/10 border border-amber-500/30 rounded-full px-2.5 py-1">
                                  Waiting for invigilator
                                </span>
                              )}
                            </td>
                            <td className="px-6 py-3 text-right no-print">
                              {!assignment.identityApproved && (
                                <button
                                  onClick={() => approveIdentity(assignment)}
                                  disabled={approvingId === assignment.studentId || approvingAll}
                                  className="text-emerald-700 hover:text-emerald-700 text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
                                >
                                  <BadgeCheck size={13} />
                                  {approvingId === assignment.studentId ? 'Approving…' : 'Approve identity'}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            <div className="card p-0 overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h2 className="font-semibold text-slate-900">Assigned candidates</h2>
                  <p className="text-slate-600 text-xs mt-1">
                    Only assigned active students can start this examination. Assigned teacher:{' '}
                    {data.assignedTeacher ? `${data.assignedTeacher.name} (${data.assignedTeacher.rollNo})` : 'none'}
                  </p>
                </div>
              </div>

              {data.assigned.length === 0 ? (
                <p className="text-slate-500 text-sm py-10 text-center">No candidates assigned yet.</p>
              ) : (
                <div className="table-wrap">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-slate-600 text-xs uppercase tracking-wider">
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
                        <tr key={candidate.assignmentId} className="border-t border-slate-200">
                          <td className="px-6 py-3">
                            <p className="text-slate-900 font-medium">{candidate.name}</p>
                            <p className="text-slate-600 text-xs">
                              {candidate.rollNo}
                              {candidate.department ? ` · ${candidate.department}` : ''}
                            </p>
                          </td>
                          <td className="px-6 py-3 text-slate-700">{candidate.systemNo || '—'}</td>
                          <td className="px-6 py-3 text-slate-700 capitalize">{candidate.status}</td>
                          <td className="px-6 py-3 text-slate-600 text-xs capitalize">
                            {candidate.sessionStatus ?? 'Not started'}
                          </td>
                          <td className="px-6 py-3 text-slate-600 text-xs">{candidate.assignedAt}</td>
                          <td className="px-6 py-3 text-right">
                            <button
                              onClick={() => removeCandidate(candidate)}
                              disabled={removingId === candidate.studentId}
                              className="text-red-700 hover:text-red-700 text-xs inline-flex items-center gap-1 disabled:opacity-40"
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
                <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <h2 className="font-semibold text-slate-900">Available students</h2>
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
                  <p className="text-slate-500 text-sm py-10 text-center">
                    {data.available.length === 0
                      ? 'Every active student is already assigned.'
                      : 'No students match this search.'}
                  </p>
                ) : (
                  <div className="max-h-[520px] overflow-y-auto">
                    {available.map((candidate) => (
                      <label
                        key={candidate.id}
                        className="flex items-center gap-3 px-6 py-3 border-b border-slate-200 last:border-0 cursor-pointer hover:bg-slate-50"
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(candidate.id)}
                          onChange={() => toggle(candidate.id)}
                        />
                        <span className="flex-1">
                          <span className="block text-slate-900 text-sm">{candidate.name}</span>
                          <span className="block text-slate-600 text-xs">
                            {candidate.rollNo}
                            {candidate.department ? ` · ${candidate.department}` : ''}
                          </span>
                        </span>
                        <span className="text-slate-600 text-xs">System {candidate.systemNo || '—'}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <div className="card h-fit">
                <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                  <UserPlus size={16} className="text-brand-700" /> Assign candidates
                </h2>
                <p className="text-slate-600 text-xs mt-2">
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
                <div className="border-t border-slate-200 mt-4 pt-4">
                  <p className="font-semibold text-slate-900 text-sm">Assign a whole department</p>
                  <p className="text-slate-600 text-xs mt-1">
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

                <p className="text-slate-500 text-xs mt-4">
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
