import { ExamSettingsError } from './examSettings';

/**
 * Answer scoring with optional negative marking.
 *
 * `negativeMarking` is the fraction of a question's points removed for a wrong
 * answer (0 = off, 0.25, 0.33, 0.5, 1). The score never drops below zero; a
 * wrong answer still records a negative `pointsEarned` so the student's attempt
 * history is honest about the penalty.
 */

export const NEGATIVE_MARKING_OPTIONS = [0, 0.25, 0.33, 0.5, 1] as const;

export function normalizeNegativeMarking(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const factor = Number(value);
  if (!Number.isFinite(factor) || factor < 0 || factor > 1) {
    throw new ExamSettingsError(
      'VALIDATION_ERROR',
      'Negative marking must be a fraction between 0 (off) and 1 (full question points).'
    );
  }
  return Math.round(factor * 100) / 100;
}

/** Points awarded for one answer; negative for a penalised wrong answer. */
export function pointsForAnswer(
  isCorrect: boolean,
  points: number,
  negativeMarking: number
): number {
  const base = Number.isFinite(points) && points > 0 ? points : 0;
  if (isCorrect) return base;

  const factor = Number.isFinite(negativeMarking) && negativeMarking > 0 ? negativeMarking : 0;
  if (factor === 0) return 0;
  return -Math.max(1, Math.round(base * factor));
}

/** Apply a delta to a cumulative score, clamped at zero. */
export function applyScoreDelta(currentScore: number, delta: number): number {
  const current = Number.isFinite(currentScore) ? currentScore : 0;
  return Math.max(0, current + delta);
}
