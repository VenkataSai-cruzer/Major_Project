import { useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { ShieldCheck, UserPlus, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../lib/api';

export default function RegisterPage() {
  const [form, setForm] = useState({
    name: '',
    rollNo: '',
    email: '',
    department: '',
    password: '',
    confirmPassword: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const update = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.rollNo.trim()) {
      toast.error('Name and roll number are required');
      return;
    }
    if (form.password.length < 10) {
      toast.error('Password must be at least 10 characters');
      return;
    }
    if (form.password !== form.confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/auth/register', {
        name: form.name.trim(),
        rollNo: form.rollNo.trim().toUpperCase(),
        email: form.email.trim() || undefined,
        department: form.department.trim() || undefined,
        password: form.password,
      });
      setSubmitted(true);
    } catch (error) {
      const { status, message } = getApiError(error);
      toast.error(status ? message : 'Cannot reach the server. Is the backend running?');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4">
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 bg-brand-600/10 rounded-full blur-3xl pointer-events-none" />

      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-lg relative z-10">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-brand-600/20 border border-brand-500/30 mb-4">
            <ShieldCheck className="w-8 h-8 text-brand-700" />
          </div>
          <h1 className="text-3xl font-bold text-slate-900">Candidate Registration</h1>
          <p className="text-slate-600 text-sm mt-2">Your account must be approved by an administrator.</p>
        </div>

        {submitted ? (
          <div className="card text-center">
            <div className="w-16 h-16 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto mb-5">
              <CheckCircle2 className="w-8 h-8 text-amber-700" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 mb-2">Registration Submitted</h2>
            <p className="text-slate-600 text-sm mb-2">
              Your account is <span className="text-amber-700 font-semibold">pending approval</span>.
            </p>
            <p className="text-slate-600 text-sm mb-6">
              An administrator will review your details. You can sign in once your account is approved.
            </p>
            <Link to="/" className="btn-primary inline-flex items-center justify-center w-full">
              Back to Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="card space-y-4">
            <div className="flex items-center gap-2 mb-2">
              <UserPlus size={16} className="text-brand-700" />
              <h2 className="font-semibold text-slate-900">Student Details</h2>
            </div>

            <div>
              <label className="block text-xs text-slate-600 mb-1.5">Full name *</label>
              <input className="input" value={form.name} onChange={update('name')} required autoFocus />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">Roll number *</label>
                <input className="input uppercase" value={form.rollNo} onChange={update('rollNo')} required />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">Department</label>
                <input className="input" value={form.department} onChange={update('department')} />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-600 mb-1.5">Email (optional)</label>
              <input type="email" className="input" value={form.email} onChange={update('email')} autoComplete="email" />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">Password *</label>
                <input
                  type="password"
                  className="input"
                  value={form.password}
                  onChange={update('password')}
                  autoComplete="new-password"
                  required
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1.5">Confirm password *</label>
                <input
                  type="password"
                  className="input"
                  value={form.confirmPassword}
                  onChange={update('confirmPassword')}
                  autoComplete="new-password"
                  required
                />
              </div>
            </div>

            <p className="text-slate-500 text-xs">
              Use at least 10 characters with letters and numbers. Do not use your roll number as a password.
            </p>

            <button type="submit" className="btn-primary w-full" disabled={submitting}>
              {submitting ? 'Submitting...' : 'Submit Registration'}
            </button>
            <Link to="/" className="block text-center text-slate-600 hover:text-slate-900/60 text-sm transition-colors">
              Already registered? Sign in
            </Link>
          </form>
        )}
      </motion.div>
    </div>
  );
}
