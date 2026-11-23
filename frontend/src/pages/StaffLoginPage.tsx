import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { UserCog, Lock, Mail, ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../hooks/useAuth';
import { getApiError } from '../lib/api';

export default function StaffLoginPage() {
  const [identifier, setIdentifier] = useState('');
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
    if (!identifier.trim() || !password) {
      toast.error('Enter your staff account ID and password.');
      return;
    }

    setLoading(true);
    try {
      const user = await signIn(identifier.trim(), password, undefined, 'staff');
      toast.success(`Welcome, ${user.name}`);
      navigate('/teacher', { replace: true });
    } catch (error) {
      const { status, message, code } = getApiError(error);
      if (!status) toast.error('Cannot reach the server. Is the backend running?');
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
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 mb-4">
            <UserCog className="w-8 h-8 text-indigo-400" />
          </div>
          <h1 className="text-3xl font-bold text-white">PROCTIFY Staff</h1>
          <p className="text-white/45 mt-2 text-sm">Teaching and examination supervision portal</p>
        </motion.div>

        <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} className="card border-indigo-500/20">
          <div className="mb-6">
            <h2 className="font-semibold text-lg text-white">Staff sign in</h2>
            <p className="text-white/40 text-sm mt-1">Exam creation, candidate management and live supervision. Teacher accounts only.</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
              <input
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="Staff ID or email"
                className="input pl-10"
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
            <button type="submit" className="btn-primary w-full" disabled={loading}>
              {loading ? 'Signing in...' : 'Sign in to Staff Portal'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-white/10 text-xs text-white/35 space-y-2">
            <p>Administrator and student accounts cannot sign in here.</p>
            <button onClick={() => navigate('/login')} className="text-indigo-300/80 hover:text-indigo-200 inline-flex items-center gap-1">
              Choose a different portal <ArrowRight size={12} />
            </button>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
