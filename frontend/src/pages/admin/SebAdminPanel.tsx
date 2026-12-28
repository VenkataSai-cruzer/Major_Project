import { useCallback, useEffect, useState } from 'react';
import { Download, KeyRound, Lock, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError, getBlobApiError } from '../../lib/api';

interface SebStatus {
  quitPasswordSet: boolean;
  quitPasswordSource: 'admin' | 'env' | 'none';
  acceptedKeyCount: number;
  lastConfigGeneratedAt: string | null;
  lastConfigOrigin: string | null;
  browserExamKeyPinned: boolean;
}

/**
 * Phase 5 strong lock admin controls: SEB quit password (teacher-held),
 * lab-wide .seb config download, and honest status. Rotating the password
 * invalidates previously generated configs on the server check.
 */
export default function SebAdminPanel() {
  const [status, setStatus] = useState<SebStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/infrastructure/devices/seb/status');
      setStatus(res.data.seb);
      setError(null);
    } catch (err) {
      setError(getApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const savePassword = async () => {
    if (saving) return;
    if (password.length < 6) {
      toast.error('Quit password must be at least 6 characters.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.post('/infrastructure/devices/seb/quit-password', { password });
      setStatus(res.data.seb);
      setPassword('');
      toast.success('SEB quit password saved. Old SEB configs no longer pass the server check.');
    } catch (err) {
      toast.error(getApiError(err).message);
    } finally {
      setSaving(false);
    }
  };

  const downloadConfig = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const startUrl = `${window.location.origin}/`;
      const res = await api.get('/infrastructure/devices/seb-config', {
        params: { startUrl },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data as Blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'secureassess-lab.seb';
      link.click();
      URL.revokeObjectURL(url);
      toast.success('Lab SEB config downloaded.');
      void load();
    } catch (err) {
      toast.error((await getBlobApiError(err)).message);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="card" aria-label="Safe Exam Browser strong lock">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold text-slate-900">
          <Lock size={16} className="text-brand-700" /> Safe Exam Browser (strong lock)
        </h2>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="btn-secondary flex items-center gap-1.5 text-sm py-1.5 disabled:opacity-50"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
      </div>

      <p className="mb-4 text-sm text-slate-600">
        Teachers choose “Safe Exam Browser (strong)” per exam. The Lab Agent launches SEB with a
        fresh config from this server, and the server refuses that exam in Chrome. Install SEB
        once on student PCs (see docs/STRONG-LOCK-SEB.md); config updates are automatic.
      </p>

      {error && (
        <p role="alert" className="mb-4 rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm text-red-700">
          Could not load SEB status: {error}
        </p>
      )}

      {status && (
        <dl className="mb-4 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
          <div className="rounded-xl bg-slate-50 px-4 py-3">
            <dt className="text-slate-600">Quit password</dt>
            <dd className="font-semibold text-slate-900">
              {status.quitPasswordSet
                ? `Set (${status.quitPasswordSource === 'env' ? 'server env' : 'admin'})`
                : 'Not set — students could quit SEB freely. Set one below.'}
            </dd>
          </div>
          <div className="rounded-xl bg-slate-50 px-4 py-3">
            <dt className="text-slate-600">Accepted SEB configs</dt>
            <dd className="font-semibold text-slate-900">
              {status.acceptedKeyCount} generated config(s) pass the server check
            </dd>
          </div>
          <div className="rounded-xl bg-slate-50 px-4 py-3">
            <dt className="text-slate-600">Last config generated</dt>
            <dd className="font-semibold text-slate-900">
              {status.lastConfigGeneratedAt
                ? `${new Date(status.lastConfigGeneratedAt).toLocaleString()} · ${status.lastConfigOrigin ?? ''}`
                : 'Never'}
            </dd>
          </div>
          <div className="rounded-xl bg-slate-50 px-4 py-3">
            <dt className="text-slate-600">Browser Exam Key</dt>
            <dd className="font-semibold text-slate-900">
              {status.browserExamKeyPinned
                ? 'Pinned on server (extra check on)'
                : 'Not pinned — Config Key check is active'}
            </dd>
          </div>
        </dl>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <label className="mb-1 block text-xs text-slate-600" htmlFor="seb-quit-password">
            Teacher quit password (students must not know it)
          </label>
          <input
            id="seb-quit-password"
            type="password"
            className="input"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="New quit password"
            autoComplete="new-password"
          />
        </div>
        <button
          onClick={() => void savePassword()}
          disabled={saving || password.length < 6}
          className="btn-primary flex items-center gap-2 text-sm py-2 disabled:opacity-50"
        >
          <KeyRound size={14} /> {saving ? 'Saving…' : 'Set / rotate password'}
        </button>
        <button
          onClick={() => void downloadConfig()}
          disabled={downloading}
          className="btn-secondary flex items-center gap-2 text-sm py-2 disabled:opacity-50"
        >
          <Download size={14} /> {downloading ? 'Preparing…' : 'Download lab .seb config'}
        </button>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Rotating the password invalidates old .seb files on the server check. The Lab Agent
        fetches a fresh config at the next Launch, so PCs do not need revisiting.
      </p>
    </div>
  );
}
