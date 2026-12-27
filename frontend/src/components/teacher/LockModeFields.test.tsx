import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LockModeFields from './LockModeFields';
import LaunchStatusPanel from './LaunchStatusPanel';
import type { LaunchStatus } from '../../lib/launch';

describe('LockModeFields', () => {
  it('teacher can choose SEB strong lock and explicit fallback', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <LockModeFields lockMode="browser" sebFallbackAllowed={false} onChange={onChange} />
    );
    fireEvent.click(screen.getByLabelText(/Safe Exam Browser \(strong\)/));
    expect(onChange).toHaveBeenCalledWith('seb', false);

    rerender(<LockModeFields lockMode="seb" sebFallbackAllowed={false} onChange={onChange} />);
    expect(screen.getByText(/server refuses the exam in Chrome/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Allow browser fallback/));
    expect(onChange).toHaveBeenCalledWith('seb', true);
  });
});

describe('LaunchStatusPanel SEB status', () => {
  it('names SEB ready/missing PCs for a strong-lock exam', () => {
    const status: LaunchStatus = {
      examId: 'exam-1',
      launched: true,
      launchedAt: '2026-12-27T08:00:00.000Z',
      started: false,
      total: 2,
      launchedCount: 1,
      waitingCount: 0,
      offlineCount: 1,
      lockMode: 'seb',
      sebFallbackAllowed: false,
      sebReadyCount: 1,
      sebMissingCount: 1,
      rows: [
        {
          studentId: 's1', studentName: 'Ready Student', rollNo: 'R1', seatNo: 1,
          deviceName: 'LAB-PC-01', deviceId: 'LAB1-001', status: 'launched',
          fullscreen: true, ackAt: null, agentInstalled: true, agentOnline: true,
          sebInstalled: true, sebVersion: '3.7.0',
        },
        {
          studentId: 's2', studentName: 'Missing Student', rollNo: 'R2', seatNo: 2,
          deviceName: 'LAB-PC-02', deviceId: 'LAB1-002', status: 'not_open_offline',
          fullscreen: false, ackAt: null, agentInstalled: true, agentOnline: true,
          sebInstalled: false, sebVersion: null,
          agentCommandStatus: 'failed',
          agentCommandDetail: 'Safe Exam Browser is not installed on this PC (LAB1 PC 2).',
        },
      ],
    };
    render(
      <LaunchStatusPanel
        status={status}
        loading={false}
        error={null}
        onRetryLaunch={vi.fn()}
        onRefresh={vi.fn()}
      />
    );
    expect(screen.getByText(/Strong lock: Safe Exam Browser required/)).toBeTruthy();
    expect(screen.getByText(/1 PC\(s\) SEB ready, 1 missing SEB/)).toBeTruthy();
    expect(screen.getByText(/SEB ready v3\.7\.0/)).toBeTruthy();
    expect(screen.getByText(/SEB missing on this PC/)).toBeTruthy();
  });
});
