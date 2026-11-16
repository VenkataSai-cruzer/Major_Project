import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import { KeyRound, ShieldCheck, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../lib/api';

type Mode = 'activate' | 'reset';

export default function AccountTokenPage({ mode }: { mode: Mode }) {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState<{ pending: boolean; message: string } | null>(null);

  const isActivation = mode === 'activate';
  const title = isActivation ? 'Activate Account' : 'Reset Password';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      toast.error('This link is missing its token. Ask an administrator for a new link.');
      return;
    }
    if (password.length < 10) {
      toast.error('Password must be at least 10 characters');
      return;
    }
    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }

    setSubmitting(true);
    try {
      if (isActivation) {
        const res = await api.post('/auth/activate', { token, password });
        setCompleted({ pending: res.data.status === 'pending', message: res.data.message });
      } else {
        const res = await api.post('/auth/password-reset/confirm', { token, newPassword: password });
        setCompleted({ pending: false, message: res.data.message });
      }
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Cannot reach the server. Is the backend running?');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />

      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md relative z-10">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-indigo-600/20 border border-indigo-500/30 mb-4">
            <ShieldCheck className="w-8 h-8 text-indigo-400" />
          </div>
          <h1 className="text-3xl font-bold text-white">{title}</h1>
          <p className="text-white/40 text-sm mt-2">
            {isActivation ? 'Set a password for your administrator-created account.' : 'Choose a new password using your one-time reset link.'}
          </p>
        </div>

        {completed ? (
          <div className="card text-center">
            <CheckCircle2 className="w-14 h-14 text-emerald-400 mx-auto mb-4" />
            <p className="text-white/70 mb-2">{completed.message}</p>
            {completed.pending && (
              <p className="text-amber-400 text-sm mb-4">Your account is still awaiting administrator approval.</p>
            )}
            <Link to="/login" className="btn-primary inline-flex w-full items-center justify-center">
              Go to Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="card space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <KeyRound size={16} className="text-indigo-400" />
              <h2 className="font-semibold text-white">{isActivation ? 'Create your password' : 'Set a new password'}</h2>
            </div>

            {!token && (
              <p className="text-red-400 text-sm bg-red-500/10 border border-red-500/30 rounded-lg p-3">
                This page needs a one-time token from your administrator.
              </p>
            )}

            <div>
              <label className="block text-xs text-white/50 mb-1.5">New password</label>
              <input
                type="password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
            <div>
              <label className="block text-xs text-white/50 mb-1.5">Confirm new password</label>
              <input
                type="password"
                className="input"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
              />
            </div>
            <p className="text-white/30 text-xs">
              Minimum 10 characters with letters and numbers. Do not reuse your roll number or email.
            </p>

            <button type="submit" className="btn-primary w-full" disabled={submitting || !token}>
              {submitting ? 'Saving...' : isActivation ? 'Activate Account' : 'Reset Password'}
            </button>
            <Link to="/login" className="block text-center text-white/40 hover:text-white/60 text-sm transition-colors">
              Back to sign in
            </Link>
          </form>
        )}
      </motion.div>
    </div>
  );
}
