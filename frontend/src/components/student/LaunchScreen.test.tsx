import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LaunchScreen from './LaunchScreen';
import type { LaunchState } from '../../lib/launch';

const base: LaunchState = {
  examId: 'exam-1',
  launched: true,
  launchedAt: '2026-12-27T08:00:00.000Z',
  started: false,
  startedAt: null,
  canStart: false,
  identityApproved: false,
  seatAssigned: true,
  onAssignedPc: true,
  student: {
    name: 'Lab Student',
    rollNo: 'LABS001',
    photoUrl: null,
    seatNo: 23,
    deviceName: 'LAB-PC-23',
    labRoom: 'Lab A',
  },
  exam: {
    title: 'DBMS Mid Exam',
    subject: 'DBMS',
    description: 'DBMS',
    durationSeconds: 3600,
    totalMarks: 120,
    questionCount: 24,
    instructions: 'Read every question carefully.',
    violationThreshold: 3,
    timetableSlot: 'Mon 10:00',
  },
};

describe('LaunchScreen', () => {
  it('shows student + exam details and NO Start button before teacher Start', () => {
    render(
      <LaunchScreen state={base} fullscreen onEnterFullscreen={vi.fn()} starting={false} onStart={vi.fn()} />
    );
    expect(screen.getByText('Lab Student')).toBeTruthy();
    expect(screen.getByText(/LABS001/)).toBeTruthy();
    expect(screen.getByText(/Seat 23/)).toBeTruthy();
    expect(screen.getByText('DBMS Mid Exam')).toBeTruthy();
    expect(screen.getByText(/120 marks/)).toBeTruthy();
    expect(screen.getByText(/Read every question/)).toBeTruthy();
    expect(screen.getByText(/Waiting for your teacher to start/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Start Exam/ })).toBeNull();
  });

  it('shows Start after teacher Start only when identity approved; click starts', () => {
    const onStart = vi.fn();
    const { rerender } = render(
      <LaunchScreen
        state={{ ...base, started: true, canStart: false }}
        fullscreen
        onEnterFullscreen={vi.fn()}
        starting={false}
        onStart={onStart}
      />
    );
    const blocked = screen.getByRole('button', { name: /Waiting for invigilator approval/ });
    expect((blocked as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <LaunchScreen
        state={{ ...base, started: true, canStart: true, identityApproved: true }}
        fullscreen
        onEnterFullscreen={vi.fn()}
        starting={false}
        onStart={onStart}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Start Exam/ }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it('SEB exam opened in Chrome: clear SEB screen, no Start button', () => {
    render(
      <LaunchScreen
        state={{
          ...base, started: true, canStart: false,
          lockMode: 'seb', sebRequired: true, sebVerified: false, sebFallbackAllowed: false,
        }}
        fullscreen={false}
        onEnterFullscreen={vi.fn()}
        starting={false}
        onStart={vi.fn()}
      />
    );
    expect(screen.getByText(/This exam needs Safe Exam Browser/)).toBeTruthy();
    expect(screen.getByText(/cannot be written in Chrome/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Start Exam/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Click to enter exam window/ })).toBeNull();
  });

  it('fullscreen rejection fallback button is visible and clickable', () => {
    const onEnter = vi.fn();
    render(
      <LaunchScreen state={base} fullscreen={false} onEnterFullscreen={onEnter} starting={false} onStart={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: /Click to enter exam window/ }));
    expect(onEnter).toHaveBeenCalledTimes(1);
  });
});
