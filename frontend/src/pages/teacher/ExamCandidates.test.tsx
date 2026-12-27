import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExamCandidates from './ExamCandidates';
import api from '../../lib/api';

vi.mock('../../lib/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
  getApiError: (error: { response?: { status?: number; data?: { error?: string; code?: string } } }) => ({
    status: error?.response?.status,
    message: error?.response?.data?.error || 'Request failed. Please try again.',
    code: error?.response?.data?.code,
  }),
}));

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

const candidatesPayload = {
  examId: 'exam-1',
  examTitle: 'Midterm',
  examStatus: 'draft',
  assignedTeacher: { id: 't1', name: 'Teacher One', rollNo: 'T001' },
  canStart: true,
  assigned: [],
  available: [],
  departments: [],
  summary: { assigned: 0, available: 0, started: 0 },
};

const seatingPayload = {
  mode: 'shuffle',
  assignments: [
    {
      studentId: 's1',
      rollNo: '2026CS001',
      name: 'Asha Rao',
      photoUrl: null,
      seatNo: 1,
      deviceId: 'LAB-PC-01',
      deviceName: 'LAB-PC-01',
      identityApproved: false,
    },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/teacher/exam/exam-1/candidates']}>
      <Routes>
        <Route path="/teacher/exam/:examId/candidates" element={<ExamCandidates />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('ExamCandidates seating', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    get.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('/seating')
          ? seatingPayload
          : url.endsWith('/exam/sections')
            ? { sections: [{ classYear: '3rd Year', section: 'A', count: 60 }] }
            : candidatesPayload,
      }) as never
    );
  });

  it('shows the seating table and approves identity per student', async () => {
    post.mockResolvedValue({ data: { ok: true, identityApproved: true } } as never);
    renderPage();

    expect(await screen.findByText('Asha Rao')).toBeInTheDocument();
    expect(screen.getByText(/waiting for invigilator/i)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /shuffle/i })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('button', { name: /approve identity/i }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/exam/exam-1/seating/s1/approve-identity')
    );
    expect(await screen.findByText(/^Approved$/)).toBeInTheDocument();
  });

  it('assigns seats in roll-number order when selected', async () => {
    post.mockResolvedValue({ data: seatingPayload } as never);
    renderPage();
    await screen.findByText('Asha Rao');

    fireEvent.click(screen.getByRole('radio', { name: /roll-number order/i }));
    fireEvent.click(screen.getByRole('button', { name: /re-assign seats/i }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/exam/exam-1/seating/assign', { mode: 'roll' })
    );
  });

  it('imports pasted CSV text and shows the summary with rejected rows', async () => {
    post.mockResolvedValue({
      data: {
        summary: { totalRows: 2, created: 1, reused: 0, rejected: 1 },
        rejected: [{ row: 3, rollNo: '2026CS009', reason: 'Missing name' }],
        students: [{ studentId: 's9', rollNo: '2026CS001', name: 'Asha Rao', photoUrl: null }],
      },
    } as never);
    renderPage();
    await screen.findByText('Asha Rao');

    fireEvent.change(screen.getByLabelText(/paste csv text/i), {
      target: { value: 'registeredNumber,name\n2026CS001,Asha Rao' },
    });
    fireEvent.click(screen.getByRole('button', { name: /import candidates/i }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/exam/exam-1/candidates/import-csv', {
        csvText: 'registeredNumber,name\n2026CS001,Asha Rao',
      })
    );
    expect(await screen.findByText('Import result')).toBeInTheDocument();
    expect(screen.getByText(/Row 3 · 2026CS009: Missing name/)).toBeInTheDocument();
  });

  it('adds students from a registry section with a timetable slot', async () => {
    post.mockResolvedValue({ data: { assigned: 58, total: 60, sections: [] } } as never);
    renderPage();
    await screen.findByText('Asha Rao');

    fireEvent.click(screen.getByLabelText(/3rd Year · Section A/));
    fireEvent.change(screen.getByLabelText(/timetable slot/i), {
      target: { value: 'Mon 10:00 Lab A' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add section students/i }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/exam/exam-1/candidates/from-sections', {
        sections: [{ classYear: '3rd Year', section: 'A' }],
        timetableSlot: 'Mon 10:00 Lab A',
      })
    );
    expect(await screen.findByText(/58 student\(s\) added/)).toBeInTheDocument();
  });

  it('shows a clear seating error when there are not enough PCs', async () => {
    post.mockRejectedValue({
      response: { status: 409, data: { error: 'Nope', code: 'SEATING_NOT_ENOUGH_PCS' } },
    } as never);
    renderPage();
    await screen.findByText('Asha Rao');

    fireEvent.click(screen.getByRole('button', { name: /re-assign seats/i }));
    expect(await screen.findByText(/not enough enrolled lab pcs/i)).toBeInTheDocument();
  });
});
