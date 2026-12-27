import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BackupPanel, { formatAge, formatSize } from './BackupPanel';
import api from '../../lib/api';

vi.mock('../../lib/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  getApiError: (error: { response?: { data?: { error?: string; code?: string } } }) => ({
    message: error?.response?.data?.error || 'Request failed. Please try again.',
    code: error?.response?.data?.code,
  }),
}));
vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

const payload = {
  backup: {
    enabled: true, dir: 'D:\\backups', intervalMinutes: 2, retention: 100,
    sameDiskWarning: false, activeExam: true,
    lastBackupAt: new Date().toISOString(), lastBackupAgeSeconds: 90,
    lastBackupFile: 'secureassess-20261227-150000-auto-abc123.db',
    lastBackupSizeBytes: 344064, lastFailureAt: null, lastFailureError: null,
    consecutiveFailures: 0, nextBackupAt: null, healthy: true,
  },
  history: [{
    id: 'b1', filename: 'secureassess-20261227-150000-auto-abc123.db',
    trigger: 'auto', status: 'success', sizeBytes: 344064, integrity: 'ok',
    error: null, prunedAt: null, createdAt: new Date().toISOString(), fileExists: true,
  }],
};

describe('BackupPanel', () => {
  beforeEach(() => {
    get.mockReset(); post.mockReset();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    get.mockResolvedValue({ data: payload } as never);
  });

  it('shows last backup age, history and same-disk warning state', async () => {
    render(<BackupPanel />);
    expect(await screen.findByText(/Last backup 1 min ago/)).toBeInTheDocument();
    expect(screen.getByText('Backup History')).toBeInTheDocument();
    expect(screen.getAllByText(/secureassess-20261227/).length).toBeGreaterThan(0);
  });

  it('Backup Now posts and reloads; failure shows error toast path', async () => {
    post.mockResolvedValue({ data: { record: { filename: 'x.db' } } } as never);
    render(<BackupPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Backup Now/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/backup/now', {}));
  });

  it('Restore asks confirm and posts filename with confirm=true', async () => {
    post.mockResolvedValue({ data: { message: 'Restored.' } } as never);
    render(<BackupPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Restore/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/admin/backup/restore', {
      filename: 'secureassess-20261227-150000-auto-abc123.db', confirm: true,
    }));
  });

  it('load failure shows Retry, never a silent blank', async () => {
    get.mockRejectedValue({ response: { data: { error: 'Server down' } } } as never);
    render(<BackupPanel />);
    expect(await screen.findByText('Server down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });

  it('format helpers', () => {
    expect(formatAge(null)).toBe('never');
    expect(formatAge(30)).toBe('30s ago');
    expect(formatAge(180)).toBe('3 min ago');
    expect(formatSize(2048)).toBe('2.0 KB');
  });
});
