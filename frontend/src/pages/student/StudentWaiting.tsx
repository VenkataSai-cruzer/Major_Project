import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ShieldCheck, Clock, User, Wifi, WifiOff, LogOut } from 'lucide-react';
import { useAuth } from '../../hooks/useAuth';
import { getSocket } from '../../lib/socket';
import api from '../../lib/api';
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

  useEffect(() => {
    const interval = setInterval(() => setDots((d) => (d.length < 3 ? d + '.' : '')), 600);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    socket.on(SOCKET_EVENTS.EXAM_START, async (data: { examId: string }) => {
      toast.success('Exam is starting!');
      setExamStarted(true);
      try {
        const res = await api.post(`/exam/${data.examId}/session/start`);
        const sid = res.data._id || res.data.id;
        setSessionId(sid);
        socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: sid });
        setTimeout(() => navigate(`/student/exam/${sid}`), 1500);
      } catch {
        toast.error('Failed to start session');
      }
    });

    return () => {
      socket.off('connect');
      socket.off('disconnect');
      socket.off(SOCKET_EVENTS.EXAM_START);
    };
  }, [navigate]);

  // Waiting only waits: a session/timer is created after teacher Start (or
  // when the scheduled window opens), never just because this page loaded.
  // Poll so a missed socket event or schedule opening still lets us in.
  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const res = await api.get('/exam/active/current');
        if (cancelled || !res.data) return;
        const scheduleOpen =
          !!res.data.scheduledStartAt && Date.parse(res.data.scheduledStartAt) <= Date.now();
        if (!res.data.startedAt && !scheduleOpen) return;
        const sessionRes = await api.post(`/exam/${res.data._id || res.data.id}/session/start`);
        if (cancelled) return;
        const sid = sessionRes.data._id || sessionRes.data.id;
        setSessionId(sid);
        const socket = getSocket();
        socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: sid });
        navigate(`/student/exam/${sid}`);
      } catch { /* not started yet, or session already handled */ }
    };
    check();
    const interval = setInterval(check, 5000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [navigate]);

  useEffect(() => {
    api
      .get('/exam/results/published')
      .then((res) => setPublished(Array.isArray(res.data?.results) ? res.data.results : []))
      .catch(() => {});
  }, []);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="exam-shell flex items-center justify-center p-4">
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
    </div>
  );
}
