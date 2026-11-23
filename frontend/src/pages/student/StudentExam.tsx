import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldCheck, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import { getSocket } from '../../lib/socket';
import api from '../../lib/api';
import { SOCKET_EVENTS } from '../../../../shared/types';
import Timer from '../../components/ui/Timer';
import DifficultyBadge from '../../components/ui/DifficultyBadge';
import LevelUpOverlay from '../../components/student/LevelUpOverlay';
import ViolationWarning from '../../components/student/ViolationWarning';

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
  correctOption: number;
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

  const questionStartTime = useRef(Date.now());
  const heartbeatInterval = useRef<ReturnType<typeof setInterval> | null>(null);

  // ─── Anti-Cheat Setup ─────────────────────────────────────────────────────
  const sendViolation = useCallback((violationType: string, details?: string) => {
    // Identity is bound to the authenticated socket server-side; only the event
    // type and optional details are sent from the client.
    const socket = getSocket();
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType, details });
    setViolationCount((c) => c + 1);
    setViolationWarning(violationType.replace(/_/g, ' '));
    setTimeout(() => setViolationWarning(null), 4000);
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
    const onSelect = (e: Event) => { e.preventDefault(); };

    // ─── Keyboard shortcuts ──────────────────────────────────────────────────
    const handleKeyDown = (e: KeyboardEvent) => {
      // F12
      if (e.key === 'F12') { e.preventDefault(); sendViolation('DEVTOOLS_OPEN'); return; }
      // PrintScreen
      if (e.key === 'PrintScreen') { e.preventDefault(); sendViolation('SCREENSHOT_ATTEMPT'); return; }
      // Ctrl+C/X/U/S/A
      if (e.ctrlKey || e.metaKey) {
        if (['c', 'x', 'u', 's', 'a', 'p'].includes(e.key.toLowerCase())) {
          e.preventDefault();
          sendViolation('KEYBOARD_SHORTCUT', `Ctrl+${e.key.toUpperCase()}`);
          return;
        }
        // Ctrl+Shift+I/J/C (devtools)
        if (e.shiftKey && ['i', 'j', 'c'].includes(e.key.toLowerCase())) {
          e.preventDefault();
          sendViolation('DEVTOOLS_OPEN', `Ctrl+Shift+${e.key.toUpperCase()}`);
          return;
        }
      }
    };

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
    window.addEventListener('storage', handleStorage);

    return () => {
      clearInterval(devToolsCheck);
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
      window.removeEventListener('storage', handleStorage);
      localStorage.removeItem(channelKey);
    };
  }, [sendViolation, sessionId]);

  // ─── Socket connection ────────────────────────────────────────────────────
  useEffect(() => {
    const socket = getSocket();
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });

    socket.on(SOCKET_EVENTS.NEXT_QUESTION, (data: { question: Question }) => {
      setQuestion(data.question);
      setSelected(null);
      setAnswered(false);
      setResult(null);
      questionStartTime.current = Date.now();
      setQuestionCount((c) => c + 1);
    });

    socket.on('exam:answer_result', (data: AnswerResult) => {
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
      toast('Exam paused by teacher', { icon: '⏸️' });
    });

    socket.on(SOCKET_EVENTS.EXAM_RESUME, () => {
      setIsPaused(false);
      toast.success('Exam resumed');
    });

    socket.on(SOCKET_EVENTS.EXAM_FORCE_SUBMIT, (data: { reason?: string }) => {
      toast(data?.reason === 'timeout' ? 'Time is up!' : 'Exam submitted', { icon: '📤' });
      navigate(`/student/complete/${sessionId}`);
    });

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

    socket.on('answer:error', (data: { code?: string }) => {
      toast.error(
        data?.code === 'EXAM_TIME_EXPIRED'
          ? 'Time is up. Your examination has been submitted.'
          : 'That answer was not accepted.'
      );
    });

    // Heartbeat every second
    heartbeatInterval.current = setInterval(() => {
      socket.emit(SOCKET_EVENTS.HEARTBEAT);
    }, 1000);

    return () => {
      socket.off(SOCKET_EVENTS.NEXT_QUESTION);
      socket.off('exam:answer_result');
      socket.off(SOCKET_EVENTS.EXAM_PAUSE);
      socket.off(SOCKET_EVENTS.EXAM_RESUME);
      socket.off(SOCKET_EVENTS.EXAM_FORCE_SUBMIT);
      socket.off('exam:warning');
      socket.off('answer:error');
      socket.off(SOCKET_EVENTS.TIME_UPDATE);
      if (heartbeatInterval.current) clearInterval(heartbeatInterval.current);
    };
  }, [sessionId, currentLevel, navigate]);

  // Structured per-examination instructions, served only to the session owner.
  useEffect(() => {
    if (!sessionId) return;
    api
      .get(`/exam/session/${sessionId}`)
      .then((res) => {
        const text = res.data?.examId?.instructions;
        if (typeof text === 'string' && text.trim()) setInstructions(text.trim());
      })
      .catch(() => {});
  }, [sessionId]);

  const handleSubmitAnswer = () => {
    if (selected === null || answered) return;
    const socket = getSocket();
    const timeTaken = Math.floor((Date.now() - questionStartTime.current) / 1000);
    socket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId,
      questionId: (question as any)._id || (question as any).id,
      selectedOption: selected,
      timeTaken,
    });
  };

  const levelColors: Record<string, string> = {
    easy: 'from-emerald-900/30 to-emerald-800/10',
    medium: 'from-amber-900/30 to-amber-800/10',
    hard: 'from-red-900/30 to-red-800/10',
  };

  return (
    <div className={`min-h-screen flex flex-col no-select bg-gradient-to-br ${levelColors[currentLevel]} transition-all duration-700`}>
      {/* Overlays */}
      <AnimatePresence>
        {showLevelUp && <LevelUpOverlay from={prevLevel} to={currentLevel} />}
        {violationWarning && <ViolationWarning type={violationWarning} count={violationCount} />}
        {paused && (
          <motion.div
            initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center backdrop-blur-sm"
          >
            <div className="text-center">
              <div className="text-6xl mb-4">⏸️</div>
              <h2 className="text-3xl font-bold text-white">Exam Paused</h2>
              <p className="text-white/50 mt-2">Waiting for teacher to resume...</p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Header */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/[0.07] bg-navy-950/70 px-6 py-3 backdrop-blur-xl">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-400/25 bg-indigo-500/15">
            <ShieldCheck size={16} className="text-indigo-300" />
          </span>
          <span className="text-sm font-semibold tracking-tight text-white">PROCTIFY</span>
          <span className="text-white/20">·</span>
          <DifficultyBadge level={currentLevel} />
        </div>
        <div className="flex items-center gap-4">
          <div className="text-white/60 text-sm">
            Q{questionCount} · <span className="text-white font-semibold">{score} pts</span>
          </div>
          {violationCount > 0 && (
            <div className="flex items-center gap-1.5 bg-red-500/15 border border-red-500/30 rounded-full px-3 py-1 text-xs text-red-400">
              <AlertTriangle size={11} />
              {violationCount} violation{violationCount !== 1 ? 's' : ''}
            </div>
          )}
          <Timer seconds={timeRemaining} onExpire={() => navigate(`/student/complete/${sessionId}`)} />
        </div>
      </header>

      {instructions && showInstructions && (
        <div className="px-6 pt-4">
          <div className="max-w-3xl mx-auto card border-indigo-500/30 bg-indigo-500/5 py-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-indigo-200 text-sm">Examination instructions</p>
                <p className="text-white/60 text-sm mt-1 whitespace-pre-line">{instructions}</p>
              </div>
              <button
                onClick={() => setShowInstructions(false)}
                className="text-white/40 hover:text-white text-xs shrink-0"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Question Area */}
      <main className="flex-1 flex items-center justify-center p-8">
        {question ? (
          <motion.div
            key={question._id}
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: 'spring', stiffness: 200, damping: 20 }}
            className="w-full max-w-2xl"
          >
            {/* Topic */}
            <p className="text-white/30 text-sm mb-2 text-center">{question.topic}</p>

            {/* Question */}
                        <div className="card mb-6 text-center">
              <p className="text-xl font-medium leading-relaxed text-white">{question.text}</p>
              <p className="mt-4 text-[11px] uppercase tracking-[0.14em] text-slate-500">
                {question.points} points
              </p>
            </div>

            {/* Options */}
            <div className="grid grid-cols-1 gap-3 mb-6">
              {question.options.map((opt, i) => {
                let optStyle =
                  'border-white/[0.10] bg-white/[0.035] hover:border-indigo-400/45 hover:bg-indigo-500/[0.08]';
                if (selected === i && !answered)
                  optStyle =
                    'border-indigo-400/70 bg-indigo-500/15 shadow-[0_0_0_1px_rgba(129,140,248,0.35),0_12px_30px_-18px_rgba(99,102,241,0.9)]';
                if (answered) {
                  if (i === result?.correctOption)
                    optStyle = 'border-emerald-400/60 bg-emerald-500/12 text-emerald-100';
                  else if (i === selected && i !== result?.correctOption)
                    optStyle = 'border-red-400/60 bg-red-500/12 text-red-100';
                  else optStyle = 'border-white/[0.04] opacity-45';
                }

                return (
                  <motion.button
                    key={i}
                    whileHover={!answered ? { scale: 1.01 } : {}}
                    whileTap={!answered ? { scale: 0.99 } : {}}
                    onClick={() => !answered && setSelected(i)}
                    className={`flex w-full items-center gap-4 rounded-xl border p-4 text-left transition-all duration-200 ease-smooth ${optStyle}`}
                    disabled={answered}
                  >
                    <span className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center text-sm font-bold flex-shrink-0">
                      {['A', 'B', 'C', 'D'][i]}
                    </span>
                    <span className="text-white">{opt}</span>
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
                  className="bg-indigo-500/10 border border-indigo-500/30 rounded-xl p-4 mb-4 text-sm text-indigo-200"
                >
                  <span className="font-semibold">Explanation: </span>{result.explanation}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Submit / Next */}
            {!answered ? (
              <button
                onClick={handleSubmitAnswer}
                disabled={selected === null}
                className="btn-primary w-full text-lg py-4"
              >
                Submit Answer
              </button>
            ) : (
              <div className={`text-center py-3 rounded-xl font-semibold ${result?.isCorrect ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'}`}>
                {result?.isCorrect
                  ? `✓ Correct! +${result.pointsEarned} points`
                  : result && result.pointsEarned < 0
                    ? `✗ Incorrect. ${result.pointsEarned} points (negative marking)`
                    : '✗ Incorrect. Next question loading...'}
              </div>
            )}
          </motion.div>
        ) : (
          <div className="text-center text-white/30">
            <div className="w-16 h-16 border-4 border-indigo-900 border-t-indigo-500 rounded-full animate-spin mx-auto mb-4" />
            <p>Loading question...</p>
          </div>
        )}
      </main>

      {/* Level progress bar */}
      <div className="h-1 bg-white/5 flex">
        <motion.div
          className={`h-full transition-colors ${currentLevel === 'easy' ? 'bg-emerald-500' : currentLevel === 'medium' ? 'bg-amber-500' : 'bg-red-500'}`}
          style={{ width: `${currentLevel === 'easy' ? 33 : currentLevel === 'medium' ? 66 : 100}%` }}
          layout
        />
      </div>
    </div>
  );
}
