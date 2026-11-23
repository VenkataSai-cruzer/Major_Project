import type { AuthRequest } from '../middleware/auth';

export interface ExamOwnershipRow {
  id: string;
  createdBy: string;
  assignedTeacherId: string | null;
}

/**
 * Examination management authority.
 *
 * Administrators may manage every examination. A teacher may manage only an
 * examination they created or were assigned to. Used by settings, candidate
 * assignment and results routes so ownership is enforced by the backend rather
 * than by hiding a control in the interface.
 */
export function canManageExam(user: AuthRequest['user'], exam: ExamOwnershipRow): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return (
    user.role === 'teacher' &&
    (exam.createdBy === user.id || exam.assignedTeacherId === user.id)
  );
}
