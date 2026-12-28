import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import AuthShell from '../components/ui/AuthShell';
import api, { getApiError } from '../lib/api';

interface SetupStatus {
  needsSetup: boolean;
  serverAddress: string | null;
  suggestedLabSubnet: string | null;
  port: number;
}

/**
 * First-run setup wizard: shown once, right after the Server installer
 * finishes. Plain words, one screen, no technical choices. The moment an
 * administrator exists this page sends people to sign-in instead.
 */
export default function FirstRunSetupPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [name, setName] = useState('');
  const [adminId, setAdminId] = useState('ADMIN1');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .get<SetupStatus>('/setup/status')
      .then(({ data }) => {
        if (!data.needsSetup) navigate('/admin/login', { replace: true });
        else setStatus(data);
      })
      .catch(() => setLoadError('Cannot reach the SecureAssess server. Wait a few seconds and try again.'));
  }, [navigate]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      toast.error('The two passwords do not match.');
      return;
    }
    setSaving(true);
    try {
      await api.post('/setup', { collegeName, name, adminId, email, password });
      toast.success('Setup complete. Sign in with your Admin ID.');
      navigate('/admin/login', { replace: true });
    } catch (error) {
      toast.error(getApiError(error).message || 'Setup failed. Check the details and try again.');
    } finally {
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <AuthShell title="First-time setup">
        <p className="text-sm text-slate-700">{loadError}</p>
        <button type="button" className="btn-primary mt-4 w-full py-3" onClick={() => window.location.reload()}>
          Try again
        </button>
      </AuthShell>
    );
  }
  if (!status) {
    return (
      <AuthShell title="First-time setup">
        <p className="text-sm text-slate-600">Checking this computer…</p>
      </AuthShell>
    );
  }

  return (
    <AuthShell title="First-time setup">
      <p className="mb-4 text-sm text-slate-600">
        Welcome. One short step and SecureAssess is ready: tell us your college
        and create the administrator account. There is no default password —
        you choose it now.
      </p>
      {status.serverAddress ? (
        <p className="mb-4 rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
          Student computers will connect to this server at{' '}
          <strong>{status.serverAddress}:{status.port}</strong>. Keep this
          computer on during exams.
        </p>
      ) : null}
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="collegeName" className="label">College name</label>
          <input id="collegeName" className="input" value={collegeName} onChange={(e) => setCollegeName(e.target.value)} placeholder="ABC College of Engineering" required autoFocus />
        </div>
        <div>
          <label htmlFor="name" className="label">Your name</label>
          <input id="name" className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
        </div>
        <div>
          <label htmlFor="adminId" className="label">Admin ID (you will sign in with this)</label>
          <input id="adminId" className="input" value={adminId} onChange={(e) => setAdminId(e.target.value.toUpperCase())} autoComplete="username" required />
        </div>
        <div>
          <label htmlFor="email" className="label">Email (optional)</label>
          <input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </div>
        <div>
          <label htmlFor="password" className="label">Choose a password (10+ characters, letters and numbers)</label>
          <input id="password" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
        </div>
        <div>
          <label htmlFor="confirm" className="label">Type the password again</label>
          <input id="confirm" className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
        </div>
        <button type="submit" className="btn-primary w-full py-3" disabled={saving}>
          {saving ? 'Setting up…' : 'Finish setup'}
        </button>
        <p className="text-xs text-slate-500">
          Next: sign in, import your students once, add the lab computers, and
          create teacher accounts. The home page shows this order.
        </p>
      </form>
    </AuthShell>
  );
}
