import { Router, Response } from 'express';
import db from '../db/database';
import { authenticate, AuthRequest } from '../middleware/auth';
import { generateCertificate } from '../services/certificateGenerator';
import { canManageExam } from '../services/examAccess';
import { examMaxMarks } from '../services/examGuard';
import { certificateSettings, computeResults, ensureCertificateCode } from '../services/results';

const router = Router();

router.get('/:sessionId', authenticate, async (req: AuthRequest, res: Response): Promise<void> => {
  const session = db.prepare('SELECT * FROM exam_sessions WHERE id = ?').get(req.params.sessionId) as any;
  if (!session) { res.status(404).json({ error: 'Session not found.', code: 'NOT_FOUND' }); return; }

  // Students may only download their own certificate; staff may retrieve any.
  if (req.user!.role === 'student' && session.studentId !== req.user!.id) {
    res.status(403).json({ error: 'You can only access your own results.', code: 'FORBIDDEN' });
    return;
  }
  if (!['submitted', 'under_review'].includes(session.status)) {
    res.status(400).json({ error: 'Exam not completed', code: 'EXAM_NOT_COMPLETED' }); return;
  }

  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.examId) as any;
  const student = db.prepare('SELECT * FROM users WHERE id = ?').get(session.studentId) as any;
  if (!exam || !student) { res.status(404).json({ error: 'Data not found', code: 'NOT_FOUND' }); return; }

  // Publish gate (server-side): a student gets no certificate before the
  // teacher publishes results. Staff must own the exam (admin exempt).
  if (req.user!.role === 'student') {
    if (!exam.resultsPublished) {
      res.status(403).json({
        error: 'Results are not published yet.',
        code: 'RESULTS_NOT_PUBLISHED',
      });
      return;
    }
  } else if (!canManageExam(req.user, exam)) {
    res.status(403).json({ error: 'You can only access certificates for your own examinations.', code: 'FORBIDDEN' });
    return;
  }

  if (session.violationCount >= exam.violationThreshold) {
    res.status(403).json({ error: 'Certificate not issued: violations exceeded threshold', code: 'CERTIFICATE_NOT_ISSUED', disqualified: true }); return;
  }

  const answered: any[] = JSON.parse(session.answeredQuestions || '[]');
  // Full exam maximum, not only answered questions (which inflated %).
  const maxScore = examMaxMarks(session.examId) || 100;
  const correct = answered.filter((q: any) => q.isCorrect).length;
  const accuracy = answered.length > 0 ? Math.round((correct / answered.length) * 100) : 0;

  const certCode = ensureCertificateCode(session.id, session.certificateCode);
  const settings = certificateSettings();
  const { rows } = computeResults(exam);
  const row = rows.find((r) => r.studentId === session.studentId);

  try {
    const pdfBytes = await generateCertificate({
      studentName: student.name,
      rollNo: student.rollNo,
      examTitle: exam.title,
      score: session.score,
      maxScore,
      accuracy,
      levelReached: session.currentLevel,
      violationCount: session.violationCount,
      completedAt: session.endTime || new Date().toISOString(),
      verificationCode: certCode,
      template: settings.template,
      institutionName: settings.institutionName,
      institutionTagline: settings.institutionTagline,
      principalName: settings.principalName,
      teacherLabel: settings.teacherLabel,
      principalLabel: settings.principalLabel,
      percentage: row?.percentage ?? null,
      grade: row?.grade ?? null,
      rank: row?.rank ?? null,
      section: row?.section ?? student.section ?? '',
      classYear: row?.classYear ?? student.classYear ?? '',
      department: row?.department ?? student.department ?? '',
    });

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="certificate-${student.rollNo}.pdf"`,
    });
    res.send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error('Certificate error:', err);
    res.status(500).json({ error: 'Certificate generation failed', code: 'CERTIFICATE_FAILED' });
  }
});

export default router;
