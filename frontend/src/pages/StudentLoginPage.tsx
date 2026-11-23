import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { GraduationCap, Lock, Hash, Monitor, ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../hooks/useAuth';
import { getApiError } from '../lib/api';

export default function StudentLoginPage() {
  const [rollNo, setRollNo] = useState('');
  const [systemNo, setSystemNo] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    if (searchParams.get('expired') === '1') {
      toast.error('Your session expired. Sign in again.');
    }
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rollNo.trim() || !password) {
      toast.error('Enter your roll number and password.');
      return;
    }

    setLoading(true);
    try {
      const user = await signIn(
        rollNo.trim().toUpperCase(),
        password,
        systemNo ? Number(systemNo) : undefined,
        'student'
      );
      toast.success('Signed in. Waiting for the examination.');
      navigate('/student', { replace: true });
    } catch (error) {
      const { status, message, code } = getApiError(error);
      if (!status) toast.error('Cannot reach the server. Is the backend running?');
      else if (code === 'ACCOUNT_INACTIVE') toast.error(message, { duration: 7000 });
      else if (code === 'RATE_LIMITED') toast.error(message, { duration: 6000 });
      else toast.error(message || 'Sign in failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="exam-shell flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md">
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
          className="mb-7 text-center"
        >
          <div className="mb-4 inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-brand-200 bg-brand-50">
            <GraduationCap className="h-7 w-7 text-brand-700" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">PROCTIFY Student</h1>
          <p className="mt-1.5 text-sm text-slate-500">Secure examination portal for assigned candidates</p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.3, delay: 0.05 }}
          className="exam-card p-6"
        >
          <div className="mb-5">
            <h2 className="font-semibold text-slate-900">Student sign in</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-500">
              Approved student accounts only. Administrator and staff accounts cannot sign in here.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="relative">
              <Hash className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={rollNo}
                onChange={(e) => setRollNo(e.target.value)}
                placeholder="Roll number"
                className="input-light pl-10 uppercase"
                autoComplete="username"
                autoFocus
                required
              />
            </div>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                className="input-light pl-10"
                autoComplete="current-password"
                required
              />
            </div>
            <div className="relative">
              <Monitor className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="number"
                value={systemNo}
                onChange={(e) => setSystemNo(e.target.value)}
                placeholder="System number (optional)"
                className="input-light pl-10"
                min={1}
              />
            </div>
            <button type="submit" className="exam-btn w-full" disabled={loading}>
              {loading ? 'Signing in…' : 'Enter student portal'}
            </button>
          </form>

          <div className="mt-5 flex items-center justify-between border-t border-slate-200 pt-4 text-xs text-slate-500">
            <Link to="/register" className="transition-colors hover:text-slate-800">
              Request student account
            </Link>
            <button
              onClick={() => navigate('/login')}
              className="inline-flex items-center gap-1 text-brand-700 transition-colors hover:text-brand-800"
            >
              Other portals <ArrowRight size={12} />
            </button>
          </div>
        </motion.div>

        <p className="mt-6 text-center text-xs text-slate-400">
          Laboratory computers only · Single-window examination
        </p>
      </div>
    </div>
  );
}
