import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StudentRegistryPanel from './StudentRegistryPanel';
import api from '../../lib/api';

vi.mock('../../lib/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  getApiError: (error: { response?: { status?: number; data?: { error?: string; code?: string } } }) => ({
    status: error?.response?.status,
    message: error?.response?.data?.error || 'Request failed. Please try again.',
    code: error?.response?.data?.code,
  }),
}));

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const patch = vi.mocked(api.patch);

const registryPayload = {
  students: [
    {
      id: 's1',
      rollNo: '2026CS001',
      name: 'Asha Rao',
      department: 'CSE',
      classYear: '3rd Year',
      section: 'A',
      photoUrl: null,
      status: 'active',
    },
    {
      id: 's2',
      rollNo: '2026CS002',
      name: 'Bala Kumar',
      department: 'CSE',
      classYear: '3rd Year',
      section: 'B',
      photoUrl: null,
      status: 'suspended',
    },
  ],
  sections: [
    { classYear: '3rd Year', section: 'A', count: 1 },
    { classYear: '3rd Year', section: 'B', count: 1 },
  ],
};

describe('StudentRegistryPanel', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    patch.mockReset();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    get.mockResolvedValue({ data: registryPayload } as never);
  });

  it('shows registry students with class/section and section counts', async () => {
    render(<StudentRegistryPanel />);
    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText('Bala Kumar')).toBeInTheDocument();
    expect(screen.getAllByText(/3rd Year · Section A/).length).toBeGreaterThan(0);
    expect(screen.getByText(/2 students/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(
      '/admin/students/registry',
      expect.objectContaining({ params: expect.anything() })
    );
  });

  it('imports pasted registry CSV and shows created/reused/rejected report', async () => {
    post.mockResolvedValue({
      data: {
        summary: { totalRows: 3, created: 1, reused: 1, rejected: 1 },
        rejected: [{ row: 4, rollNo: '2026CS009', reason: 'Missing section' }],
        students: [],
      },
    } as never);
    render(<StudentRegistryPanel />);
    await screen.findByText('Asha Rao');

    fireEvent.change(screen.getByLabelText(/paste csv text/i), {
      target: { value: 'registeredNumber,name,classYear,section\n2026CS001,Asha Rao,3rd Year,A' },
    });
    fireEvent.click(screen.getByRole('button', { name: /import registry/i }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/admin/students/import-registry', {
        csvText: 'registeredNumber,name,classYear,section\n2026CS001,Asha Rao,3rd Year,A',
      })
    );
    expect(await screen.findByText('Import report')).toBeInTheDocument();
    expect(screen.getByText(/1 reused\/updated/)).toBeInTheDocument();
    expect(screen.getByText(/Row 4 · 2026CS009: Missing section/)).toBeInTheDocument();
  });

  it('edits a student class/section via PATCH', async () => {
    patch.mockResolvedValue({
      data: { student: { ...registryPayload.students[0], section: 'C' } },
    } as never);
    render(<StudentRegistryPanel />);
    await screen.findByText('Asha Rao');

    fireEvent.click(screen.getAllByRole('button', { name: /edit/i })[0]);
    fireEvent.change(screen.getByLabelText(/^section$/i), { target: { value: 'C' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        '/admin/candidates/s1',
        expect.objectContaining({ name: 'Asha Rao', classYear: '3rd Year', section: 'C' })
      )
    );
  });

  it('deactivates and reactivates students via PATCH status', async () => {
    patch.mockResolvedValue({ data: { student: { ...registryPayload.students[0], status: 'suspended' } } } as never);
    render(<StudentRegistryPanel />);
    await screen.findByText('Asha Rao');

    fireEvent.click(screen.getByRole('button', { name: /deactivate/i }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/admin/candidates/s1', { status: 'suspended' })
    );

    patch.mockResolvedValue({ data: { student: { ...registryPayload.students[1], status: 'active' } } } as never);
    fireEvent.click(screen.getAllByRole('button', { name: /reactivate/i })[1]);
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith('/admin/candidates/s2', { status: 'active' })
    );
  });
});
