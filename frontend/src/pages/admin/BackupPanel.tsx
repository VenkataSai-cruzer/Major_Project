import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, DatabaseBackup, Download, History,
  Loader2, RefreshCw, RotateCcw, Save,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api, { getApiError } from '../../lib/api';

export interface BackupStatus {
  enabled: boolean;
  dir: string;
  intervalMinutes: number;
  retention: number;
  sameDiskWarning: boolean;
  activeExam: boolean;
  lastBackupAt: string | null;
  lastBackupAgeSeconds: number | null;
  lastBackupFile: string | null;
  lastBackupSizeBytes: number | null;
  lastFailureAt: string | null;
  lastFailureError: string | null;
  consecutiveFailures: number;
  nextBackupAt: string | null;
  healthy: boolean;
}

export interface BackupHistoryRow {
  id: string;
  filename: string | null;
  trigger: string;
  status: 'success' | 'failed';
  sizeBytes: number | null;
  integrity: string | null;
  error: string | null;
  prunedAt: string | null;
  createdAt: string;
  fileExists: boolean;
}

export function formatAge(seconds: number | null): string {
  if (seconds === null) return 'never';
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return `${Math.floor(seconds / 3600)} hr ago`;
}

export function formatSize(bytes: number | null): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Phase 4 backup/recovery panel. Every button has pending + success +
 * clear-error states; a failed backup is shown loudly, never silently.
 */
