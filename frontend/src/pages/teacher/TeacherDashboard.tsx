import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import toast from 'react-hot-toast';
import {
  ShieldCheck, Monitor, Users, AlertTriangle, Play, Pause, Square,
  LogOut, Plus, Projector, Upload, ChevronRight, Wifi, WifiOff, Settings, BarChart3
} from 'lucide-react';
import { getSocket } from '../../lib/socket';
import api, { getApiError } from '../../lib/api';
import ConnectionBanner from '../../components/ui/ConnectionBanner';
import { useAuth } from '../../hooks/useAuth';
import StudentCard from '../../components/teacher/StudentCard';
import ViolationFeed from '../../components/teacher/ViolationFeed';
import ExamControls from '../../components/teacher/ExamControls';
import LaunchStatusPanel from '../../components/teacher/LaunchStatusPanel';
import type { LaunchStatus } from '../../lib/launch';
import CreateExamModal from '../../components/teacher/CreateExamModal';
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

export default function TeacherDashboard() {
  const { user, logout } = useAuth();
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
      const active = res.data.find((e: any) => e?.status === 'active');
      if (active) {
        setActiveExam(active);
        setSelectedExamId(active._id || active.id);
      }
    } catch (error) {
      // Never a silently empty exam list: toast + inline banner with Retry.
      const { status, message } = getApiError(error);
      if (status !== 401 && status !== 403) {
        setExamsError(message);
        toast.error(message);
      }
    }
  }, []);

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
      toast(`🎓 ${data.name} joined (System ${data.systemNo})`, { icon: '✅' });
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
      else if (data.action === 'stop') { toast('Exam stopped', { icon: '⏹️' }); loadExams(); }
      else if (data.action === 'force_submit') toast('Force submitted student exam', { icon: '📤' });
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
          'They can then sign in on a spare enrolled lab computer and resume the same exam. ' +
          'Use this only when their computer has failed or they must move seats.'
      )
    ) {
      return;
    }
    setTransferringId(student.userId);
    try {
      await api.post(`/exam/session/${student.sessionId}/approve-transfer`);
      toast.success(
        `PC transfer approved for ${student.name}. Ask them to sign in on the spare lab PC and press Retry to resume.`,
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

  const handleLogout = async () => {
    await logout();
    window.location.assign('/teacher/login');
  };

  const studentList = Array.from(students.values()).sort((a, b) => a.systemNo - b.systemNo);
  const totalViolations = violations.length;
  const connectedCount = studentList.filter((s) => s.connected).length;

  return (
    <div className="min-h-dvh bg-slate-100 flex flex-col">
      <ConnectionBanner />
      {/* Header */}
      <header className="app-header px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-7 h-7 text-brand-700" />
            <h1 className="text-xl font-bold text-slate-900">SecureAssess</h1>
            <span className="text-slate-500 text-sm">/ Teacher Dashboard</span>
          </div>
          {/* Socket status */}
          <div className={`flex items-center gap-1.5 text-xs px-3 py-1 rounded-full border ${
            socketConnected ? 'text-emerald-700 border-emerald-500/30 bg-emerald-500/10' : 'text-red-700 border-red-500/30 bg-red-500/10'
          }`}>
            {socketConnected ? <Wifi size={12} /> : <WifiOff size={12} />}
            {socketConnected ? 'Live' : 'Disconnected'}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button onClick={() => navigate('/projector')} className="btn-secondary flex items-center gap-2 text-sm py-2">
            <Projector size={15} /> Projector Mode
          </button>
          <button onClick={() => setShowCreateExam(true)} className="btn-primary flex items-center gap-2 text-sm py-2">
            <Plus size={15} /> New Exam
          </button>
          <button onClick={() => navigate('/teacher/account')} className="btn-secondary flex items-center gap-2 text-sm py-2">
            <Settings size={15} /> Account
          </button>
          <button onClick={handleLogout} className="btn-secondary flex items-center gap-2 text-sm py-2">
            <LogOut size={15} /> Logout
          </button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* Main Content */}
        <main className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6 space-y-6">
          {examsError && (
            <div role="alert" className="card flex items-center justify-between gap-4 border-red-500/30 bg-red-500/5">
              <p className="text-sm text-red-700">Could not load examinations: {examsError}</p>
              <button onClick={loadExams} className="btn-secondary shrink-0 text-sm py-2">
                Retry
              </button>
            </div>
          )}
          {/* Stats Bar */}
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
            {[
              { label: 'Connected', value: connectedCount, icon: Users, color: 'indigo' },
              { label: 'Total Students', value: studentList.length, icon: GraduationCap2, color: 'purple' },
              { label: 'Violations', value: totalViolations, icon: AlertTriangle, color: 'red' },
              { label: 'Active Exam', value: activeExam?.title || 'None', icon: Monitor, color: 'emerald', isText: true },
            ].map((stat) => (
              <div key={stat.label} className="card flex items-center gap-4">
                <div className={`w-10 h-10 rounded-lg flex items-center justify-center bg-${stat.color}-500/15`}>
                  <stat.icon className={`w-5 h-5 text-${stat.color}-400`} />
                </div>
                <div>
                  <p className="text-slate-600 text-xs">{stat.label}</p>
                  <p className={`font-bold ${stat.isText ? 'text-sm text-slate-900 truncate max-w-[120px]' : 'text-2xl text-slate-900'}`}>
                    {stat.value}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {/* Exam Selector + Controls */}
          <div className="card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-semibold text-slate-900 flex items-center gap-2">
                <Monitor size={16} className="text-brand-700" /> Exam Control Panel
              </h2>
              <button
                onClick={() => { if (selectedExamId) setShowUploadPDF(true); else toast.error('Select an exam first'); }}
                className="btn-secondary text-sm py-1.5 flex items-center gap-2"
              >
                <Upload size={14} /> Upload PDF
              </button>
            </div>

            <div className="flex items-center gap-4">
              <select
                className="input flex-1"
                onChange={(e) => {
                  const val = e.target.value;
                  const exam = exams.find((ex) => ex?.id === val || ex?._id === val) || null;
                  setSelectedExamId(val || null);
                  setActiveExam(exam);
                }}
                value={selectedExamId || ''}
              >
                <option value="">Select an exam...</option>
                {exams.map((exam) => exam && (
                  <option key={exam._id || exam.id} value={exam._id || exam.id}>
                    {exam.title} ({exam.status})
                  </option>
                ))}
              </select>

              <ExamControls
                examStatus={
                  !activeExam
                    ? 'none'
                    : activeExam.controlState === 'paused'
                      ? 'paused'
                      : activeExam.status
                }
                onControl={handleExamControl}
                disabled={!!controlPending || !socketConnected}
                launched={!!activeExam?.launchedAt || !!launchStatus?.launched}
                started={!!activeExam?.startedAt || !!launchStatus?.started}
              />

              {activeExam && (
                <>
                  <button
                    onClick={() =>
                      navigate(`/teacher/exam/${(activeExam as any)._id || (activeExam as any).id}/candidates`)
                    }
                    className="btn-secondary text-sm py-2.5 flex items-center gap-1.5"
                  >
                    <Users size={14} /> Candidates
                  </button>
                  <button
                    onClick={() =>
                      navigate(`/teacher/exam/${(activeExam as any)._id || (activeExam as any).id}/results`)
                    }
                    className="btn-secondary text-sm py-2.5 flex items-center gap-1.5"
                  >
                    <BarChart3 size={14} /> Results
                  </button>
                  <button
                    onClick={() => navigate(`/teacher/exam/${(activeExam as any)._id || (activeExam as any).id}`)}
                    className="btn-secondary text-sm py-2.5 flex items-center gap-1"
                  >
                    View <ChevronRight size={14} />
                  </button>
                </>
              )}
            </div>
          </div>

          {activeExam && (
            <LaunchStatusPanel
              status={launchStatus}
              loading={launchLoading}
              error={launchError}
              onRetryLaunch={() => handleExamControl('launch')}
              onRefresh={() => void loadLaunchStatus()}
              disabled={!!controlPending || !socketConnected}
            />
          )}

          {/* Student Grid */}
          <div>
            <h2 className="font-semibold text-slate-900 mb-4 flex items-center gap-2">
              <Users size={16} className="text-brand-700" />
              Student Monitors
              <span className="text-slate-600 text-sm font-normal">({connectedCount}/{studentList.length} connected)</span>
            </h2>
            {studentList.length === 0 ? (
              <div className="card text-center py-16 text-slate-500">
                <Monitor className="w-12 h-12 mx-auto mb-3 opacity-30" />
                <p>Waiting for students to connect...</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <AnimatePresence>
                  {studentList.map((student) => (
                    <motion.div
                      key={student.userId}
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      layout
                    >
                      <StudentCard
                        student={student}
                        onForceSubmit={() => handleForceSubmit(student.userId)}
                        onRelease={() => handleRelease(student)}
                        onApproveTransfer={() => handleApproveTransfer(student)}
                        transferPending={transferringId === student.userId}
                        disabled={
                          releasingId === student.userId ||
                          transferringId === student.userId ||
                          controlPending === 'force_submit'
                        }
                      />
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </div>
        </main>

        {/* Violation Sidebar */}
        <aside className="w-80 border-l border-slate-200 flex flex-col">
          <div className="p-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="font-semibold flex items-center gap-2 text-sm">
              <AlertTriangle size={14} className="text-red-700" />
              Live Violations
            </h3>
            <span className="bg-red-500/20 text-red-700 text-xs px-2 py-0.5 rounded-full">
              {totalViolations}
            </span>
          </div>
          <ViolationFeed violations={violations} />
        </aside>
      </div>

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
    </div>
  );
}

// Inline icon alias (to avoid import issue)
const GraduationCap2 = Users;
