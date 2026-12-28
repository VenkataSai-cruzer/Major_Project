import { useCallback, useEffect, useState } from 'react';
import { MonitorCheck, Users, DatabaseBackup, Gauge, RefreshCw } from 'lucide-react';
import api from '../../lib/api';

export interface SimpleHealth {
  onlinePcs: number;
  totalStudentPcs: number;
  studentsInExam: number;
  lastBackupAt: string | null;
  lastBackupAgeSeconds: number | null;
  backupHealthy: boolean;
  answers: { samples: number; typicalMs: number | null; slowMs: number | null; label: string };
}

export function backupLabel(h: SimpleHealth | null): string {
  if (!h || !h.lastBackupAt) return 'No backup yet';
  const mins = Math.round((h.lastBackupAgeSeconds || 0) / 60);
  if (mins < 1) return 'Backup just now';
  if (mins === 1) return 'Backup 1 minute ago';
  if (mins < 60) return `Backup ${mins} minutes ago`;
  return `Backup ${Math.round(mins / 60)} hour(s) ago`;
}

/** Plain-words health: computers online, students writing, backup, answer speed. */
export default function HealthStrip() {
  const [health, setHealth] = useState<SimpleHealth | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/health/simple');
      setHealth(res.data);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15000);
    return () => clearInterval(t);
  }, [load]);

  if (error && !health) {
    return (
      <div className="card flex items-center justify-between gap-3 py-3" role="alert">
        <p className="text-sm text-red-700">Could not check computer status.</p>
        <button onClick={() => void load()} className="btn-secondary flex items-center gap-1.5 text-sm py-1.5">
          <RefreshCw size={13} /> Try again
        </button>
      </div>
    );
  }

  const items = [
    {
      icon: MonitorCheck,
      label: 'Computers online',
      value: health ? `${health.onlinePcs} of ${health.totalStudentPcs}` : '…',
    },
    { icon: Users, label: 'Students writing now', value: health ? String(health.studentsInExam) : '…' },
    {
      icon: DatabaseBackup,
      label: 'Answers backup',
      value: backupLabel(health),
      warn: !!health && !health.backupHealthy,
    },
    {
      icon: Gauge,
      label: 'Answers saving',
      value: health ? health.answers.label : '…',
      warn: health?.answers.label === 'slow',
    },
  ];

  return (
    <div className="card grid grid-cols-2 lg:grid-cols-4 gap-4 py-4" aria-label="Lab status">
      {items.map((item) => (
        <div key={item.label} className="flex items-center gap-3">
          <item.icon size={20} className={item.warn ? 'text-red-600' : 'text-brand-700'} />
          <div>
            <p className="text-xs text-slate-600">{item.label}</p>
            <p className={`text-sm font-semibold ${item.warn ? 'text-red-700' : 'text-slate-900'}`}>{item.value}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
