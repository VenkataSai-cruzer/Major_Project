import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DeviceAccessError from './DeviceAccessError';
import { saveEnrolledDevice } from '../../lib/device';

describe('DeviceAccessError', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('shows what happened, what to do, this computer, and a working Retry', () => {
    saveEnrolledDevice({
      deviceId: 'LAB-PC-09',
      credential: 'secret',
      name: 'LAB-PC-09',
      labRoom: 'Lab A',
    });
    const onRetry = vi.fn();
    render(<DeviceAccessError code="EXAM_DEVICE_MISMATCH" onRetry={onRetry} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/bound to another computer/i)).toBeInTheDocument();
    expect(screen.getByText(/ask your teacher to approve a pc transfer/i)).toBeInTheDocument();
    expect(screen.getAllByText(/LAB-PC-09/).length).toBeGreaterThan(0);
    expect(screen.getByText(/EXAM_DEVICE_MISMATCH/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('disables Retry while checking and says the PC is not enrolled', () => {
    render(<DeviceAccessError code="EXAM_DEVICE_UNAUTHORIZED" onRetry={vi.fn()} retrying />);
    expect(screen.getAllByText(/not enrolled/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /checking/i })).toBeDisabled();
  });

  it('falls back to the server message for an unknown code', () => {
    render(<DeviceAccessError code="EXAM_SOMETHING" message="Server said no" onRetry={vi.fn()} />);
    expect(screen.getByText('Server said no')).toBeInTheDocument();
    expect(screen.getByText(/call the invigilator/i)).toBeInTheDocument();
  });
});
