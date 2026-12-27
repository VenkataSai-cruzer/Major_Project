import { clsx } from 'clsx';

type Level = 'easy' | 'medium' | 'hard';

const CONFIG: Record<Level, { label: string; className: string; icon: string }> = {
  easy: { label: 'Easy', className: 'badge-easy', icon: '●' },
  medium: { label: 'Medium', className: 'badge-medium', icon: '◆' },
  hard: { label: 'Hard', className: 'badge-hard', icon: '▲' },
};

export default function DifficultyBadge({ level, size = 'sm' }: { level?: Level | string | null; size?: 'sm' | 'lg' }) {
  // Live student payloads may omit the level before the exam starts; never
  // crash the whole dashboard over a badge (found by E2E shared-state run).
  const { label, className, icon } = CONFIG[level as Level] ?? { label: '—', className: 'badge-easy', icon: '●' };
  return (
    <span className={clsx(className, size === 'lg' && 'text-sm px-4 py-1.5')}>
      {icon} {label}
    </span>
  );
}
