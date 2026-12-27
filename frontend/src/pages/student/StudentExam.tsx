import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldCheck, AlertTriangle, CheckCircle2, PauseCircle } from 'lucide-react';
import toast from 'react-hot-toast';
import { getSocket } from '../../lib/socket';
import api, { getApiError } from '../../lib/api';
import { isDeviceAccessCode } from '../../lib/device';
import DeviceAccessError from '../../components/student/DeviceAccessError';
import { SOCKET_EVENTS } from '../../../../shared/types';
import Timer from '../../components/ui/Timer';
import DifficultyBadge from '../../components/ui/DifficultyBadge';
import LevelUpOverlay from '../../components/student/LevelUpOverlay';
import ViolationWarning from '../../components/student/ViolationWarning';
import ConnectionBanner from '../../components/ui/ConnectionBanner';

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

interface AnswerResult {
  isCorrect: boolean;
  pointsEarned: number;
  revealAnswers?: boolean;
  correctOption?: number;
  explanation?: string;
  newLevel: 'easy' | 'medium' | 'hard';
  newScore: number;
}

export default function StudentExam() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();

  const [question, setQuestion] = useState<Question | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [answered, setAnswered] = useState(false);
  const [result, setResult] = useState<AnswerResult | null>(null);
  const [currentLevel, setCurrentLevel] = useState<'easy' | 'medium' | 'hard'>('easy');
  const [score, setScore] = useState(0);
  const [questionCount, setQuestionCount] = useState(0);
  const [timeRemaining, setTimeRemaining] = useState(3600);
  const [paused, setIsPaused] = useState(false);
  const [showLevelUp, setShowLevelUp] = useState(false);
  const [prevLevel, setPrevLevel] = useState<'easy' | 'medium' | 'hard'>('easy');
  const [violationWarning, setViolationWarning] = useState<string | null>(null);
  const [violationCount, setViolationCount] = useState(0);
  const [instructions, setInstructions] = useState('');
  const [showInstructions, setShowInstructions] = useState(true);
  // Auto-save feedback: students must see that an answer is safely on the server.
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [violationThreshold, setViolationThreshold] = useState(3);
  const [joinError, setJoinError] = useState<string | null>(null);
  // Device/network/workstation refusal: full screen + Retry, never toast-only.
  const [deviceError, setDeviceError] = useState<{ code: string; message?: string } | null>(null);
  const [retryingDevice, setRetryingDevice] = useState(false);
  const deviceRetryTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const questionStartTime = useRef(Date.now());
  const heartbeatInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const answerTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearAnswerTimeout = useCallback(() => {
    if (answerTimeout.current) clearTimeout(answerTimeout.current);
    answerTimeout.current = null;
  }, []);

  // ─── Anti-Cheat Setup ─────────────────────────────────────────────────────
  const focusIncident = useRef<{ id: string; at: number } | null>(null);
  const sendViolation = useCallback((violationType: string, details?: string) => {
    // Identity is bound to the authenticated socket server-side; only the event
    // type and optional details are sent from the client.
    // One tab switch fires blur + visibility + fullscreen together: give those
    // focus-loss events one incidentId so the server counts the incident once
    // even if a slow network spaces the events out.
    const FOCUS_LOSS = ['WINDOW_BLUR', 'TAB_SWITCH', 'FULLSCREEN_EXIT', 'ALT_TAB', 'WINDOWS_KEY', 'CLOSE_ATTEMPT'];
    let incidentId: string | undefined;
    if (FOCUS_LOSS.includes(violationType)) {
      const now = Date.now();
      if (!focusIncident.current || now - focusIncident.current.at > 2000) {
        focusIncident.current = {
          id: `${now}-${Math.random().toString(36).slice(2, 10)}`,
          at: now,
        };
      }
      incidentId = focusIncident.current.id;
    }
    const socket = getSocket();
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType, details, incidentId });
    // Count and warning come from the server (exam:violation_count): one
    // incident may fire several browser events but counts once, and the
    // count must survive refresh instead of restarting at zero.
  }, []);

  useEffect(() => {
    // ─── Fullscreen enforcement ──────────────────────────────────────────────
    const requestFS = () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    };
    requestFS();

    const handleFSChange = () => {
      if (!document.fullscreenElement) {
        sendViolation('FULLSCREEN_EXIT');
        setTimeout(requestFS, 500);
      }
    };

    // ─── Tab/Window visibility ──────────────────────────────────────────────
    const handleVisibility = () => {
      if (document.hidden) sendViolation('TAB_SWITCH');
    };
    const handleBlur = () => sendViolation('WINDOW_BLUR');

    // ─── Copy/Cut/Paste/Context ──────────────────────────────────────────────
    const blockAndLog = (type: string) => (e: Event) => { e.preventDefault(); sendViolation(type); };
    const onCopy = blockAndLog('COPY_ATTEMPT');
    const onCut = blockAndLog('CUT_ATTEMPT');
    const onPaste = blockAndLog('PASTE_ATTEMPT');
    const onContext = blockAndLog('RIGHT_CLICK');
    const onSelect = (e: Event) => { e.preventDefault(); sendViolation('TEXT_SELECTION'); };

    // ─── Keyboard shortcuts ──────────────────────────────────────────────────
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      // Windows / Meta key: opens the Start menu / leaves the exam window.
      if (e.key === 'Meta' || e.key === 'OS') {
        e.preventDefault();
        sendViolation('WINDOWS_KEY', 'Windows/Meta key pressed');
        return;
      }
      // Alt+Tab / Alt+F4: leave or close the exam window.
      if (e.altKey && key === 'tab') {
        e.preventDefault();
        sendViolation('ALT_TAB', 'Alt+Tab pressed');
        return;
      }
      if (e.altKey && key === 'f4') {
        e.preventDefault();
        sendViolation('CLOSE_ATTEMPT', 'Alt+F4 pressed');
        return;
      }
      // F12
      if (e.key === 'F12') { e.preventDefault(); sendViolation('DEVTOOLS_OPEN'); return; }
      // PrintScreen (also on keyup below: some keyboards only fire there)
      if (e.key === 'PrintScreen') { e.preventDefault(); sendViolation('SCREENSHOT_ATTEMPT'); return; }
      if (e.ctrlKey || e.metaKey) {
        // Close / new tab / new window attempts.
        if (key === 'w') { e.preventDefault(); sendViolation('CLOSE_ATTEMPT', 'Ctrl+W pressed'); return; }
        if (key === 't' || key === 'n') {
          e.preventDefault();
          sendViolation('NEW_TAB_ATTEMPT', `Ctrl+${key.toUpperCase()} pressed`);
          return;
        }
        if (key === 'p') { e.preventDefault(); sendViolation('PRINT_ATTEMPT', 'Ctrl+P pressed'); return; }
        if (['c', 'x', 'u', 's', 'a'].includes(key)) {
          e.preventDefault();
          sendViolation('KEYBOARD_SHORTCUT', `Ctrl+${key.toUpperCase()}`);
          return;
        }
        // Ctrl+Shift+I/J/C (devtools), Ctrl+Shift+S (screenshot tool)
        if (e.shiftKey && ['i', 'j', 'c'].includes(key)) {
          e.preventDefault();
          sendViolation('DEVTOOLS_OPEN', `Ctrl+Shift+${key.toUpperCase()}`);
          return;
        }
        if (e.shiftKey && key === 's') {
          e.preventDefault();
          sendViolation('SCREENSHOT_ATTEMPT', 'Ctrl+Shift+S pressed');
          return;
        }
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') sendViolation('SCREENSHOT_ATTEMPT', 'PrintScreen released');
    };

    // Multiple monitors (Chrome screen.isExtended where available).
    let multiMonitorReported = false;
    const checkMultiMonitor = () => {
      const extended = (window.screen as unknown as { isExtended?: boolean }).isExtended;
      if (extended && !multiMonitorReported) {
        multiMonitorReported = true;
        sendViolation('MULTI_MONITOR', 'Extended/multiple display detected');
      }
    };
    checkMultiMonitor();
    const multiMonitorCheck = setInterval(checkMultiMonitor, 10000);

    // ─── DevTools detection (window size method) ────────────────────────────
    let devToolsCheck: ReturnType<typeof setInterval>;
    const THRESHOLD = 160;
    const checkDevTools = () => {
      const widthDiff = window.outerWidth - window.innerWidth;
      const heightDiff = window.outerHeight - window.innerHeight;
      if (widthDiff > THRESHOLD || heightDiff > THRESHOLD) {
        sendViolation('DEVTOOLS_OPEN', 'Window size delta detected');
      }
    };
    devToolsCheck = setInterval(checkDevTools, 3000);

    // ─── Multi-tab detection ────────────────────────────────────────────────
    const channelKey = `sa_exam_${sessionId}`;
    localStorage.setItem(channelKey, Date.now().toString());
    const handleStorage = (e: StorageEvent) => {
      if (e.key === channelKey) sendViolation('MULTI_TAB');
    };

    // Register all listeners
    document.addEventListener('fullscreenchange', handleFSChange);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCut);
    document.addEventListener('paste', onPaste);
    document.addEventListener('contextmenu', onContext);
    document.addEventListener('selectstart', onSelect);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);
    window.addEventListener('storage', handleStorage);

    return () => {
      clearInterval(devToolsCheck);
      clearInterval(multiMonitorCheck);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      document.removeEventListener('fullscreenchange', handleFSChange);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCut);
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('contextmenu', onContext);
      document.removeEventListener('selectstart', onSelect);
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('storage', handleStorage);
      localStorage.removeItem(channelKey);
    };
  }, [sendViolation, sessionId]);

  // ─── Socket connection ────────────────────────────────────────────────────
  useEffect(() => {
    const socket = getSocket();
    // Join on every (re)connect: after a drop the new server-side socket is
    // not in the session, so without re-joining no question/result arrives
    // and the exam looks frozen. The server re-sends pause state + the
    // currently served question on join.
    const onConnect = () => socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    if (socket.connected) onConnect();
    socket.on('connect', onConnect);

    const onConnectError = (error: Error) => {
      if (isDeviceAccessCode(error?.message)) {
        setRetryingDevice(false);
        setDeviceError({ code: error.message });
      }
    };
    socket.on('connect_error', onConnectError);

    socket.on(SOCKET_EVENTS.NEXT_QUESTION, (data: { question: Question }) => {
      setJoinError(null);
      setDeviceError(null);
      setRetryingDevice(false);
      if (deviceRetryTimeout.current) clearTimeout(deviceRetryTimeout.current);
      setQuestion(data.question);
      setSelected(null);
      setAnswered(false);
      setResult(null);
      questionStartTime.current = Date.now();
      setQuestionCount((c) => c + 1);
    });

    socket.on('exam:answer_result', (data: AnswerResult) => {
      clearAnswerTimeout();
      setSaving(false);
      setSavedAt(Date.now());
      setResult(data);
      setAnswered(true);
      if (data.newLevel !== currentLevel) {
        if (data.newLevel > currentLevel || (currentLevel === 'easy' && data.newLevel === 'medium') || (currentLevel === 'medium' && data.newLevel === 'hard')) {
          setPrevLevel(currentLevel);
          setShowLevelUp(true);
          setTimeout(() => setShowLevelUp(false), 3000);
        }
        setCurrentLevel(data.newLevel);
      }
      setScore(data.newScore);
    });

    socket.on(SOCKET_EVENTS.EXAM_PAUSE, () => {
      setIsPaused(true);
      toast('Exam paused by teacher');
    });

    socket.on(SOCKET_EVENTS.EXAM_RESUME, () => {
      setIsPaused(false);
      toast.success('Exam resumed');
    });

    socket.on(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, (data: { reason?: string }) => {
      toast(data?.reason === 'timeout' ? 'Time is up!' : 'Exam submitted', { icon: '📤' });
      navigate(`/student/complete/${sessionId}`);
    });

    socket.on(
      'exam:violation_count',
      (data: { violationCount?: number; counted?: boolean; violationType?: string }) => {
        if (typeof data?.violationCount === 'number') setViolationCount(data.violationCount);
        if (data?.counted && data.violationType) {
          setViolationWarning(data.violationType.replace(/_/g, ' '));
          setTimeout(() => setViolationWarning(null), 4000);
        }
      }
    );

    socket.on('exam:warning', (data: { message: string }) => {
      toast.error(data.message, { duration: 6000 });
    });

    // Time always comes from the server deadline; the client never decides it.
    socket.on(
      SOCKET_EVENTS.TIME_UPDATE,
      (data: { timeRemaining?: number; remainingSeconds?: number }) => {
        const authoritative =
          typeof data?.remainingSeconds === 'number' ? data.remainingSeconds : data?.timeRemaining;
        if (typeof authoritative === 'number') setTimeRemaining(Math.max(0, authoritative));
      }
    );

    socket.on('session:error', (data: { code?: string; message?: string }) => {
      setRetryingDevice(false);
      if (deviceRetryTimeout.current) clearTimeout(deviceRetryTimeout.current);
      if (isDeviceAccessCode(data?.code)) {
        setDeviceError({ code: data.code, message: data.message });
        return;
      }
      const messages: Record<string, string> = {
        EXAM_SESSION_ACTIVE_ELSEWHERE:
          'This exam is already open in another window or login. Close the other window, then reload this page.',
        SESSION_UNDER_REVIEW:
          'Your examination is under review. Ask your teacher to release it, then reload this page.',
        FORBIDDEN: 'This examination session does not belong to your account.',
      };
      const message = messages[data?.code || ''] || 'Could not join the examination session. Reload the page to try again.';
      setJoinError(message);
      toast.error(message, { duration: 8000 });
    });

    socket.on('answer:error', (data: { code?: string; message?: string }) => {
      // The answer was NOT saved: stop the "Saving…" state so the student
      // can retry instead of being stuck or double-submitting.
      clearAnswerTimeout();
      setSaving(false);
      if (isDeviceAccessCode(data?.code)) {
        // e.g. this PC was revoked mid-exam, or the session is bound to the
        // PC that just failed: full screen so the student gets help and a
        // teacher-approved transfer instead of silently losing answers.
        setDeviceError({ code: data.code, message: data.message });
        return;
      }
      const messages: Record<string, string> = {
        EXAM_TIME_EXPIRED: 'Time is up. Your examination has been submitted.',
        EXAM_PAUSED: 'The exam is paused by your teacher. Your answer was not saved yet.',
        EXAM_STOPPED: 'The exam has been stopped. Your answer was not saved.',
        ALREADY_ANSWERED: 'That question was already answered. Wait for the next question.',
        QUESTION_NOT_SERVED: 'That answer was not accepted. Reload the page to get the current question.',
      };
      toast.error(messages[data?.code || ''] || 'That answer was not accepted. Please try again.', {
        duration: 6000,
      });
    });

    // Heartbeat every second
    heartbeatInterval.current = setInterval(() => {
      socket.emit(SOCKET_EVENTS.HEARTBEAT);
    }, 1000);

    return () => {
      socket.off('connect', onConnect);
      socket.off('connect_error', onConnectError);
      socket.off(SOCKET_EVENTS.NEXT_QUESTION);
      socket.off('exam:answer_result');
      socket.off(SOCKET_EVENTS.EXAM_PAUSE);
      socket.off(SOCKET_EVENTS.EXAM_RESUME);
      socket.off(SOCKET_EVENTS.EXAM_FORCE_SUBMIT);
      socket.off('exam:warning');
      socket.off('exam:violation_count');
      socket.off('answer:error');
      socket.off('session:error');
      socket.off(SOCKET_EVENTS.TIME_UPDATE);
      if (heartbeatInterval.current) clearInterval(heartbeatInterval.current);
    };
  }, [sessionId, currentLevel, navigate, clearAnswerTimeout]);

  // Structured per-examination instructions, served only to the session owner.
  useEffect(() => {
    if (!sessionId) return;
    api
      .get(`/exam/session/${sessionId}`)
      .then((res) => {
        if (typeof res.data?.violationCount === 'number') {
          setViolationCount(res.data.violationCount);
        }
        const threshold = Number(res.data?.examId?.violationThreshold);
        if (Number.isFinite(threshold) && threshold > 0) setViolationThreshold(threshold);
        const text = res.data?.examId?.instructions;
        if (typeof text === 'string' && text.trim()) setInstructions(text.trim());
      })
      .catch((error) => {
        const { code, message } = getApiError(error);
        if (isDeviceAccessCode(code)) {
          setDeviceError({ code, message });
          return;
        }
        toast.error('Could not load the examination instructions. Your exam itself is unaffected.', {
          duration: 6000,
        });
      });
  }, [sessionId]);

  // Ticks the "Saved n s ago" label without re-rendering the question.
  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const savedLabel = saving
    ? 'Saving…'
    : savedAt
      ? `Saved ${Math.max(0, Math.round((nowTick - savedAt) / 1000))}s ago`
      : 'Answers save automatically';

  // After the fix (PC enrolled/approved, teacher approved a transfer, back
  // on the lab network) re-join the session: the server re-sends the current
  // question, or refuses again with a fresh code for the full screen.
  const retryDevice = () => {
    if (retryingDevice) return;
    const socket = getSocket();
    if (!socket.connected) {
      toast.error('Not connected to the server yet. Wait for reconnection, then press Retry again.', {
        duration: 7000,
      });
      socket.connect();
      return;
    }
    setRetryingDevice(true);
    if (deviceRetryTimeout.current) clearTimeout(deviceRetryTimeout.current);
    deviceRetryTimeout.current = setTimeout(() => {
      setRetryingDevice(false);
      toast.error('No response from the server. Check the connection and press Retry again.', {
        duration: 7000,
      });
    }, 8000);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
  };

  const handleSubmitAnswer = () => {
    if (selected === null || answered || saving) return;
    const socket = getSocket();
    if (!socket.connected) {
      toast.error('Not connected. Your answer is not saved yet — wait for reconnection, then press Save & Next again.', {
        duration: 7000,
      });
      return;
    }
    setSaving(true);
    clearAnswerTimeout();
    // No result and no error in 10s = say so and allow a retry, instead of
    // "Saving…" forever (e.g. session no longer active server-side).
    answerTimeout.current = setTimeout(() => {
      setSaving(false);
      toast.error('No response from the server. Your answer may not be saved — press Save & Next to try again.', {
        duration: 8000,
      });
    }, 10000);
    const timeTaken = Math.floor((Date.now() - questionStartTime.current) / 1000);
    socket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId,
      questionId: (question as any)._id || (question as any).id,
      selectedOption: selected,
      timeTaken,
    });
  };

  return (
    <div className="exam-shell flex flex-col no-select">
      <ConnectionBanner />
      {deviceError && (
        <DeviceAccessError
          code={deviceError.code}
          message={deviceError.message}
          onRetry={retryDevice}
          retrying={retryingDevice}
        />
      )}
      {/* Overlays */}
      <AnimatePresence>
        {showLevelUp && <LevelUpOverlay from={prevLevel} to={currentLevel} />}
        {violationWarning && (
          <ViolationWarning
            type={violationWarning}
            count={violationCount}
            threshold={violationThreshold}
          />
        )}
        {paused && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center backdrop-blur-sm"
          >
            <div className="exam-card px-10 py-8 text-center">
              <PauseCircle className="mx-auto mb-3 h-12 w-12 text-slate-400" aria-hidden />
              <h2 className="text-2xl font-semibold text-slate-900">Exam paused</h2>
              <p className="mt-2 text-sm text-slate-500">Waiting for your invigilator to resume…</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Header */}
      <header className="exam-header sticky top-0 z-30 px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 ring-1 ring-white/25">
              <ShieldCheck size={16} className="text-white" />
            </span>
            <div className="leading-tight">
              <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-white/70">SecureAssess</p>
              <p className="text-sm font-semibold text-white">Examination</p>
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <span
              className="hidden items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-white/80 sm:flex"
              aria-live="polite"
            >
              <CheckCircle2 size={12} className={saving ? 'animate-pulse text-white' : 'text-green-300'} />
              {savedLabel}
            </span>
            <Timer
              tone="light"
              seconds={timeRemaining}
              onExpire={() => navigate(`/student/complete/${sessionId}`)}
            />
          </div>
        </div>
      </header>

      <div className="border-b border-slate-200 bg-white/80">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-2 text-xs text-slate-500 sm:px-6">
          <div className="flex items-center gap-2">
            <DifficultyBadge level={currentLevel} />
            <span className="text-slate-300">·</span>
            <span>Question {questionCount}</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="font-semibold text-slate-700">{score} pts</span>
            {violationCount > 0 && (
              <span
                className={`flex items-center gap-1 font-medium ${
                  violationCount >= violationThreshold ? 'text-red-600' : 'text-amber-600'
                }`}
              >
                <AlertTriangle size={11} />
                {violationCount} warning{violationCount === 1 ? '' : 's'}
              </span>
            )}
          </div>
        </div>
      </div>

      {instructions && showInstructions && (
        <div className="px-6 pt-4">
          <div className="exam-card mx-auto max-w-3xl border-brand-200 bg-brand-50/70 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-brand-800">Examination instructions</p>
                <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{instructions}</p>
              </div>
              <button
                onClick={() => setShowInstructions(false)}
                className="shrink-0 text-xs text-slate-500 transition-colors hover:text-slate-800"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Question Area */}
      <main className="flex-1 overflow-y-auto p-4 sm:p-8"><div className="mx-auto flex min-h-full w-full max-w-2xl items-center">
        {question ? (
          <motion.div
            key={question._id}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="w-full max-w-2xl"
          >
            {/* Topic */}
            <p className="mb-2 text-center text-xs font-medium uppercase tracking-[0.12em] text-slate-400">
              {question.topic}
            </p>

            {/* Question */}
                        <div className="exam-card mb-6 px-6 py-7 text-center">
              <p className="text-xl font-medium leading-relaxed text-slate-900">{question.text}</p>
              <p className="mt-4 text-[11px] uppercase tracking-[0.14em] text-slate-500">
                {question.points} points
              </p>
            </div>

            {/* Options */}
            <div className="grid grid-cols-1 gap-3 mb-6">
              {question.options.map((opt, i) => {
                let optStyle = 'exam-option';
                if (selected === i && !answered) optStyle = 'exam-option exam-option-selected';
                if (answered && result?.revealAnswers) {
                  if (i === result?.correctOption) optStyle = 'exam-option exam-option-correct';
                  else if (i === selected && i !== result?.correctOption)
                    optStyle = 'exam-option exam-option-wrong';
                  else optStyle = 'exam-option opacity-50';
                } else if (answered && i === selected) {
                  optStyle = 'exam-option exam-option-selected';
                }

                return (
                  <motion.button
                    key={i}
                    whileHover={!answered ? { scale: 1.002 } : {}}
                    whileTap={!answered ? { scale: 0.99 } : {}}
                    onClick={() => !answered && setSelected(i)}
                    className={optStyle}
                    disabled={answered}
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-sm font-bold text-slate-600">
                      {['A', 'B', 'C', 'D'][i]}
                    </span>
                    <span className="text-slate-800">{opt}</span>
                  </motion.button>
                );
              })}
            </div>

            {/* Explanation */}
            <AnimatePresence>
              {answered && result?.explanation && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  className="mb-4 rounded-xl border border-brand-200 bg-brand-50 p-4 text-sm text-brand-900"
                >
                  <span className="font-semibold">Explanation: </span>{result.explanation}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Submit / Next */}
            {!answered ? (
              <button
                onClick={handleSubmitAnswer}
                disabled={selected === null || saving}
                className="exam-btn w-full text-base"
              >
                Save &amp; Next
              </button>
            ) : (
              result?.revealAnswers ? (
                <div className={`rounded-xl py-3 text-center font-semibold ${result?.isCorrect ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}>
                  {result?.isCorrect
                    ? `✓ Correct! +${result.pointsEarned} points`
                    : result && result.pointsEarned < 0
                      ? `✗ Incorrect. ${result.pointsEarned} points (negative marking)`
                      : '✗ Incorrect. Next question loading...'}
                </div>
              ) : (
                <div className="rounded-xl bg-slate-50 py-3 text-center font-semibold text-slate-700">
                  Answer saved. Next question loading...
                </div>
              )
            )}
          </motion.div>
        ) : (
          joinError ? (
            <div className="exam-card mx-auto w-full max-w-md px-8 py-8 text-center" role="alert">
              <AlertTriangle className="mx-auto mb-3 text-red-600" size={28} />
              <p className="text-sm font-medium text-slate-800">{joinError}</p>
              <button onClick={() => window.location.reload()} className="exam-btn mt-5 w-full text-sm">
                Reload page
              </button>
            </div>
          ) : (
          <div className="mx-auto text-center text-slate-400">
            <div className="mx-auto mb-4 h-12 w-12 animate-spin rounded-full border-4 border-slate-200 border-t-brand-700" />
            <p className="text-sm">Loading question…</p>
          </div>
          )
        )}
        </div>
      </main>

      {/* Level progress bar */}
      <div className="flex h-1 bg-slate-200">
        <motion.div
          className={`h-full transition-colors ${currentLevel === 'easy' ? 'bg-emerald-500' : currentLevel === 'medium' ? 'bg-amber-500' : 'bg-red-500'}`}
          style={{ width: `${currentLevel === 'easy' ? 33 : currentLevel === 'medium' ? 66 : 100}%` }}
          layout
        />
      </div>
    </div>
  );
}
