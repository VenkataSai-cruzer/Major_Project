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
    <div className="min-h-screen bg-navy-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <motion.div initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} className="mb-8 text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-purple-500/15 border border-purple-500/30 mb-4">
            <GraduationCap className="w-8 h-8 text-purple-400" />
          </div>
          <h1 className="text-3xl font-bold text-white">PROCTIFY Student</h1>
          <p className="text-white/45 mt-2 text-sm">Secure examination portal for assigned candidates</p>
        </motion.div>

        <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} className="card border-purple-500/20">
          <div className="mb-6">
            <h2 className="font-semibold text-lg text-white">Student sign in</h2>
            <p className="text-white/40 text-sm mt-1">Approved student accounts only. Administrator and staff accounts cannot sign in here.</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="relative">
              <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
              <input
                type="text"
                value={rollNo}
                onChange={(e) => setRollNo(e.target.value)}
                placeholder="Roll number"
                className="input pl-10 uppercase"
                autoComplete="username"
                autoFocus
                required
              />
            </div>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                className="input pl-10"
                autoComplete="current-password"
                required
              />
            </div>
            <div className="relative">
              <Monitor className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
              <input
                type="number"
                value={systemNo}
                onChange={(e) => setSystemNo(e.target.value)}
                placeholder="System number (optional)"
                className="input pl-10"
                min={1}
              />
            </div>
            <button type="submit" className="btn-primary w-full" disabled={loading}>
              {loading ? 'Signing in...' : 'Enter Student Portal'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-white/10 text-xs text-white/35 flex items-center justify-between">
            <Link to="/register" className="hover:text-white/60 transition-colors">
              Request student account
            </Link>
            <button onClick={() => navigate('/login')} className="text-purple-300/80 hover:text-purple-200 inline-flex items-center gap-1">
              Other portals <ArrowRight size={12} />
            </button>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
