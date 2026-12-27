import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Clock, Monitor, Play, RefreshCw } from 'lucide-react';
import api, { getApiError } from '../lib/api';
import { useAuth } from '../hooks/useAuth';
import StudentAvatar from '../components/ui/StudentAvatar';

/**
 * Student lobby — the only student entry screen. No login, no password,
 * no typing: this enrolled PC's seat assignment identifies the student,
 * so the lobby automatically shows their details and the exam. Start is
 * OFF ("Waiting for teacher to start") until the teacher presses Start
 * and the invigilator approves identity; the server re-checks all of it.
 */
interface LobbyState {
  state: 'unassigned' | 'waiting' | 'ready';
  message?: string;
  device: { name: string; deviceId: string; labRoom: string };
  examId?: string;
  canStart?: boolean;
  started?: boolean;
  identityApproved?: boolean;
  student?: {
    name: string;
    rollNo: string;
    photoUrl: string | null;
    seatNo: number | null;
    deviceName: string | null;
    labRoom: string | null;
  };
  exam?: {
    title: string;
    subject: string;
    durationSeconds: number;
    totalMarks: number;
    questionCount: number;
    instructions: string;
  };
}

export default function StudentLobbyPage() {
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const navigate = useNavigate();
  const { refreshProfile } = useAuth();
  const failures = useRef(0);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/lobby');
      failures.current = 0;
      setError(null);
      setLobby(res.data as LobbyState);
    } catch (err) {
      const { status, message } = getApiError(err);
      failures.current += 1;
      // Device/network refusal is a clear full-screen state, not a toast.
      if (status === 403) {
        setError(message || 'This computer is not enrolled for examinations. Call the invigilator.');
      } else if (failures.current >= 3) {
        setError('Cannot reach the server. Stay on this screen — checking again automatically, or call the invigilator.');
      }
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);

  const start = async () => {
    if (!lobby?.canStart || starting) return;
    setStarting(true);
    try {
      const res = await api.post('/lobby/start');
      await refreshProfile();
      const session = await api.post(`/exam/${res.data.examId}/session/start`);
      navigate(`/student/exam/${session.data._id || session.data.id}`, { replace: true });
    } catch (err) {
      const { message } = getApiError(err);
      toast.error(message || 'Could not start. Stay on this screen and call the invigilator.', { duration: 7000 });
      void load();
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-slate-100">
      <header className="bg-brand-900 text-white">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between px-6 py-4">
          <div>
            <p className="text-lg font-semibold leading-tight tracking-tight">SecureAssess</p>
            <p className="text-xs text-brand-200">Examination System</p>
          </div>
          {lobby?.device ? (
            <p className="inline-flex items-center gap-1.5 text-sm text-brand-100">
              <Monitor size={15} /> {lobby.device.name}
              {lobby.device.labRoom ? ` · ${lobby.device.labRoom}` : ''}
            </p>
          ) : null}
        </div>
      </header>

      <main className="flex flex-1 items-start justify-center px-4 py-10 sm:items-center">
        <section className="w-full max-w-[560px] rounded-lg border border-slate-200 bg-white shadow-sm">
          {error ? (
            <div className="px-7 py-8 text-center">
              <h1 className="text-lg font-semibold text-slate-900">Please call the invigilator</h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{error}</p>
              <button onClick={() => void load()} className="btn-secondary mt-5">
                <RefreshCw size={15} /> Check again
              </button>
            </div>
          ) : !lobby ? (
            <div className="px-7 py-10 text-center" role="status">
              <div className="skeleton mx-auto h-5 w-48" />
              <div className="skeleton mx-auto mt-4 h-4 w-64" />
              <p className="mt-5 text-sm text-slate-500">Loading your exam details…</p>
            </div>
          ) : lobby.state === 'unassigned' || !lobby.student || !lobby.exam ? (
            <div className="px-7 py-8 text-center">
              <p className="text-sm font-medium text-slate-500">{lobby.device.name}</p>
              <h1 className="mt-2 text-lg font-semibold text-slate-900">Waiting for seat assignment</h1>
              <p className="mt-2 text-sm text-slate-600">Please call the invigilator.</p>
              <button disabled className="btn-primary mt-6 w-full py-3" aria-disabled="true">
                <Clock size={16} /> Waiting for teacher to start
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-4 border-b border-slate-200 px-7 py-5">
                <StudentAvatar name={lobby.student.name} photoUrl={lobby.student.photoUrl} className="h-14 w-14 text-lg" />
                <div className="min-w-0">
                  <h1 className="truncate text-xl font-semibold text-slate-900">{lobby.student.name}</h1>
                  <p className="text-sm text-slate-600">
                    Registered No: {lobby.student.rollNo}
                    {lobby.student.seatNo ? ` · Seat ${lobby.student.seatNo}` : ''}
                    {lobby.student.deviceName ? ` · ${lobby.student.deviceName}` : ''}
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">
                    {lobby.identityApproved
                      ? 'Identity approved by invigilator'
                      : 'Show your ID card to the invigilator'}
                  </p>
                </div>
              </div>
              <div className="px-7 py-5">
                <h2 className="text-base font-semibold text-slate-900">{lobby.exam.title}</h2>
                {lobby.exam.subject && lobby.exam.subject !== lobby.exam.title ? (
                  <p className="mt-0.5 text-sm text-slate-600">{lobby.exam.subject}</p>
                ) : null}
                <dl className="mt-4 grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-md bg-slate-50 px-2 py-3">
                    <dt className="text-xs text-slate-500">Duration</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">
                      {Math.round(lobby.exam.durationSeconds / 60)} min
                    </dd>
                  </div>
                  <div className="rounded-md bg-slate-50 px-2 py-3">
                    <dt className="text-xs text-slate-500">Questions</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{lobby.exam.questionCount}</dd>
                  </div>
                  <div className="rounded-md bg-slate-50 px-2 py-3">
                    <dt className="text-xs text-slate-500">Total marks</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900">{lobby.exam.totalMarks}</dd>
                  </div>
                </dl>
                {lobby.exam.instructions ? (
                  <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-slate-600">
                    {lobby.exam.instructions}
                  </p>
                ) : null}
                <button
                  onClick={() => void start()}
                  disabled={!lobby.canStart || starting}
                  className="btn-primary mt-6 w-full py-3.5 text-base"
                >
                  {starting ? (
                    'Starting…'
                  ) : lobby.canStart ? (
                    <>
                      <Play size={17} /> Start Exam
                    </>
                  ) : (
                    <>
                      <Clock size={17} /> Waiting for teacher to start
                    </>
                  )}
                </button>
                {!lobby.canStart && lobby.message && lobby.message !== 'Waiting for teacher to start' ? (
                  <p className="mt-3 text-center text-sm text-slate-600">{lobby.message}</p>
                ) : null}
              </div>
            </>
          )}
        </section>
      </main>
      <footer className="px-6 py-4 text-center text-xs text-slate-500">SecureAssess Examination System</footer>
    </div>
  );
}
