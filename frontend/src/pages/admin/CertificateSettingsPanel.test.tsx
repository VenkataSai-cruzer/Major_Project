import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CertificateSettingsPanel from './CertificateSettingsPanel';
import api from '../../lib/api';

vi.mock('../../lib/api', () => ({
  default: { get: vi.fn(), patch: vi.fn() },
  getApiError: (error: any) => ({
    status: error?.response?.status,
    message: error?.response?.data?.error || 'Request failed.',
  }),
}));

const get = vi.mocked(api.get);
const patch = vi.mocked((api as any).patch);

describe('CertificateSettingsPanel', () => {
  beforeEach(() => {
    get.mockReset();
    patch.mockReset();
    get.mockResolvedValue({
      data: {
        settings: {
          template: 'classic', institutionName: 'SecureAssess Institute', institutionTagline: '',
          principalName: '', teacherLabel: 'Class Teacher', principalLabel: 'Principal',
        },
      },
    } as any);
  });

  it('loads and saves institution name', async () => {
    patch.mockImplementation(async (_url: string, body: any) => ({ data: { settings: body } }));
    render(<CertificateSettingsPanel />);
    const input = await screen.findByDisplayValue('SecureAssess Institute');
    fireEvent.change(input, { target: { value: 'Sri Sai Institute of Technology' } });
    fireEvent.click(screen.getByRole('button', { name: /Save certificate settings/ }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        '/admin/certificate-settings',
        expect.objectContaining({ institutionName: 'Sri Sai Institute of Technology' })
      )
    );
  });

  it('admin picks a certificate design and it is saved', async () => {
    patch.mockImplementation(async (_url: string, body: any) => ({ data: { settings: body } }));
    render(<CertificateSettingsPanel />);
    const modern = await screen.findByRole('radio', { name: /Modern Minimal/ });
    expect(screen.getByRole('radio', { name: /Classic Navy/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(modern);
    expect(modern).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: /Save certificate settings/ }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        '/admin/certificate-settings',
        expect.objectContaining({ template: 'modern' })
      )
    );
  });

  it('shows error with retry when load fails', async () => {
    get.mockRejectedValue({ response: { status: 500, data: { error: 'Server down' } } });
    render(<CertificateSettingsPanel />);
    expect(await screen.findByText(/Could not load certificate settings/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();
  });
});
