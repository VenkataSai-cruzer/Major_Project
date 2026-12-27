import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DeviceEnrollPage from './DeviceEnrollPage';
import api from '../lib/api';
import { getEnrolledDevice, saveEnrolledDevice } from '../lib/device';

vi.mock('../lib/api', () => ({
  default: { post: vi.fn() },
  getApiError: (error: { response?: { status?: number; data?: { error?: string; code?: string } } }) => ({
    status: error?.response?.status,
    message: error?.response?.data?.error || 'Request failed. Please try again.',
    code: error?.response?.data?.code,
  }),
}));

const post = vi.mocked(api.post);

function renderPage() {
  return render(
    <MemoryRouter>
      <DeviceEnrollPage />
    </MemoryRouter>
  );
}

describe('DeviceEnrollPage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, '', '/device-enroll');
    post.mockReset();
  });

  it('auto-enrolls from the link fragment, stores the device, and shows the computer name', async () => {
    post.mockResolvedValue({
      data: {
        deviceId: 'LAB-PC-07',
        name: 'LAB-PC-07',
        labRoom: 'Lab A',
        credential: 'device-secret',
      },
    });
    window.history.replaceState(null, '', '/device-enroll#code=one-time-code');

    renderPage();

    expect(await screen.findByText('This computer is enrolled')).toBeInTheDocument();
    expect(screen.getAllByText('LAB-PC-07').length).toBeGreaterThan(0);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith('/device-enroll', { code: 'one-time-code' });
    expect(getEnrolledDevice()).toEqual({
      deviceId: 'LAB-PC-07',
      credential: 'device-secret',
      name: 'LAB-PC-07',
      labRoom: 'Lab A',
    });
    // The one-time code is stripped from the address bar.
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('link', { name: /student sign in/i })).toHaveAttribute(
      'href',
      '/student/login'
    );
  });

  it('shows a clear error with Retry for an expired code, then succeeds on retry', async () => {
    post
      .mockRejectedValueOnce({
        response: { status: 410, data: { error: 'Expired', code: 'ENROLLMENT_CODE_EXPIRED' } },
      })
      .mockResolvedValueOnce({
        data: { deviceId: 'LAB-PC-08', name: 'LAB-PC-08', labRoom: 'Lab A', credential: 's3cret' },
      });
    window.history.replaceState(null, '', '/device-enroll#code=old-code');

    renderPage();

    expect(await screen.findByText(/code has expired/i)).toBeInTheDocument();
    expect(getEnrolledDevice()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /retry enrollment/i }));
    expect(await screen.findByText('This computer is enrolled')).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('shows the already-enrolled state and does not burn a new code without confirmation', async () => {
    saveEnrolledDevice({
      deviceId: 'LAB-PC-01',
      credential: 'existing-secret',
      name: 'LAB-PC-01',
      labRoom: 'Lab A',
    });
    window.history.replaceState(null, '', '/device-enroll#code=new-code');

    renderPage();

    // Confirmation form, not an automatic re-enroll.
    expect(await screen.findByText(/already enrolled as/i)).toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /re-enroll this computer/i })).toBeInTheDocument();
    expect(getEnrolledDevice()?.deviceId).toBe('LAB-PC-01');
  });

  it('enrolls from a manually entered code', async () => {
    post.mockResolvedValue({
      data: { deviceId: 'LAB-PC-12', name: 'LAB-PC-12', labRoom: 'Lab B', credential: 'manual-secret' },
    });
    renderPage();

    fireEvent.change(screen.getByLabelText(/enrollment code for this pc/i), {
      target: { value: '  manual-code  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^enroll this computer$/i }));

    await waitFor(() => expect(screen.getByText('This computer is enrolled')).toBeInTheDocument());
    expect(post).toHaveBeenCalledWith('/device-enroll', { code: 'manual-code' });
  });
});
