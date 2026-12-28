import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import StudentLobbyPage from './StudentLobbyPage';
import api from '../lib/api';

vi.mock('../lib/api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  getApiError: () => ({ status: 403, message: 'This computer is not enrolled for examinations. Call the invigilator.' }),
}));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ refreshProfile: vi.fn() }),
}));

const waiting = {
  state: 'waiting',
  message: 'Waiting for teacher to start',
  device: { name: 'LAB1-001', deviceId: 'LAB1-001', labRoom: 'Lab 1' },
  examId: 'e1',
  canStart: false,
  started: false,
  identityApproved: true,
  student: { name: 'Ananya Sharma', rollNo: '21CS001', photoUrl: null, seatNo: 7, deviceName: 'LAB1-001', labRoom: 'Lab 1' },
  exam: { title: 'DBMS Mid Semester', subject: 'DBMS', durationSeconds: 3600, totalMarks: 100, questionCount: 40, instructions: '' },
};

describe('StudentLobbyPage (no login, no password)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows assigned student + exam automatically, Start OFF waiting for teacher', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: waiting } as any);
    render(<MemoryRouter><StudentLobbyPage /></MemoryRouter>);
    expect(await screen.findByText('Ananya Sharma')).toBeTruthy();
    expect(screen.getByText(/Registered No: 21CS001/)).toBeTruthy();
    expect(screen.getByText('DBMS Mid Semester')).toBeTruthy();
    const btn = screen.getByRole('button', { name: /Waiting for teacher to start/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(document.querySelector('input')).toBeNull();
  });

  it('Start enables only when server says canStart', async () => {
    vi.mocked(api.get).mockResolvedValue({ data: { ...waiting, state: 'ready', canStart: true, started: true } } as any);
    render(<MemoryRouter><StudentLobbyPage /></MemoryRouter>);
    const btn = await screen.findByRole('button', { name: /Start Exam/ }) as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
  });

  it('unenrolled PC shows invigilator message, never a login form', async () => {
    vi.mocked(api.get).mockRejectedValue(new Error('403'));
    render(<MemoryRouter><StudentLobbyPage /></MemoryRouter>);
    expect((await screen.findAllByText(/call the invigilator/i)).length).toBeGreaterThan(0);
    expect(document.querySelector('input')).toBeNull();
  });
});
