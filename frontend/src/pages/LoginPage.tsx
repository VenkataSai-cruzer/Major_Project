import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { ShieldCheck, GraduationCap, Lock, Hash, Monitor, UserCog, ArrowRight } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../hooks/useAuth';
import { getApiError } from '../lib/api';

type Mode = 'select' | 'staff' | 'student';

const homeFor = (role?: string) => (role === 'admin' ? '/admin' : role === 'teacher' ? '/teacher' : '/student');

export default function LoginPage() {
  const [mode, setMode] = useState<Mode>('select');
  const [loading, setLoading] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rollNo, setRollNo] = useState('');
  const [systemNo, setSystemNo] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    if (searchParams.get('expired') === '1') {
      toast.error('Your session expired. Sign in again.');
    }
  }, [searchParams]);

  const finish = (role?: string) => {
    navigate(homeFor(role), { replace: true });
  };

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      toast.error('Enter your account ID / email and password');
      return;
    }
    setLoading(true);
    try {
      const user = await signIn(identifier.trim(), password);
      toast.success(`Welcome, ${user.name}`);
      finish(user.role);
    } catch (error) {
      const { status, message, code } = getApiError(error);
      if (!status) toast.error('Cannot reach the server. Is the backend running?');
      else if (code === 'RATE_LIMITED') toast.error(message, { duration: 6000 });
      else toast.error(message || 'Sign in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleStudentLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rollNo.trim() || !studentPassword) {
      toast.error('Enter your roll number and password');
      return;
    }
    setLoading(true);
    try {
      const user = await signIn(rollNo.trim().toUpperCase(), studentPassword, systemNo ? Number(systemNo) : undefined);
      toast.success('Signed in. Waiting for the examination.');
      finish(user.role);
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
    <div className="min-h-screen flex items-center justify-center p-4 relative overflow-hidden">
      <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-1/4 right-1/4 w-64 h-64 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md relative z-10">
        <motion.div initial={{ opacity: 0, y: -20 }} animate={{ opacity: 1, y: 0 }} className="text-center mb-10">
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 mb-4">
            <ShieldCheck className="w-10 h-10 text-indigo-400" />
          </div>
          <h1 className="text-4xl font-bold text-gradient">Proctify</h1>
          <p className="text-white/50 mt-2 text-sm">Secure Adaptive Digital Assessment</p>
        </motion.div>

        <AnimatePresence mode="wait">
          {mode === 'select' && (
            <motion.div
              key="select"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="space-y-4"
            >
              <div className="grid grid-cols-2 gap-4">
                <button
                  onClick={() => setMode('staff')}
                  className="card hover:border-indigo-500/50 hover:bg-navy-800/60 transition-all duration-300 flex flex-col items-center gap-3 py-8 group"
                >
                  <div className="w-14 h-14 rounded-xl bg-indigo-600/20 flex items-center justify-center group-hover:bg-indigo-600/30 transition-colors">
                    <UserCog className="w-7 h-7 text-indigo-400" />
                  </div>
                  <span className="font-semibold text-white">Staff</span>
                  <span className="text-xs text-white/40">Administrator / Teacher</span>
                </button>

                <button
                  onClick={() => setMode('student')}
                  className="card hover:border-purple-500/50 hover:bg-navy-800/60 transition-all duration-300 flex flex-col items-center gap-3 py-8 group"
                >
                  <div className="w-14 h-14 rounded-xl bg-purple-600/20 flex items-center justify-center group-hover:bg-purple-600/30 transition-colors">
                    <GraduationCap className="w-7 h-7 text-purple-400" />
                  </div>
                  <span className="font-semibold text-white">Student</span>
                  <span className="text-xs text-white/40">Candidate sign in</span>
                </button>
              </div>

              <Link
                to="/register"
                className="flex items-center justify-center gap-2 text-sm text-white/50 hover:text-white transition-colors py-2"
              >
                New student? Request an account <ArrowRight size={14} />
              </Link>
            </motion.div>
          )}

          {mode === 'staff' && (
            <motion.div
              key="staff"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="card"
            >
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 rounded-lg bg-indigo-600/20 flex items-center justify-center">
                  <UserCog className="w-5 h-5 text-indigo-400" />
                </div>
                <div>
                  <h2 className="font-bold text-lg">Staff Sign In</h2>
                  <p className="text-white/40 text-xs">Administrator or teacher account</p>
                </div>
              </div>

              <form onSubmit={handleStaffLogin} className="space-y-4">
                <div className="relative">
                  <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
                  <input
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Email or staff ID"
                    className="input pl-10"
                    autoComplete="username"
                    required
                    autoFocus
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
                  {loading ? 'Signing in...' : 'Sign In'}
                </button>
              </form>

              <div className="mt-4 flex items-center justify-between text-sm">
                <button onClick={() => setMode('select')} className="text-white/40 hover:text-white/60 transition-colors">
                  ← Back
                </button>
                <Link to="/account/reset" className="text-white/40 hover:text-white/60 transition-colors">
                  Password help
                </Link>
              </div>
            </motion.div>
          )}

          {mode === 'student' && (
            <motion.div
              key="student"
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="card"
            >
              <div className="flex items-center gap-3 mb-6">
                <div className="w-10 h-10 rounded-lg bg-purple-600/20 flex items-center justify-center">
                  <GraduationCap className="w-5 h-5 text-purple-400" />
                </div>
                <div>
                  <h2 className="font-bold text-lg">Student Sign In</h2>
                  <p className="text-white/40 text-xs">Approved candidates only</p>
                </div>
              </div>

              <form onSubmit={handleStudentLogin} className="space-y-4">
                <div className="relative">
                  <Hash className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
                  <input
                    type="text"
                    value={rollNo}
                    onChange={(e) => setRollNo(e.target.value)}
                    placeholder="Roll Number (e.g. 21CS001)"
                    className="input pl-10 uppercase"
                    autoComplete="username"
                    required
                    autoFocus
                  />
                </div>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
                  <input
                    type="password"
                    value={studentPassword}
                    onChange={(e) => setStudentPassword(e.target.value)}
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
                    placeholder="System Number (optional)"
                    className="input pl-10"
                    min={1}
                  />
                </div>
                <button type="submit" className="btn-primary w-full" disabled={loading}>
                  {loading ? 'Signing in...' : 'Enter Exam Portal'}
                </button>
              </form>

              <div className="mt-4 flex items-center justify-between text-sm">
                <button onClick={() => setMode('select')} className="text-white/40 hover:text-white/60 transition-colors">
                  ← Back
                </button>
                <Link to="/register" className="text-white/40 hover:text-white/60 transition-colors">
                  Register
                </Link>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <p className="text-center text-white/20 text-xs mt-8">Proctify · All activity is monitored</p>
      </div>
    </div>
  );
}
