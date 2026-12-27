import { Router, Response } from 'express';
import db from '../db/database';
import { authenticate, requireTeacher, AuthRequest } from '../middleware/auth';
import { logAudit, requestMeta } from '../services/audit';
import { canManageExam } from '../services/examAccess';
import { normalizeNegativeMarking } from '../services/scoring';
import { normalizeLockMode } from '../services/seb';
import {
  ExamSettingsError,
  examWindowState,
  normalizeInstructions,
  normalizeScheduledAt,
  validateScheduleWindow,
} from '../services/examSettings';

/**
 * Examination schedule and instructions. Staff-only and limited to the owning
 * teacher (or an administrator). The schedule window is enforced at start time;
 * this route only records it.
 */
const router = Router();

interface ExamSettingsRow {
  id: string;
  createdBy: string;
  assignedTeacherId: string | null;
  status: string;
  instructions: string;
  scheduledStartAt: string | null;
  scheduledEndAt: string | null;
  negativeMarking: number;
  revealAnswers: number;
  lockMode: string;
  sebFallbackAllowed: number;
}

function readExam(examId: string): ExamSettingsRow | undefined {
  return db
    .prepare(
      `SELECT id, createdBy, assignedTeacherId, status, instructions, scheduledStartAt, scheduledEndAt,
              negativeMarking, revealAnswers, lockMode, sebFallbackAllowed
         FROM exams WHERE id = ?`
    )
    .get(examId) as ExamSettingsRow | undefined;
}

router.patch(
  '/:examId/settings',
  authenticate,
  requireTeacher,
  (req: AuthRequest, res: Response): void => {
    const exam = readExam(req.params.examId);
    if (!exam) {
      res.status(404).json({ error: 'Exam not found.', code: 'NOT_FOUND' });
      return;
    }
    if (!canManageExam(req.user, exam)) {
      res.status(403).json({ error: 'You can only manage your own examinations.', code: 'FORBIDDEN' });
      return;
    }

    const body = req.body || {};

    try {
      const instructions =
        body.instructions === undefined ? exam.instructions : normalizeInstructions(body.instructions);
      const scheduledStartAt =
        body.scheduledStartAt === undefined
          ? exam.scheduledStartAt
          : normalizeScheduledAt(body.scheduledStartAt, 'Scheduled start');
      const scheduledEndAt =
        body.scheduledEndAt === undefined
          ? exam.scheduledEndAt
          : normalizeScheduledAt(body.scheduledEndAt, 'Scheduled end');

      validateScheduleWindow(scheduledStartAt, scheduledEndAt);

      const negativeMarking =
        body.negativeMarking === undefined
          ? Number(exam.negativeMarking) || 0
          : normalizeNegativeMarking(body.negativeMarking);

      const revealAnswers =
        body.revealAnswers === undefined ? Number(exam.revealAnswers) || 0 : body.revealAnswers ? 1 : 0;

      // Phase 5 strong lock: 'browser' (Chrome kiosk) or 'seb' (Safe Exam
      // Browser required, server-verified). Fallback is explicit opt-in.
      if (body.lockMode !== undefined && body.lockMode !== 'browser' && body.lockMode !== 'seb') {
        res.status(400).json({ error: 'Lock mode must be browser or seb.', code: 'VALIDATION_ERROR' });
        return;
      }
      const lockMode = body.lockMode === undefined ? normalizeLockMode(exam.lockMode) : body.lockMode;
      const sebFallbackAllowed =
        lockMode === 'seb' &&
        (body.sebFallbackAllowed === undefined
          ? !!exam.sebFallbackAllowed
          : !!body.sebFallbackAllowed)
          ? 1
          : 0;

      db.prepare(
        `UPDATE exams
            SET instructions = ?, scheduledStartAt = ?, scheduledEndAt = ?, negativeMarking = ?,
                revealAnswers = ?, lockMode = ?, sebFallbackAllowed = ?
          WHERE id = ?`
      ).run(instructions, scheduledStartAt, scheduledEndAt, negativeMarking, revealAnswers, lockMode, sebFallbackAllowed, exam.id);

      logAudit({
        eventType: 'EXAM_UPDATED',
        actorId: req.user!.id,
        actorRole: req.user!.role,
        targetUserId: null,
        ...requestMeta(req),
        metadata: {
          examId: exam.id,
          scheduledStartAt,
          scheduledEndAt,
          instructionsLength: instructions.length,
          negativeMarking,
          revealAnswers: !!revealAnswers,
          lockMode,
          sebFallbackAllowed: !!sebFallbackAllowed,
        },
      });

      const updated = readExam(exam.id);
      res.json({
        exam: updated ? { ...updated, _id: updated.id } : null,
        window: updated ? examWindowState(updated) : null,
      });
    } catch (error) {
      if (error instanceof ExamSettingsError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Exam settings update failed:', error instanceof Error ? error.message : 'unknown');
      res.status(500).json({ error: 'Request failed.', code: 'INTERNAL_ERROR' });
    }
  }
);

export default router;