export default function BackupPanel() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [history, setHistory] = useState<BackupHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [dir, setDir] = useState('');
  const [intervalMinutes, setIntervalMinutes] = useState(2);
  const [retention, setRetention] = useState(100);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/admin/backup');
      setStatus(res.data.backup);
      setHistory(res.data.history || []);
      setDir(res.data.backup.dir);
      setIntervalMinutes(res.data.backup.intervalMinutes);
      setRetention(res.data.backup.retention);
      setLoadError(null);
    } catch (err) {
      setLoadError(getApiError(err).message || 'Could not load backup status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const backupNow = async () => {
    setBackingUp(true);
    try {
      const res = await api.post('/admin/backup/now', {});
      toast.success(`Backup done: ${res.data.record.filename}`);
      await load();
    } catch (err) {
      toast.error(getApiError(err).message || 'Backup failed. Check the backup folder.');
      await load();
    } finally {
      setBackingUp(false);
    }
  };

  const saveSettings = async () => {
    setSavingSettings(true);
    try {
      await api.patch('/admin/backup/settings', { dir, intervalMinutes, retention });
      toast.success('Backup settings saved.');
      await load();
    } catch (err) {
      toast.error(getApiError(err).message || 'Could not save backup settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const restore = async (row: BackupHistoryRow) => {
    if (!row.filename) return;
    const ok = window.confirm(
      `Restore backup ${row.filename}?\n\nCurrent data is safety-backed-up first. ` +
      'Students can reconnect and resume after restore.'
    );
    if (!ok) return;
    setRestoringId(row.id);
    try {
      const res = await api.post('/admin/backup/restore', { filename: row.filename, confirm: true });
      toast.success(res.data.message || 'Restore done.');
      await load();
    } catch (err) {
      toast.error(getApiError(err).message || 'Restore failed. Live data was not changed.');
    } finally {
      setRestoringId(null);
    }
  };

  const download = async (row: BackupHistoryRow) => {
    if (!row.filename) return;
    setDownloadingId(row.id);
    try {
      const res = await api.get(`/admin/backup/download/${row.filename}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data as Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = row.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast.success('Backup download started.');
    } catch (err) {
      toast.error(getApiError(err).message || 'Download failed. Try again.');
    } finally {
      setDownloadingId(null);
    }
  };

  if (loading && !status) {
    return (
      <div className="card flex items-center gap-3 text-slate-700">
        <Loader2 className="animate-spin" size={18} /> Loading backup status…
      </div>
    );
  }
  if (loadError && !status) {
    return (
      <div className="card text-red-700">
        <p className="flex items-center gap-2"><AlertTriangle size={16} /> {loadError}</p>
        <button onClick={() => void load()} className="btn-secondary mt-3">Retry</button>
      </div>
    );
  }
  if (!status) return null;

  return (
    <div className="space-y-4">
      <div className="card">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-slate-900 font-semibold">
            <DatabaseBackup size={18} /> Backup &amp; Recovery
          </h3>
          <div className="flex gap-2">
            <button onClick={() => void load()} disabled={loading} className="btn-secondary flex items-center gap-2">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
            </button>
            <button onClick={() => void backupNow()} disabled={backingUp} className="btn-primary flex items-center gap-2">
              {backingUp ? <Loader2 size={14} className="animate-spin" /> : <DatabaseBackup size={14} />}
              {backingUp ? 'Backing up…' : 'Backup Now'}
            </button>
          </div>
        </div>

        {status.healthy ? (
          <p className="mt-3 flex items-center gap-2 text-emerald-700 text-sm">
            <CheckCircle2 size={16} /> Last backup {formatAge(status.lastBackupAgeSeconds)}
            {status.lastBackupFile ? ` — ${status.lastBackupFile}` : ''}
            {status.activeExam ? ` · exam running, auto backup every ${status.intervalMinutes} min` : ''}
          </p>
        ) : (
          <p className="mt-3 flex items-center gap-2 text-red-700 text-sm" role="alert">
            <AlertTriangle size={16} />
            {status.lastFailureError
              ? `Backup failing (${status.consecutiveFailures}×): ${status.lastFailureError}`
              : 'No successful backup yet. Press Backup Now.'}
          </p>
        )}
        {status.sameDiskWarning && (
          <p className="mt-2 flex items-center gap-2 text-amber-700 text-sm">
            <AlertTriangle size={16} />
            Backup folder is on the same disk as the database. If that disk dies, both are lost.
            Point it to a second disk / NAS / shared folder.
          </p>
        )}
        <dl className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
          <div><dt className="text-slate-600">Last backup</dt><dd className="text-slate-900">{formatAge(status.lastBackupAgeSeconds)}</dd></div>
          <div><dt className="text-slate-600">Size</dt><dd className="text-slate-900">{formatSize(status.lastBackupSizeBytes)}</dd></div>
          <div><dt className="text-slate-600">Next auto backup</dt><dd className="text-slate-900">{status.nextBackupAt ? new Date(status.nextBackupAt).toLocaleTimeString() : status.activeExam ? 'soon' : 'when exam runs'}</dd></div>
          <div><dt className="text-slate-600">Keep last</dt><dd className="text-slate-900">{status.retention} backups</dd></div>
        </dl>
      </div>

      <div className="card">
        <h4 className="text-slate-900 font-medium mb-3">Settings</h4>
        <div className="grid md:grid-cols-3 gap-3">
          <label className="text-sm text-slate-700">
            Backup folder (second disk / NAS)
            <input value={dir} onChange={(e) => setDir(e.target.value)} className="input mt-1 w-full" />
          </label>
          <label className="text-sm text-slate-700">
            Auto backup every (minutes, 1–5)
            <input type="number" min={1} max={5} value={intervalMinutes}
              onChange={(e) => setIntervalMinutes(Number(e.target.value))} className="input mt-1 w-full" />
          </label>
          <label className="text-sm text-slate-700">
            Keep last (backups)
            <input type="number" min={5} max={1000} value={retention}
              onChange={(e) => setRetention(Number(e.target.value))} className="input mt-1 w-full" />
          </label>
        </div>
        <button onClick={() => void saveSettings()} disabled={savingSettings}
          className="btn-primary mt-3 flex items-center gap-2">
          {savingSettings ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          {savingSettings ? 'Saving…' : 'Save Settings'}
        </button>
      </div>

      <div className="card">
        <h4 className="flex items-center gap-2 text-slate-900 font-medium mb-3">
          <History size={16} /> Backup History
        </h4>
        {history.length === 0 ? (
          <p className="text-slate-600 text-sm">No backups yet. Press Backup Now.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-slate-600">
                <th className="py-2">Time</th><th>Trigger</th><th>Status</th>
                <th>Size</th><th>File</th><th className="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.id} className="border-t border-slate-200 text-slate-700">
                  <td className="py-2">{new Date(row.createdAt).toLocaleString()}</td>
                  <td>{row.trigger}</td>
                  <td className={row.status === 'success' ? 'text-emerald-700' : 'text-red-700'}>
                    {row.status}{row.error ? ` — ${row.error}` : ''}{row.prunedAt ? ' (pruned)' : ''}
                  </td>
                  <td>{formatSize(row.sizeBytes)}</td>
                  <td className="max-w-[220px] truncate" title={row.filename || ''}>{row.filename || '—'}</td>
                  <td className="text-right">
                    <div className="flex justify-end gap-2">
                      <button onClick={() => void download(row)}
                        disabled={!row.fileExists || downloadingId === row.id}
                        className="btn-secondary flex items-center gap-1 disabled:opacity-40">
                        {downloadingId === row.id
                          ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                        Download
                      </button>
                      <button onClick={() => void restore(row)}
                        disabled={!row.fileExists || restoringId === row.id}
                        className="btn-secondary flex items-center gap-1 disabled:opacity-40">
                        {restoringId === row.id
                          ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                        {restoringId === row.id ? 'Restoring…' : 'Restore'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
