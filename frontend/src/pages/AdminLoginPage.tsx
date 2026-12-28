import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../hooks/useAuth';
import api, { getApiError } from '../lib/api';
import AuthShell from '../components/ui/AuthShell';

export default function AdminLoginPage() {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  useEffect(() => {
    // Fresh install: no administrator yet -> first-run setup wizard.
    api.get<{ needsSetup: boolean }>('/setup/status')
      .then(({ data }) => { if (data.needsSetup) navigate('/admin/setup', { replace: true }); })
      .catch(() => { /* server unreachable: sign-in form shows the error on submit */ });
    if (searchParams.get('expired') === '1') {
      toast.error('Your session expired. Sign in again.');
    }
  }, [searchParams, navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      toast.error('Enter your administrator account ID and password.');
      return;
    }
    setLoading(true);
    try {
      const user = await signIn(identifier.trim(), password, undefined, 'admin');
      toast.success(`Welcome, ${user.name}`);
      navigate('/admin', { replace: true });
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
    <AuthShell title="Administrator Sign In">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="identifier" className="label">Admin ID or email</label>
          <input
            id="identifier"
            type="text"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder="Admin ID or email"
            className="input"
            autoComplete="username"
            autoFocus
            required
          />
        </div>
        <div>
          <label htmlFor="password" className="label">Password</label>
          <input
            id="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password"
            className="input"
            autoComplete="current-password"
            required
          />
        </div>
        <button type="submit" className="btn-primary w-full py-3" disabled={loading}>
          {loading ? 'Signing in…' : 'Sign In'}
        </button>
      </form>
    </AuthShell>
  );
}
