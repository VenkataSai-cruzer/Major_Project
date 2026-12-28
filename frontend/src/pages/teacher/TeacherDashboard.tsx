import { useState, useEffect, useCallback, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import {
  Monitor, Users, AlertTriangle,
  Plus, Projector, Upload, ChevronRight, Wifi, WifiOff, 
} from 'lucide-react';
import { getSocket } from '../../lib/socket';
import api, { getApiError } from '../../lib/api';
import StudentCard from '../../components/teacher/StudentCard';
import ViolationFeed from '../../components/teacher/ViolationFeed';
import ExamControls from '../../components/teacher/ExamControls';
import LaunchStatusPanel from '../../components/teacher/LaunchStatusPanel';
import HealthStrip from '../../components/ui/HealthStrip';
import type { LaunchStatus } from '../../lib/launch';
import CreateExamModal from '../../components/teacher/CreateExamModal';
import ExamStepNav from '../../components/teacher/ExamStepNav';
import { PageHeader } from '../../components/ui/AppShell';
import UploadPDFModal from '../../components/teacher/UploadPDFModal';
import { SOCKET_EVENTS } from '../../../../shared/types';

interface StudentState {
  socketId: string;
  userId: string;
  sessionId: string;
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

interface ViolationLog {
  id: string;
  studentName: string;
  rollNo: string;
  systemNo: number;
  violationType: string;
  timestamp: string;
  newScore?: number;
  newViolationCount?: number;
  details?: string;
}

export type TeacherSection = 'home' | 'exams' | 'launch' | 'monitor';

export default function TeacherDashboard({ section = 'home' }: { section?: TeacherSection }) {
  const { examId: routeExamId } = useParams<{ examId: string }>();
  const navigate = useNavigate();
  const [students, setStudents] = useState<Map<string, StudentState>>(new Map());
  const [violations, setViolations] = useState<ViolationLog[]>([]);
  const [activeExam, setActiveExam] = useState<{ _id: string; id: string; title: string; status: string; controlState?: string; duration: number; launchedAt?: string | null; startedAt?: string | null } | null>(null);
  const [exams, setExams] = useState<typeof activeExam[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);
  const [showCreateExam, setShowCreateExam] = useState(false);
  const [showUploadPDF, setShowUploadPDF] = useState(false);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [examsError, setExamsError] = useState<string | null>(null);
  // Control action sent but not yet acknowledged by the server.
  const [controlPending, setControlPending] = useState<string | null>(null);
  const [releasingId, setReleasingId] = useState<string | null>(null);
  const [transferringId, setTransferringId] = useState<string | null>(null);
  const controlTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [launchStatus, setLaunchStatus] = useState<LaunchStatus | null>(null);
  const [launchLoading, setLaunchLoading] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const selectedExamIdRef = useRef<string | null>(null);
  selectedExamIdRef.current = selectedExamId;

  // Load exams
  const loadExams = useCallback(async () => {
    try {
      const res = await api.get('/exam');
      setExamsError(null);
      setExams(res.data);
      const chosen = (routeExamId && res.data.find((e: any) => (e?._id || e?.id) === routeExamId))
        || res.data.find((e: any) => e?.status === 'active') || res.data[0] || null;
      if (chosen) {
        setActiveExam(chosen);
        setSelectedExamId(chosen._id || chosen.id);
      }
    } catch (error) {
      // Never a silently empty exam list: toast + inline banner with Retry.
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setExamsError(message);
        toast.error(message);
      }
    }
  }, [routeExamId]);

  useEffect(() => { loadExams(); }, [loadExams]);

  const loadLaunchStatus = useCallback(async () => {
    const examId = selectedExamIdRef.current;
    if (!examId) { setLaunchStatus(null); return; }
    setLaunchLoading(true);
    try {
      const res = await api.get(`/exam/${examId}/launch-status`);
      setLaunchStatus(res.data as LaunchStatus);
      setLaunchError(null);
    } catch (error) {
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) setLaunchError(message);
    } finally {
      setLaunchLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLaunchStatus();
    const interval = setInterval(() => void loadLaunchStatus(), 5000);
    return () => clearInterval(interval);
  }, [selectedExamId, loadLaunchStatus]);

  // Socket setup
  useEffect(() => {
    const socket = getSocket();

    // Join on every (re)connect: a reconnected socket is a new server-side
    // socket outside the "teachers" room, so without this the dashboard
    // silently stops receiving student/violation/control-ack events.
    const onConnect = () => {
      setSocketConnected(true);
      socket.emit(SOCKET_EVENTS.TEACHER_JOIN, {});
    };
    const onDisconnect = () => setSocketConnected(false);
    if (socket.connected) onConnect();
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);

    const onCurrentStudents = (list: StudentState[]) => {
      const map = new Map<string, StudentState>();
      list.forEach((s) => map.set(s.userId, { ...s, connected: true }));
      setStudents(map);
    };
    socket.on('teacher:current_students', onCurrentStudents);

    const onStudentJoined = (data: StudentState) => {
      setStudents((prev) => {
        const next = new Map(prev);
        next.set(data.userId, { ...data, connected: true });
        return next;
      });
      toast.success(`${data.name} joined (System ${data.systemNo})`);
    };
    socket.on(SOCKET_EVENTS.STUDENT_JOINED, onStudentJoined);

    const onStudentDisconnected = (data: { userId: string; name: string }) => {
      setStudents((prev) => {
        const next = new Map(prev);
        const existing = next.get(data.userId);
        if (existing) next.set(data.userId, { ...existing, connected: false });
        return next;
      });
    };
    socket.on(SOCKET_EVENTS.STUDENT_DISCONNECTED, onStudentDisconnected);

    const onViolation = (data: ViolationLog & { newViolationCount: number; newScore: number; status: string; studentId?: string }) => {
      const logEntry: ViolationLog = {
        id: `${Date.now()}-${Math.random()}`,
        studentName: data.studentName,
        rollNo: data.rollNo,
        systemNo: data.systemNo,
        violationType: data.violationType,
        timestamp: data.timestamp,
        newScore: data.newScore,
        newViolationCount: data.newViolationCount,
        details: (data as { details?: string }).details,
      };
      setViolations((prev) => [logEntry, ...prev].slice(0, 100));

      // Update student card
      if (data.studentId) {
        setStudents((prev) => {
          const next = new Map(prev);
          const s = next.get(data.studentId!);
          if (s) next.set(data.studentId!, { ...s, violationCount: data.newViolationCount, score: data.newScore, status: data.status });
          return next;
        });
      }

      const violationLabel = data.violationType.replace(/_/g, ' ');
      toast.error(`System ${data.systemNo} (${data.studentName}): ${violationLabel}`, { duration: 5000 });
    };
    socket.on(SOCKET_EVENTS.VIOLATION_ALERT, onViolation);

    const onSecurityAlert = (data: { type: string; studentName: string; rollNo: string }) => {
      toast.error(`Security alert: second window/login blocked for ${data.studentName} (${data.rollNo})`, { duration: 8000 });
    };
    socket.on('teacher:security_alert', onSecurityAlert);

    // Phase 4: a failed backup must be loud on the teacher screen too.
    const onBackupAlert = (data: { message?: string; error?: string }) => {
      toast.error(data.message || `Backup failed: ${data.error || 'unknown error'}`, { duration: 10000 });
    };
    socket.on('backup:alert', onBackupAlert);

    const onLaunchStatus = (data: LaunchStatus) => {
      if (data.examId === selectedExamIdRef.current) setLaunchStatus(data);
    };
    socket.on(SOCKET_EVENTS.LAUNCH_STATUS, onLaunchStatus);

    const onProgress = (data: StudentState & { studentId: string }) => {
      setStudents((prev) => {
        const next = new Map(prev);
        const existing = next.get(data.studentId);
        if (existing) next.set(data.studentId, { ...existing, ...data, connected: true });
        return next;
      });
    };
    socket.on(SOCKET_EVENTS.STUDENT_PROGRESS, onProgress);

    // Exam control is only "done" when the server acknowledges it. Before
    // this, Start/Pause/Resume/Stop toasted success instantly even when the
    // server rejected the action (e.g. too few questions) or was offline.
    const clearPending = () => {
      if (controlTimeout.current) clearTimeout(controlTimeout.current);
      controlTimeout.current = null;
      setControlPending(null);
    };
    const onControlAck = (data: { action: string; success: boolean }) => {
      clearPending();
      const patch =
        data.action === 'launch'
          ? { status: 'active', launchedAt: new Date().toISOString() }
          : data.action === 'start'
            ? { status: 'active', controlState: 'running', startedAt: new Date().toISOString() }
          : data.action === 'pause'
            ? { controlState: 'paused' }
            : data.action === 'resume'
              ? { controlState: 'running' }
              : data.action === 'stop'
                ? { status: 'completed', controlState: 'stopped' }
                : null;
      if (patch) {
        setActiveExam((prev) => (prev ? { ...prev, ...patch } : prev));
        setExams((prev) =>
          prev.map((exam) =>
            exam && (exam._id || exam.id) === selectedExamIdRef.current ? { ...exam, ...patch } : exam
          )
        );
      }
      if (data.action === 'launch') { toast.success('Launch command sent to student PCs'); void loadLaunchStatus(); }
      else if (data.action === 'start') toast.success('Exam started for all students');
      else if (data.action === 'pause') toast('Exam paused');
      else if (data.action === 'resume') toast.success('Exam resumed');
      else if (data.action === 'stop') { toast('Exam stopped'); loadExams(); }
      else if (data.action === 'force_submit') toast('Student exam submitted');
    };
    socket.on('teacher:control_ack', onControlAck);

    const onControlError = (data: { code?: string; missingLevels?: string[] }) => {
      clearPending();
      const messages: Record<string, string> = {
        EXAM_TOO_FEW_QUESTIONS: `Cannot start: add at least one question of each difficulty first${data.missingLevels?.length ? ` (missing: ${data.missingLevels.join(', ')})` : ''}.`,
        TEACHER_NOT_ASSIGNED: 'You are not the assigned teacher for this exam, so this action was refused.',
        EXAM_NOT_FOUND: 'This exam no longer exists. Refresh the exam list.',
        EXAM_NOT_ACTIVE: 'This exam is completed, so it cannot be launched.',
        EXAM_ALREADY_STARTED: 'This exam has already started, so launch is no longer needed.',
        INVALID_REQUEST: 'The server refused this action. Refresh and try again.',
        FORBIDDEN: 'You do not have permission for this action.',
      };
      toast.error(messages[data.code || ''] || 'Exam control action failed. Please try again.', {
        duration: 7000,
      });
    };
    socket.on('control:error', onControlError);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('teacher:current_students', onCurrentStudents);
      socket.off(SOCKET_EVENTS.STUDENT_JOINED, onStudentJoined);
      socket.off(SOCKET_EVENTS.STUDENT_DISCONNECTED, onStudentDisconnected);
      socket.off(SOCKET_EVENTS.VIOLATION_ALERT, onViolation);
      socket.off(SOCKET_EVENTS.STUDENT_PROGRESS, onProgress);
      socket.off('teacher:security_alert', onSecurityAlert);
      socket.off('backup:alert', onBackupAlert);
      socket.off(SOCKET_EVENTS.LAUNCH_STATUS, onLaunchStatus);
      socket.off('teacher:control_ack', onControlAck);
      socket.off('control:error', onControlError);
    };
  }, [loadExams, loadLaunchStatus]);

  const sendControl = (action: string, targetStudentId?: string) => {
    if (!activeExam) { toast.error('No active exam selected'); return; }
    if (controlPending) return;
    const socket = getSocket();
    if (!socket.connected) {
      toast.error('Not connected to the server. Wait for reconnection, then try again.');
      return;
    }
    const examId = (activeExam as any)._id || (activeExam as any).id;
    setControlPending(action);
    socket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action, examId, targetStudentId });
    // No ack and no error within 8s = treat as failed, never spin forever.
    controlTimeout.current = setTimeout(() => {
      setControlPending(null);
      toast.error('No response from the server for that action. Check the connection and try again.', {
        duration: 7000,
      });
    }, 8000);
  };

  const handleExamControl = (action: string) => sendControl(action);

  const handleForceSubmit = (studentId: string) => sendControl('force_submit', studentId);

  const handleRelease = async (student: StudentState) => {
    if (releasingId) return;
    setReleasingId(student.userId);
    try {
      await api.post(`/exam/session/${student.sessionId}/release`);
      toast.success(`${student.name} released from review`);
      setStudents((prev) => {
        const next = new Map(prev);
        const existing = next.get(student.userId);
        if (existing) next.set(student.userId, { ...existing, status: 'active' });
        return next;
      });
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not release this student');
    } finally {
      setReleasingId(null);
    }
  };

  // Student's PC failed: approve resuming on a spare enrolled lab PC.
  // Answers/deadline live on the server; this only unbinds the old computer.
  const handleApproveTransfer = async (student: StudentState) => {
    if (transferringId) return;
    if (!student.sessionId) {
      toast.error(`No exam session found for ${student.name}. Refresh the dashboard and try again.`);
      return;
    }
    if (
      !window.confirm(
        `Approve a PC transfer for ${student.name} (${student.rollNo})?\n\n` +
          'They can then continue on a spare lab computer and resume the same exam. ' +
          'Use this only when their computer has failed or they must move seats.'
      )
    ) {
      return;
    }
    setTransferringId(student.userId);
    try {
      await api.post(`/exam/session/${student.sessionId}/approve-transfer`);
      toast.success(
        `PC transfer approved for ${student.name}. Ask them to sit at the spare lab PC; their exam will continue there.`,
        { duration: 8000 }
      );
    } catch (error) {
      toast.error(getApiError(error).message || 'Could not approve the PC transfer. Please try again.', {
        duration: 7000,
      });
    } finally {
      setTransferringId(null);
    }
  };

  const studentList = Array.from(students.values()).sort((a, b) => a.systemNo - b.systemNo);
  const totalViolations = violations.length;
  const connectedCount = studentList.filter((s) => s.connected).length;
  const examIdOf = (exam: typeof activeExam) => (exam ? exam._id || exam.id : '');
  const currentId = selectedExamId || examIdOf(activeExam);
  const liveBadge = (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${
      socketConnected ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700'}`}>
      {socketConnected ? <Wifi size={12} /> : <WifiOff size={12} />}
      {socketConnected ? 'Live' : 'Disconnected'}
    </span>
  );
  const examPicker = (
    <div className="card mb-6 flex flex-wrap items-center gap-3 py-4">
      <label htmlFor="exam-picker" className="text-sm font-medium">Exam</label>
      <select id="exam-picker" className="input max-w-md flex-1" value={selectedExamId || ''}
        onChange={(e) => {
          const val = e.target.value;
          const exam = exams.find((ex) => ex?.id === val || ex?._id === val) || null;
          setSelectedExamId(val || null);
          setActiveExam(exam);
          if (val && (section === 'launch' || section === 'monitor')) {
            navigate(`/teacher/exam/${val}/${section}`);
          }
        }}>
        <option value="">Select an exam...</option>
        {exams.map((exam) => exam && (
          <option key={exam._id || exam.id} value={exam._id || exam.id}>
            {exam.title} ({exam.status})
          </option>
        ))}
      </select>
    </div>
  );
  const controls = (
    <ExamControls
      examStatus={!activeExam ? 'none' : activeExam.controlState === 'paused' ? 'paused' : activeExam.status}
      onControl={handleExamControl}
      disabled={!!controlPending || !socketConnected}
      launched={!!activeExam?.launchedAt || !!launchStatus?.launched}
      started={!!activeExam?.startedAt || !!launchStatus?.started}
    />
  );
  const errorBanner = examsError && (
    <div role="alert" className="card mb-6 flex items-center justify-between gap-4 border-red-200 bg-red-50">
      <p className="text-sm text-red-700">Could not load examinations: {examsError}</p>
      <button onClick={loadExams} className="btn-secondary shrink-0 text-sm py-2">Retry</button>
    </div>
  );
  const nextAction = !activeExam
    ? { label: 'Create your first exam', to: '/teacher/exams', hint: 'Start with a new exam, then add questions and students.' }
    : activeExam.status === 'completed'
      ? { label: `See results: ${activeExam.title}`, to: `/teacher/exam/${currentId}/results`, hint: 'Generate marks, publish, and download certificates.' }
      : activeExam.startedAt || launchStatus?.started
        ? { label: `Monitor: ${activeExam.title}`, to: `/teacher/exam/${currentId}/monitor`, hint: 'Students are writing. Watch progress and warnings here.' }
        : activeExam.launchedAt || launchStatus?.launched
          ? { label: `Start exam: ${activeExam.title}`, to: `/teacher/exam/${currentId}/launch`, hint: 'Computers are open in the lobby. Approve identity, then start.' }
          : { label: `Prepare: ${activeExam.title}`, to: `/teacher/exam/${currentId}/prepare`, hint: 'Check questions, students and seats, then launch.' };

  return (
    <main className="app-page">
      {errorBanner}

      {section === 'home' && (
        <>
          <PageHeader eyebrow="Teacher" title="Home"
            description="One exam at a time, in order: prepare, launch, monitor, results."
            action={<button onClick={() => setShowCreateExam(true)} className="btn-primary text-sm py-2"><Plus size={15} /> New exam</button>} />
          <div className="mb-6"><HealthStrip /></div>
          <div className="card mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Next step</p>
              <p className="mt-1 text-lg font-bold">{nextAction.label}</p>
              <p className="mt-1 text-sm text-slate-600">{nextAction.hint}</p>
            </div>
            <Link to={nextAction.to} className="btn-primary text-sm py-2.5">Continue <ChevronRight size={15} /></Link>
          </div>
          <ol className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Exam steps">
            {[
              ['1', 'Prepare', 'Exam, questions, students & seats', '/teacher/exams'],
              ['2', 'Launch', 'Open on student computers', currentId ? `/teacher/exam/${currentId}/launch` : '/teacher/exams'],
              ['3', 'Monitor', 'Watch students and warnings', currentId ? `/teacher/exam/${currentId}/monitor` : '/teacher/exams'],
              ['4', 'Results', 'Marks and certificates', currentId ? `/teacher/exam/${currentId}/results` : '/teacher/exams'],
            ].map(([n, title, hint, to]) => (
              <li key={n}>
                <Link to={to} className="card card-interactive flex items-center gap-3 py-4">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-700 text-sm font-bold text-white">{n}</span>
                  <span><span className="block font-semibold">{title}</span>
                  <span className="block text-xs text-slate-600">{hint}</span></span>
                </Link>
              </li>
            ))}
          </ol>
          <div className="card p-0 overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4">
              <h2 className="font-semibold">Recent exams</h2>
              <Link to="/teacher/exams" className="text-sm font-medium text-brand-700 hover:underline">All exams</Link>
            </div>
            {exams.filter(Boolean).length === 0 ? (
              <p className="px-6 pb-6 text-sm text-slate-600">No exams yet. Press New exam to begin.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {exams.filter(Boolean).slice(0, 5).map((exam) => (
                  <li key={examIdOf(exam)} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5">
                    <span><span className="font-medium">{exam!.title}</span>{' '}
                      <span className="text-sm capitalize text-slate-500">({exam!.status})</span></span>
                    <Link to={`/teacher/exam/${examIdOf(exam)}/prepare`} className="btn-secondary text-sm py-1.5">Open</Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {section === 'exams' && (
        <>
          <PageHeader eyebrow="Teacher" title="Exams"
            description="Create an exam, then follow the steps in order: Prepare, Launch, Monitor, Results."
            action={<button onClick={() => setShowCreateExam(true)} className="btn-primary text-sm py-2"><Plus size={15} /> New exam</button>} />
          {exams.filter(Boolean).length === 0 ? (
            <div className="card py-14 text-center">
              <Monitor className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="font-medium">No exams yet</p>
              <p className="mt-1 text-sm text-slate-600">Create an exam to start preparing questions and seats.</p>
              <button onClick={() => setShowCreateExam(true)} className="btn-primary mt-4 text-sm py-2"><Plus size={15} /> New exam</button>
            </div>
          ) : (
            <div className="card p-0 overflow-hidden"><div className="table-wrap">
              <table className="data-table">
                <thead><tr><th>Exam</th><th>Status</th><th>Time</th><th className="text-right">Open step</th></tr></thead>
                <tbody>
                  {exams.filter(Boolean).map((exam) => {
                    const id = examIdOf(exam);
                    return (
                      <tr key={id}>
                        <td className="font-medium text-slate-900">{exam!.title}</td>
                        <td className="capitalize">{exam!.status}</td>
                        <td>{exam!.duration ? `${Math.round(exam!.duration / 60)} min` : '—'}</td>
                        <td>
                          <div className="flex flex-wrap justify-end gap-1.5">
                            <Link to={`/teacher/exam/${id}/prepare`} className="btn-secondary px-3 py-1.5 text-sm">1 Prepare</Link>
                            <Link to={`/teacher/exam/${id}/launch`} className="btn-secondary px-3 py-1.5 text-sm">2 Launch</Link>
                            <Link to={`/teacher/exam/${id}/monitor`} className="btn-secondary px-3 py-1.5 text-sm">3 Monitor</Link>
                            <Link to={`/teacher/exam/${id}/results`} className="btn-secondary px-3 py-1.5 text-sm">4 Results</Link>
                            <button onClick={() => { setSelectedExamId(id); setShowUploadPDF(true); }}
                              className="btn-ghost px-2 py-1.5 text-sm"><Upload size={14} /> PDF questions</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div></div>
          )}
        </>
      )}

      {(section === 'launch' || section === 'monitor') && (
        <>
          <PageHeader eyebrow="Teacher" title={section === 'launch' ? 'Launch' : 'Monitor'}
            description={section === 'launch'
              ? 'Open the exam on student computers, check identity, then start. Students see the lobby first; Start stays off until you start.'
              : 'Watch students writing, warnings, and exam controls. Pause freezes the timer for everyone.'}
            action={liveBadge} />
          {currentId && <ExamStepNav examId={currentId} current={section} examTitle={activeExam?.title} />}
          {examPicker}
          {!activeExam ? (
            <div className="card py-14 text-center">
              <p className="font-medium">Choose an exam first</p>
              <p className="mt-1 text-sm text-slate-600">Pick an exam above, or create one in Exams.</p>
              <Link to="/teacher/exams" className="btn-primary mt-4 text-sm py-2">Go to Exams</Link>
            </div>
          ) : section === 'launch' ? (
            <div className="space-y-6">
              <div className="card flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-semibold">{activeExam.title}</h2>
                  <p className="mt-1 text-sm text-slate-600">
                    1. Launch exam opens the lobby. 2. Approve identity in Students &amp; seats. 3. Start Exam.
                  </p>
                </div>
                {controls}
              </div>
              <LaunchStatusPanel
                status={launchStatus}
                loading={launchLoading}
                error={launchError}
                onRetryLaunch={() => handleExamControl('launch')}
                onRefresh={() => void loadLaunchStatus()}
                disabled={!!controlPending || !socketConnected}
              />
              <div className="flex flex-wrap gap-3">
                <Link to={`/teacher/exam/${currentId}/prepare/students`} className="btn-secondary text-sm py-2">
                  <Users size={15} /> Students &amp; seats — approve identity
                </Link>
                <Link to={`/teacher/exam/${currentId}/monitor`} className="btn-primary text-sm py-2">
                  Next: Monitor <ChevronRight size={15} />
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="card flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-semibold">{activeExam.title}</h2>
                  <p className="mt-1 text-sm text-slate-600">{connectedCount}/{studentList.length} students connected</p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {controls}
                  <Link to="/teacher/projector" className="btn-secondary text-sm py-2"><Projector size={15} /> Big screen</Link>
                </div>
              </div>
              <div className="grid gap-6 xl:grid-cols-[1fr_320px]">
                <section aria-label="Students">
                  <h2 className="mb-4 flex items-center gap-2 font-semibold">
                    <Users size={16} className="text-brand-700" /> Students
                    <span className="text-sm font-normal text-slate-600">({connectedCount}/{studentList.length} connected)</span>
                  </h2>
                  {studentList.length === 0 ? (
                    <div className="card py-14 text-center text-slate-600">
                      <Monitor className="mx-auto mb-3 h-10 w-10 text-slate-300" />
                      <p>No students yet. Launch the exam, approve identity, then start.</p>
                      <Link to={`/teacher/exam/${currentId}/launch`} className="btn-primary mt-4 text-sm py-2">Go to Launch</Link>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:grid-cols-3">
                      <AnimatePresence>
                        {studentList.map((student) => (
                          <motion.div key={student.userId} initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} layout>
                            <StudentCard
                              student={student}
                              onForceSubmit={() => handleForceSubmit(student.userId)}
                              onRelease={() => handleRelease(student)}
                              onApproveTransfer={() => handleApproveTransfer(student)}
                              transferPending={transferringId === student.userId}
                              disabled={releasingId === student.userId || transferringId === student.userId || controlPending === 'force_submit'}
                            />
                          </motion.div>
                        ))}
                      </AnimatePresence>
                    </div>
                  )}
                </section>
                <aside className="card flex max-h-[720px] flex-col p-0 overflow-hidden" aria-label="Warnings">
                  <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3.5">
                    <h3 className="flex items-center gap-2 text-sm font-semibold">
                      <AlertTriangle size={14} className="text-red-700" /> Warnings
                    </h3>
                    <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs text-red-700">{totalViolations}</span>
                  </div>
                  <ViolationFeed violations={violations} />
                </aside>
              </div>
            </div>
          )}
        </>
      )}

      {/* Modals */}
      <AnimatePresence>
        {showCreateExam && (
          <CreateExamModal
            onClose={() => setShowCreateExam(false)}
            onCreated={() => { setShowCreateExam(false); loadExams(); }}
          />
        )}
        {showUploadPDF && selectedExamId && (
          <UploadPDFModal
            examId={selectedExamId}
            onClose={() => setShowUploadPDF(false)}
          />
        )}
      </AnimatePresence>
    </main>
  );
}
