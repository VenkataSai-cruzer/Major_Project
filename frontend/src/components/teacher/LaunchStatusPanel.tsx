import { MonitorCheck, MonitorX, RefreshCw, Rocket } from 'lucide-react';
import { agentRowLabel, launchRowLabel, sebRowLabel, type LaunchStatus } from '../../lib/launch';

interface Props {
  status: LaunchStatus | null;
  loading: boolean;
  error: string | null;
  onRetryLaunch: () => void;
  onRefresh: () => void;
  disabled?: boolean;
}

/**
 * Per-PC launch truth for the teacher: launched (acked) / waiting page open /
 * not open or offline. A closed browser cannot be launched by the server, so
 * those PCs are named here instead of being silently assumed ready.
 */
export default function LaunchStatusPanel({ status, loading, error, onRetryLaunch, onRefresh, disabled }: Props) {
  if (!status && !error && !loading) return null;
  return (
    <div className="card" aria-label="Launch status">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 font-semibold text-slate-900">
          <Rocket size={16} className="text-brand-700" /> Exam launch
          {status && (
            <span className="text-sm font-normal text-slate-700">
              {status.launchedCount}/{status.total} launched
            </span>
          )}
        </h3>
        <div className="flex items-center gap-2">
          <button onClick={onRefresh} disabled={loading} className="btn-secondary flex items-center gap-1.5 text-sm py-1.5 disabled:opacity-50">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
          {status?.launched && !status.started && (
            <button onClick={onRetryLaunch} disabled={disabled} className="btn-secondary text-sm py-1.5 disabled:opacity-50">
              Retry launch
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm text-red-700">
          Could not load launch status: {error}
        </p>
      )}

      {status?.lockMode === 'seb' && (
        <p className="mb-3 rounded-xl border border-brand-500/30 bg-brand-500/5 px-4 py-2 text-sm text-brand-700">
          Strong lock: Safe Exam Browser required
          {status.sebFallbackAllowed ? ' (browser fallback allowed by teacher)' : ''}.{' '}
          {status.sebReadyCount ?? 0} PC(s) SEB ready, {status.sebMissingCount ?? 0} missing SEB.
          {(status.sebMissingCount ?? 0) > 0 &&
            ' Install SEB on missing PCs before Launch, or they will be refused and named below.'}
        </p>
      )}

      {status && !status.launched && (
        <p className="text-sm text-slate-700">
          Not launched yet. Press <strong className="text-slate-900">Launch exam</strong> to open the exam
          room full-window on every student PC. Students see their identity and exam details; the
          Start button appears only after you press Start.
        </p>
      )}

      {status?.launched && (
        <>
          <div className="mb-3 flex flex-wrap gap-2 text-xs">
            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 font-semibold text-emerald-700">
              {status.launchedCount} launched
            </span>
            <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 font-semibold text-amber-700">
              {status.waitingCount} waiting page open
            </span>
            <span className="rounded-full border border-red-500/30 bg-red-500/10 px-3 py-1 font-semibold text-red-700">
              {status.offlineCount} not open / offline
            </span>
          </div>
          {status.offlineCount > 0 && (
            <p className="mb-3 flex items-start gap-2 text-sm text-amber-800">
              <MonitorX size={16} className="mt-0.5 shrink-0" />
              {status.offlineCount} PC(s) are not launched yet. PCs with the Lab Agent online open
              automatically; for the rest, ask those students to open the Exam page, then press Retry launch.
            </p>
          )}
          <div className="max-h-64 overflow-y-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="text-xs uppercase tracking-wide text-slate-600">
                  <th className="py-1.5 pr-3">Seat / PC</th>
                  <th className="py-1.5 pr-3">Student</th>
                  <th className="py-1.5">Status</th>
                </tr>
              </thead>
              <tbody>
                {status.rows.map((row) => (
                  <tr key={row.studentId} className="border-t border-slate-200 text-slate-700">
                    <td className="py-1.5 pr-3">
                      {row.seatNo !== null ? `Seat ${row.seatNo} · ` : ''}
                      {row.deviceName || row.deviceId || '—'}
                    </td>
                    <td className="py-1.5 pr-3">
                      {row.studentName} <span className="text-slate-600">({row.rollNo})</span>
                    </td>
                    <td className="py-1.5">
                      <span
                        className={
                          row.status === 'launched'
                            ? 'font-semibold text-emerald-700'
                            : row.status === 'waiting_page_open'
                              ? 'font-semibold text-amber-700'
                              : 'font-semibold text-red-700'
                        }
                      >
                        {row.status === 'launched' && <MonitorCheck size={13} className="mr-1 inline" />}
                        {launchRowLabel(row.status)}
                        {row.status === 'launched' && !row.fullscreen ? ' (not full-window)' : ''}
                      </span>
                      <span className="block text-xs text-slate-600">{agentRowLabel(row)}</span>
                      {status.lockMode === 'seb' && (
                        <span
                          className={`block text-xs ${
                            row.sebInstalled ? 'text-emerald-700/80' : 'font-semibold text-red-700'
                          }`}
                        >
                          {sebRowLabel(row)}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
