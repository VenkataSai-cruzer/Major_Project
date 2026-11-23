import { parseTimestamp } from './examTiming';

/**
 * Per-examination schedule and instructions.
 *
 * The window is optional. When present, the server only allows a start inside
 * it, and the session deadline is capped by `scheduledEndAt`, so an examination
 * can never run past its published window.
 */

export type ExamWindowState = 'unscheduled' | 'before' | 'open' | 'after';

export interface ExamScheduleFields {
  duration: number;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  instructions?: string;
}

export class ExamSettingsError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400
  ) {
    super(message);
    this.name = 'ExamSettingsError';
  }
}

const MAX_INSTRUCTIONS = 4000;

export function normalizeInstructions(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    throw new ExamSettingsError('VALIDATION_ERROR', 'Instructions must be text.');
  }
  if (value.length > MAX_INSTRUCTIONS) {
    throw new ExamSettingsError(
      'VALIDATION_ERROR',
      `Instructions must be at most ${MAX_INSTRUCTIONS} characters.`
    );
  }
  return value.trim();
}

/** Accept an ISO timestamp or a browser datetime-local value; store ISO UTC. */
export function normalizeScheduledAt(value: unknown, label: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    throw new ExamSettingsError('VALIDATION_ERROR', `${label} must be a date and time.`);
  }

  const trimmed = value.trim();
  const parsed = Date.parse(trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T'));
  if (!Number.isFinite(parsed)) {
    throw new ExamSettingsError('VALIDATION_ERROR', `${label} must be a valid date and time.`);
  }

  return new Date(parsed).toISOString();
}

export function validateScheduleWindow(
  scheduledStartAt: string | null,
  scheduledEndAt: string | null
): void {
  if (scheduledStartAt && scheduledEndAt) {
    const start = Date.parse(scheduledStartAt);
    const end = Date.parse(scheduledEndAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end <= start) {
      throw new ExamSettingsError(
        'VALIDATION_ERROR',
        'The examination end must be after its start.'
      );
    }
  }
}

/** Where the current time sits relative to the published window. */
export function examWindowState(
  exam: Pick<ExamScheduleFields, 'scheduledStartAt' | 'scheduledEndAt'>,
  now = Date.now()
): { state: ExamWindowState; startsAt: string | null; endsAt: string | null } {
  const startsAt = exam.scheduledStartAt && parseTimestamp(exam.scheduledStartAt) !== null
    ? exam.scheduledStartAt
    : null;
  const endsAt = exam.scheduledEndAt && parseTimestamp(exam.scheduledEndAt) !== null
    ? exam.scheduledEndAt
    : null;

  if (!startsAt && !endsAt) return { state: 'unscheduled', startsAt, endsAt };

  const startMs = parseTimestamp(startsAt);
  const endMs = parseTimestamp(endsAt);

  if (startMs !== null && now < startMs) return { state: 'before', startsAt, endsAt };
  if (endMs !== null && now >= endMs) return { state: 'after', startsAt, endsAt };
  return { state: 'open', startsAt, endsAt };
}
