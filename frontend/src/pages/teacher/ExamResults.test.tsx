import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ExamResults from './ExamResults';
import api from '../../lib/api';

vi.mock('../../lib/api', () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
  getApiError: (error: any) => ({
    status: error?.response?.status,
    message: error?.response?.data?.error || 'Request failed. Please try again.',
    code: error?.response?.data?.code,
  }),
  getBlobApiError: async (error: any) => ({
    status: error?.response?.status,
    message: error?.response?.data?.error || 'Download failed.',
    code: error?.response?.data?.code,
  }),
}));

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);

const row = {
  studentId: 's1', name: 'Asha Topper', rollNo: '2026CS001', systemNo: 1,
  department: 'CSE', assignedAt: null, sessionId: 'sess1', sessionStatus: 'submitted',
  score: 90, answeredCount: 2, correctCount: 2, accuracy: 100, violationCount: 0,
  startedAt: null, endedAt: null, certificateCode: 'SA-1',
  percentage: 90, grade: 'A+', result: 'Pass', rank: 1, wrongCount: 0,
  skippedCount: 0, section: 'CSE-A', classYear: '3rd Year',
  certificateEligible: true, certificateSkipReason: null,
};

const payload = {
  exam: {
    id: 'exam-1', title: 'DBMS Mid Semester', status: 'completed',
    resultsPublished: true, scheduledStartAt: null, scheduledEndAt: null,
    maxMarks: 100, negativeMarking: 0, passPercentage: 40, resultsGeneratedAt: null,
  },
  summary: {
    assigned: 1, notStarted: 0, inProgress: 0, submitted: 1, underReview: 0,
    disqualified: 0, withViolations: 0, averageScore: 90, highestScore: 90,
    appeared: 1, passed: 1, failed: 0, absent: 0, passPercentage: 100,
    averagePercentage: 90, topper: { name: 'Asha Topper', rollNo: '2026CS001', score: 90, percentage: 90 },
  },
  results: [row],
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/teacher/exam/exam-1/results']}>
      <Routes>
        <Route path="/teacher/exam/:examId/results" element={<ExamResults />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('ExamResults generation and downloads', () => {
  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
    get.mockImplementation(async (url: string) => {
      if (url.endsWith('/results')) return { data: payload, headers: {} };
      if (url.endsWith('/audit')) return { data: { events: [] }, headers: {} };
      return { data: new Blob(['x']), headers: { 'x-included-count': '1', 'x-skipped-count': '0' } };
    });
  });

  it('shows rank, grade, result and generates with pass percentage', async () => {
    post.mockResolvedValue({
      data: { summary: { passed: 1, failed: 0, absent: 0 } },
    } as any);
    renderPage();
    expect((await screen.findAllByText('Asha Topper')).length).toBeGreaterThan(0);
    expect(screen.getByText('90% · A+')).toBeInTheDocument();
    expect(screen.getByText('Pass')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Pass percentage'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: /Generate results/ }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/exam/exam-1/results/generate', { passPercentage: 50 })
    );
  });

  it('downloads results PDF and per-exam certificates ZIP from this exam page', async () => {
    renderPage();
    await screen.findAllByText('Asha Topper');

    fireEvent.click(screen.getByRole('button', { name: /Results PDF/ }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/exam/exam-1/results/pdf', { responseType: 'blob' })
    );

    fireEvent.click(screen.getByRole('button', { name: /Certificates ZIP/ }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/exam/exam-1/certificates.zip', { responseType: 'blob' })
    );
  });

  it('per-student certificate button downloads that student certificate', async () => {
    renderPage();
    await screen.findAllByText('Asha Topper');
    fireEvent.click(screen.getByRole('button', { name: /Certificate$/ }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith('/certificate/sess1', { responseType: 'blob' })
    );
  });
});
