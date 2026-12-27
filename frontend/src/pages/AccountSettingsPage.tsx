import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ArrowLeft, KeyRound, ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../lib/api';
import { useAuth } from '../hooks/useAuth';

export default function AccountSettingsPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const home = user?.role === 'admin' ? '/admin' : user?.role === 'teacher' ? '/teacher' : '/student';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 10) {
      toast.error('New password must be at least 10 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('New passwords do not match');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/auth/password', { currentPassword, newPassword });
      toast.success('Password updated. Other sessions were signed out.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Cannot reach the server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen p-6">
      <div className="max-w-xl mx-auto">
        <button
          onClick={() => navigate(home)}
          className="flex items-center gap-2 text-slate-600 hover:text-slate-900 mb-6 transition-colors"
        >
          <ArrowLeft size={16} /> Back
        </button>

        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
          <div className="flex items-center gap-3 mb-6">
            <div className="w-12 h-12 rounded-xl bg-brand-600/20 flex items-center justify-center">
              <ShieldCheck className="w-6 h-6 text-brand-700" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">Account Settings</h1>
              <p className="text-slate-600 text-sm">
                {user?.name} · {user?.rollNo}
                {user?.email ? ` · ${user.email}` : ''}
              </p>
            </div>
          </div>

          <div className="card mb-4">
            <div className="flex items-center gap-2 mb-4">
              <KeyRound size={16} className="text-brand-700" />
              <h2 className="font-semibold text-slate-900">Change Password</h2>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">Current password</label>
                <input
                  type="password"
                  className="input"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">New password</label>
                <input
                  type="password"
                  className="input"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">Confirm new password</label>
                <input
                  type="password"
                  className="input"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  required
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={submitting}>
                {submitting ? 'Updating...' : 'Update Password'}
              </button>
            </form>
          </div>

          <div className="card flex items-center justify-between">
            <div>
              <p className="font-semibold text-slate-900 text-sm">Sign out of this device</p>
              <p className="text-slate-600 text-xs mt-0.5">Your server-side session will be revoked.</p>
            </div>
            <button
              onClick={async () => {
                await logout();
                window.location.assign('/');
              }}
              className="btn-secondary text-sm py-2"
            >
              Sign Out
            </button>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
