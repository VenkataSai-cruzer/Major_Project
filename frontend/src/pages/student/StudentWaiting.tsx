import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ShieldCheck, Clock, User, Wifi, WifiOff, LogOut, Monitor, AlertTriangle, RefreshCw } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { getSocket } from '../../lib/socket';
import api, { getApiError } from '../../lib/api';
import { isDeviceAccessCode, type DeviceStatus } from '../../lib/device';
import DeviceAccessError from '../../components/student/DeviceAccessError';
import SeatIdentityCard from '../../components/student/SeatIdentityCard';
import LaunchScreen from '../../components/student/LaunchScreen';
import type { LaunchState } from '../../lib/launch';
import type { MySeat } from '../../lib/seating';
import ConnectionBanner from '../../components/ui/ConnectionBanner';
import { SOCKET_EVENTS } from '../../../../shared/types';
import toast from 'react-hot-toast';

interface PublishedResult {
  sessionId: string;
  examTitle: string;
  score: number;
  sessionStatus: string;
  endTime: string | null;
}

export default function StudentWaiting() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [connected, setConnected] = useState(false);
  const [examStarted, setExamStarted] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [dots, setDots] = useState('');
  const [published, setPublished] = useState<PublishedResult[]>([]);
  const [deviceStatus, setDeviceStatus] = useState<DeviceStatus | null>(null);
  const [deviceStatusError, setDeviceStatusError] = useState(false);
  const [checkingDevice, setCheckingDevice] = useState(false);
  // Device/network/workstation refusal from an exam API or the socket:
  // shown as a full screen with Retry, never as a disappearing toast.
  const [deviceError, setDeviceError] = useState<{ code: string; message?: string } | null>(null);
  const [retryingDevice, setRetryingDevice] = useState(false);
  const consecutiveFailures = useRef(0);
  // Anti-proxy seating for the current exam (null until an exam is current
  // and seating is assigned; existing flow is unchanged without seating).
  const [activeExamId, setActiveExamId] = useState<string | null>(null);
  const [mySeat, setMySeat] = useState<MySeat | null>(null);
  const [seatCheckError, setSeatCheckError] = useState(false);
  const activeExamIdRef = useRef<string | null>(null);
  // Teacher launch command state: full-window identity screen, no Start
  // button until teacher Start. Null = not launched (existing flow).
  const [launchState, setLaunchState] = useState<LaunchState | null>(null);
  const [launchFullscreen, setLaunchFullscreen] = useState(false);
  const [startingExam, setStartingExam] = useState(false);
  const launchStateRef = useRef<LaunchState | null>(null);
  launchStateRef.current = launchState;

  const checkDeviceStatus = useCallback(async () => {
    setCheckingDevice(true);
    try {
      const res = await api.get('/device-status');
      setDeviceStatus(res.data as DeviceStatus);
      setDeviceStatusError(false);
      return res.data as DeviceStatus;
    } catch (error) {
      const { status } = getApiError(error);
      if (status !== 401 && status !== 403) setDeviceStatusError(true);
      return null;
    } finally {
      setCheckingDevice(false);
    }
  }, []);

  const enterLaunchFullscreen = useCallback(async (examId: string) => {
    // Browsers may reject fullscreen without a user gesture. That is never
    // silent: the launch screen shows a "Click to enter exam window"
    // fallback button, and the ack tells the teacher fullscreen=false.
    let fullscreen = !!document.fullscreenElement;
    if (!fullscreen) {
      try {
        await document.documentElement.requestFullscreen();
        fullscreen = true;
      } catch {
        fullscreen = false;
      }
    }
    setLaunchFullscreen(fullscreen);
    getSocket().emit(SOCKET_EVENTS.LAUNCH_ACK, { examId, fullscreen });
    return fullscreen;
  }, []);

  const applyLaunchState = useCallback(
    (state: LaunchState) => {
      setLaunchState(state);
      activeExamIdRef.current = state.examId;
      setActiveExamId(state.examId);
      if (state.launched && !state.started) {
        void enterLaunchFullscreen(state.examId);
      }
    },
    [enterLaunchFullscreen]
  );

  useEffect(() => {
    void checkDeviceStatus();
  }, [checkDeviceStatus]);

  useEffect(() => {
    const interval = setInterval(() => setDots((d) => (d.length < 3 ? d + '.' : '')), 600);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const onConnect = () => {
      setConnected(true);
      if (activeExamIdRef.current) {
        socket.emit(SOCKET_EVENTS.WAITING_JOIN, { examId: activeExamIdRef.current });
      }
    };
    const onDisconnect = () => setConnected(false);
    if (socket.connected) setConnected(true);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    const onConnectError = (error: Error) => {
      if (isDeviceAccessCode(error?.message)) {
        setDeviceError({ code: error.message });
      }
    };
    socket.on('connect_error', onConnectError);

    socket.on(SOCKET_EVENTS.EXAM_LAUNCH, (state: LaunchState) => {
      toast.success('Your teacher launched the exam room');
      applyLaunchState(state);
    });

    socket.on(SOCKET_EVENTS.EXAM_START, async (data: { examId: string }) => {
      if (launchStateRef.current?.launched && launchStateRef.current.examId === data.examId) {
        // Launched room: Start button appears on the launch screen; the
        // student presses it (identity approval still enforced server-side).
        setLaunchState((prev) =>
          prev ? { ...prev, started: true, canStart: prev.identityApproved && prev.onAssignedPc !== false && (!prev.sebRequired || !!prev.sebVerified || !!prev.sebFallbackAllowed) } : prev
        );
        toast.success('Exam started — press Start Exam');
        return;
      }
      if (data.examId) {
        activeExamIdRef.current = data.examId;
        setActiveExamId(data.examId);
      }
      toast.success('Exam is starting!');
      setExamStarted(true);
      try {
        const res = await api.post(`/exam/${data.examId}/session/start`);
        const sid = res.data._id || res.data.id;
        setSessionId(sid);
        socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: sid });
        setTimeout(() => navigate(`/student/exam/${sid}`), 1500);
      } catch (error) {
        setExamStarted(false);
        const { code, message } = getApiError(error);
        if (isDeviceAccessCode(code)) {
          setDeviceError({ code, message });
        } else {
          toast.error(message || 'Failed to start session. Stay on this page; we will keep trying.', {
            duration: 7000,
          });
        }
      }
    });

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off(SOCKET_EVENTS.EXAM_START);
      socket.off(SOCKET_EVENTS.EXAM_LAUNCH);
    };
  }, [navigate, applyLaunchState]);

  // Waiting only waits: a session/timer is created after teacher Start (or
  // when the scheduled window opens), never just because this page loaded.
  // Poll so a missed socket event or schedule opening still lets us in.
  const checkForExam = useCallback(async () => {
    try {
      const res = await api.get('/exam/active/current');
      consecutiveFailures.current = 0;
      if (!res.data) return;
      const examId = res.data._id || res.data.id;
      if (examId && examId !== activeExamIdRef.current) {
        activeExamIdRef.current = examId;
        setActiveExamId(examId);
      }
      getSocket().emit(SOCKET_EVENTS.WAITING_JOIN, { examId });
      if (res.data.launchedAt) {
        // Launched room: show/refresh identity screen via launch-state poll;
        // never auto-start — student presses Start after teacher Start.
        try {
          const launchRes = await api.get(`/exam/${examId}/launch-state`);
          const state = launchRes.data as LaunchState;
          if (!launchStateRef.current || launchStateRef.current.examId !== examId || !launchStateRef.current.launched) {
            applyLaunchState(state);
          } else {
            setLaunchState(state);
          }
        } catch {
          // Poll again in 5s; socket launch event is the primary path.
        }
        return;
      }
      const scheduleOpen =
        !!res.data.scheduledStartAt && Date.parse(res.data.scheduledStartAt) <= Date.now();
      if (!res.data.startedAt && !scheduleOpen) return;
      const sessionRes = await api.post(`/exam/${res.data._id || res.data.id}/session/start`);
      const sid = sessionRes.data._id || sessionRes.data.id;
      setSessionId(sid);
      setDeviceError(null);
      const socket = getSocket();
      socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: sid });
      navigate(`/student/exam/${sid}`);
    } catch (error) {
      const { status, code, message } = getApiError(error);
      if (isDeviceAccessCode(code)) {
        // Full screen, but polling continues behind it: once the teacher
        // approves a PC transfer (or this PC is enrolled/approved), the
        // next poll enters the exam by itself. Retry checks immediately.
        setDeviceError({ code, message });
        return;
      }
      // One failed poll is normal (exam not started / transient). Repeated
      // failures mean the server is unreachable: say so once, keep polling.
      consecutiveFailures.current += 1;
      if (consecutiveFailures.current === 3 && status !== 401 && status !== 403) {
        toast.error('Cannot reach the server. Stay on this page — checking again automatically.', {
          duration: 7000,
        });
      }
    }
  }, [navigate, applyLaunchState]);

  useEffect(() => {
    void checkForExam();
    const interval = setInterval(() => void checkForExam(), 5000);
    return () => clearInterval(interval);
  }, [checkForExam]);

  // Poll my-seat so identity approval (and a seat reassignment) appears
  // without a refresh. No seating assigned = no card, existing flow intact.
  const checkMySeat = useCallback(async () => {
    const examId = activeExamIdRef.current;
    if (!examId) return null;
    try {
      const res = await api.get(`/exam/${examId}/my-seat`);
      const seat = res.data as MySeat;
      setMySeat(seat?.assigned ? seat : null);
      setSeatCheckError(false);
      return seat;
    } catch (error) {
      const { status, code } = getApiError(error);
      if (code === 'SEAT_WRONG_PC') {
        // Defensive: contract returns this in the body, but never swallow it.
        setMySeat((prev) => (prev ? { ...prev, onAssignedPc: false, code } : prev));
      } else if (status !== 401 && status !== 403 && status !== 404) {
        setSeatCheckError(true);
      }
      return null;
    }
  }, []);

  useEffect(() => {
    if (!activeExamId) return;
    void checkMySeat();
    const interval = setInterval(() => void checkMySeat(), 5000);
    return () => clearInterval(interval);
  }, [activeExamId, checkMySeat]);

  const onWrongPc = !!mySeat?.assigned && (mySeat.onAssignedPc === false || mySeat.code === 'SEAT_WRONG_PC');

  const retryDevice = async () => {
    if (retryingDevice) return;
    setRetryingDevice(true);
    try {
      const status = await checkDeviceStatus();
      // If this PC now looks fine, clear and try to enter right away. A
      // mismatch can still refuse (teacher has not approved yet); the poll
      // then brings the full screen back with the fresh code.
      if (status && (!status.enforcementActive || (status.enrolled && status.labNetworkAllowed !== false))) {
        setDeviceError(null);
      } else if (status?.code && isDeviceAccessCode(status.code)) {
        setDeviceError({ code: status.code });
      }
      await checkMySeat();
      await checkForExam();
    } finally {
      setRetryingDevice(false);
    }
  };

  useEffect(() => {
    api
      .get('/exam/results/published')
      .then((res) => setPublished(Array.isArray(res.data?.results) ? res.data.results : []))
      .catch((error) => {
        const { status } = getApiError(error);
        if (status !== 401 && status !== 403) {
          toast.error('Could not load your published results. Reload the page to try again.');
        }
      });
  }, []);

  const handleLaunchStart = async () => {
    if (!launchState || startingExam) return;
    setStartingExam(true);
    try {
      const res = await api.post(`/exam/${launchState.examId}/session/start`);
      const sid = res.data._id || res.data.id;
      setSessionId(sid);
      getSocket().emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: sid });
      navigate(`/student/exam/${sid}`);
    } catch (error) {
      const { code, message } = getApiError(error);
      if (isDeviceAccessCode(code)) setDeviceError({ code, message });
      else toast.error(message || 'Could not start the exam. Stay on this screen and try again.', { duration: 7000 });
    } finally {
      setStartingExam(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="exam-shell flex items-center justify-center p-4">
      <ConnectionBanner />
      <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-96 h-96 bg-indigo-600/5 rounded-full blur-3xl pointer-events-none" />

      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        className="exam-card max-w-md w-full text-center relative"
      >
        {/* Connection status */}
        <div className={`absolute top-4 right-4 flex items-center gap-1.5 text-xs ${connected ? 'text-green-700' : 'text-red-600'}`}>
          {connected ? <Wifi size={12} /> : <WifiOff size={12} />}
          {connected ? 'Connected' : 'Offline'}
        </div>

        {/* Logo */}
        <div className="w-16 h-16 rounded-2xl bg-brand-50 border border-brand-200 flex items-center justify-center mx-auto mb-6">
          <ShieldCheck className="w-8 h-8 text-brand-700" />
        </div>

        <h1 className="text-2xl font-bold mb-2">PROCTIFY</h1>
        <p className="text-slate-500 text-sm mb-8">Exam Portal</p>

        {/* Student Info */}
        <div className="bg-slate-50 rounded-xl p-4 mb-8 text-left">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-brand-50 flex items-center justify-center">
              <User className="w-5 h-5 text-brand-700" />
            </div>
            <div>
              <p className="font-semibold text-slate-900">{user?.name}</p>
              <p className="text-slate-500 text-xs">Roll: {user?.rollNo} · System {user?.systemNo}</p>
            </div>
          </div>
        </div>

        {/* This computer's enrollment: students/invigilators see problems
            before the exam starts, not as a surprise at Start. */}
        {deviceStatus?.enrolled && deviceStatus.device ? (
          <div className="mb-6 flex items-center justify-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-green-200 bg-green-50 px-3 py-1 text-xs font-medium text-green-800">
              <Monitor size={12} />
              {deviceStatus.device.name}
              {deviceStatus.device.labRoom ? ` · ${deviceStatus.device.labRoom}` : ''}
            </span>
            {deviceStatus.enforcementActive && deviceStatus.labNetworkAllowed === false && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-3 py-1 text-xs font-medium text-red-700">
                <AlertTriangle size={12} /> Not on the lab network
              </span>
            )}
          </div>
        ) : deviceStatus?.enforcementActive ? (
          <div
            role="alert"
            className="mb-6 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-left"
          >
            <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-800">
              <AlertTriangle size={14} /> This computer is not enrolled
            </p>
            <p className="mt-1 text-xs leading-relaxed text-amber-700">
              The exam can only run on an enrolled laboratory computer. Call the invigilator now —
              an admin must enroll this PC before the exam starts.
              {deviceStatus.labNetworkAllowed === false
                ? ' This connection is also outside the laboratory network.'
                : ''}
            </p>
            <button
              onClick={() => void checkDeviceStatus()}
              disabled={checkingDevice}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 hover:text-amber-900 disabled:opacity-50"
            >
              <RefreshCw size={12} className={checkingDevice ? 'animate-spin' : ''} />
              {checkingDevice ? 'Checking…' : 'Check again'}
            </button>
          </div>
        ) : deviceStatusError ? (
          <div role="alert" className="mb-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left">
            <p className="text-sm font-medium text-slate-700">
              Could not check whether this computer is enrolled.
            </p>
            <button
              onClick={() => void checkDeviceStatus()}
              disabled={checkingDevice}
              className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 hover:text-brand-800 disabled:opacity-50"
            >
              <RefreshCw size={12} className={checkingDevice ? 'animate-spin' : ''} />
              {checkingDevice ? 'Checking…' : 'Retry check'}
            </button>
          </div>
        ) : null}

        {mySeat?.assigned && <SeatIdentityCard seat={mySeat} />}

        {seatCheckError && !mySeat && (
          <div role="alert" className="mb-6 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-left">
            <p className="text-sm font-medium text-slate-700">Could not check your assigned seat.</p>
            <button
              onClick={() => void checkMySeat()}
              className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 hover:text-brand-800"
            >
              <RefreshCw size={12} /> Retry seat check
            </button>
          </div>
        )}

        {published.length > 0 && (
          <div className="bg-slate-50 rounded-xl p-4 mb-6 text-left">
            <p className="text-slate-500 text-xs uppercase tracking-wide mb-2">Published results</p>
            <div className="space-y-1.5">
              {published.slice(0, 5).map((result) => (
                <div key={result.sessionId} className="flex items-center justify-between gap-3 text-sm">
                  <span className="text-slate-900/80 truncate">{result.examTitle}</span>
                  <span className="text-brand-700 font-semibold shrink-0">{result.score} pts</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Waiting state */}
        {!examStarted ? (
          <div>
            <motion.div
              animate={{ scale: [1, 1.05, 1] }}
              transition={{ repeat: Infinity, duration: 2 }}
              className="w-16 h-16 mx-auto mb-4"
            >
              <Clock className="w-full h-full text-brand-700 opacity-60" />
            </motion.div>
            <h2 className="text-xl font-semibold mb-2">Waiting for Exam{dots}</h2>
            <p className="text-slate-500 text-sm">Your teacher will start the exam shortly.</p>
            <p className="text-slate-400 text-xs mt-2">Stay on this tab. Switching will be detected.</p>
          </div>
        ) : (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
          >
            <div className="w-16 h-16 mx-auto mb-4 bg-green-50 rounded-full flex items-center justify-center">
              <ShieldCheck className="w-8 h-8 text-green-700" />
            </div>
            <h2 className="text-xl font-bold text-green-700 mb-2">Exam Starting!</h2>
            <p className="text-slate-500 text-sm">Redirecting to exam...</p>
          </motion.div>
        )}

        <button onClick={handleLogout} className="mt-8 text-slate-400 hover:text-slate-500 text-xs flex items-center gap-1.5 mx-auto transition-colors">
          <LogOut size={12} /> Logout
        </button>
      </motion.div>

      {launchState?.launched && !deviceError && (
        <LaunchScreen
          state={launchState}
          fullscreen={launchFullscreen}
          starting={startingExam}
          onEnterFullscreen={() => void enterLaunchFullscreen(launchState.examId)}
          onStart={() => void handleLaunchStart()}
        />
      )}

      {deviceError ? (
        <DeviceAccessError
          code={deviceError.code}
          message={deviceError.message}
          detail={
            mySeat?.assigned
              ? `Your assigned seat: Seat ${mySeat.seatNo} · ${mySeat.deviceName || mySeat.deviceId}`
              : undefined
          }
          onRetry={() => void retryDevice()}
          retrying={retryingDevice}
        />
      ) : onWrongPc && mySeat ? (
        <DeviceAccessError
          code="SEAT_WRONG_PC"
          detail={`Your assigned seat: Seat ${mySeat.seatNo} · ${mySeat.deviceName || mySeat.deviceId} — ${mySeat.name} (${mySeat.rollNo})`}
          onRetry={() => void retryDevice()}
          retrying={retryingDevice}
        />
      ) : null}
    </div>
  );
}
