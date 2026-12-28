import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import HealthStrip, { backupLabel } from './HealthStrip';

vi.mock('../../lib/api', () => ({
  default: {
    get: vi.fn(async () => ({
      data: {
        onlinePcs: 68, totalStudentPcs: 70, studentsInExam: 65,
        lastBackupAt: new Date().toISOString(), lastBackupAgeSeconds: 120,
        backupHealthy: true,
        answers: { samples: 10, typicalMs: 20, slowMs: 80, label: 'fast' },
      },
    })),
  },
}));

describe('HealthStrip plain words', () => {
  it('shows computers, students, backup and answer speed without jargon', async () => {
    render(<HealthStrip />);
    expect(await screen.findByText('68 of 70')).toBeTruthy();
    expect(screen.getByText('Students writing now')).toBeTruthy();
    expect(screen.getByText('Backup 2 minutes ago')).toBeTruthy();
    expect(screen.getByText('fast')).toBeTruthy();
  });
  it('backup label handles none', () => {
    expect(backupLabel(null)).toBe('No backup yet');
  });
});
