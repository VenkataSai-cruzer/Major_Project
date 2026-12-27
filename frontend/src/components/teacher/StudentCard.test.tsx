import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StudentCard from './StudentCard';

const baseStudent = {
  userId: 'student-1',
  systemNo: 7,
  name: 'Test Student',
  rollNo: 'S001',
  currentLevel: 'medium' as const,
  score: 40,
  questionsAnswered: 4,
  violationCount: 3,
  status: 'under_review',
  connected: true,
};

describe('StudentCard', () => {
  it('shows Release for an under-review student and calls onRelease', () => {
    const onRelease = vi.fn();
    render(<StudentCard student={baseStudent} onForceSubmit={vi.fn()} onRelease={onRelease} />);
    fireEvent.click(screen.getByRole('button', { name: /release/i }));
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it('shows Submit only for an active student', () => {
    const onForceSubmit = vi.fn();
    render(
      <StudentCard
        student={{ ...baseStudent, status: 'active', violationCount: 0 }}
        onForceSubmit={onForceSubmit}
        onRelease={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /release/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /submit/i }));
    expect(onForceSubmit).toHaveBeenCalledTimes(1);
  });

  it.each(['active', 'under_review'])(
    'shows Approve PC transfer for a %s student and calls onApproveTransfer',
    (status) => {
      const onApproveTransfer = vi.fn();
      render(
        <StudentCard
          student={{ ...baseStudent, status }}
          onForceSubmit={vi.fn()}
          onRelease={vi.fn()}
          onApproveTransfer={onApproveTransfer}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: /approve pc transfer/i }));
      expect(onApproveTransfer).toHaveBeenCalledTimes(1);
    }
  );

  it('hides Approve PC transfer once submitted and disables it while pending', () => {
    const { rerender } = render(
      <StudentCard
        student={{ ...baseStudent, status: 'submitted' }}
        onForceSubmit={vi.fn()}
        onApproveTransfer={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /approve pc transfer/i })).not.toBeInTheDocument();

    rerender(
      <StudentCard
        student={{ ...baseStudent, status: 'active' }}
        onForceSubmit={vi.fn()}
        onApproveTransfer={vi.fn()}
        transferPending
      />
    );
    expect(screen.getByRole('button', { name: /approving transfer/i })).toBeDisabled();
  });
});
