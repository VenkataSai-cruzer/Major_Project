import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import AppShell from './AppShell';
import ExamStepNav from '../teacher/ExamStepNav';

vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { name: 'Test Teacher' }, logout: vi.fn() }),
}));
vi.mock('./ConnectionBanner', () => ({ default: () => null }));

describe('AppShell navigation order', () => {
  it('teacher nav is Home, Exams, Question Bank, Students, Settings', () => {
    render(<MemoryRouter initialEntries={['/teacher/exams']}><AppShell role="teacher"><p>Page</p></AppShell></MemoryRouter>);
    const links = screen.getAllByRole('link').map((a) => a.textContent?.trim());
    expect(links).toEqual(['Home', 'Exams', 'Question Bank', 'Students', 'Settings']);
    expect(screen.getByRole('link', { name: 'Exams' })).toHaveAttribute('aria-current', 'page');
  });
  it('admin nav follows setup order', () => {
    render(<MemoryRouter initialEntries={['/admin/lab/computers']}><AppShell role="admin"><p>Page</p></AppShell></MemoryRouter>);
    const links = screen.getAllByRole('link').map((a) => a.textContent?.trim());
    expect(links).toEqual(['Home', 'People', 'Students', 'Lab Computers', 'Backup', 'Certificates', 'Activity', 'Settings']);
    expect(screen.getByRole('link', { name: 'Lab Computers' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('ExamStepNav', () => {
  it('shows Prepare, Launch, Monitor, Results in order with back/next', () => {
    render(<MemoryRouter><ExamStepNav examId="e1" current="launch" examTitle="DBMS" /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /1 Prepare/ })).toHaveAttribute('href', '/teacher/exam/e1/prepare');
    expect(screen.getByRole('link', { name: /2 Launch/ })).toHaveAttribute('aria-current', 'step');
    expect(screen.getByRole('link', { name: /Next: Monitor/ })).toHaveAttribute('href', '/teacher/exam/e1/monitor');
    expect(screen.getByRole('link', { name: /Back: Prepare/ })).toBeInTheDocument();
  });
});
