import db from '../db/database';
import { examMaxMarks } from './examGuard';
import {
  CERTIFICATE_TEMPLATES, isCertificateTemplate, type CertificateTemplate,
} from './certificateGenerator';

/**
 * Results generation: everything is recomputed from stored sessions on
 * every call, so generating again after a change (release from review,
 * pass % change, late submission) is always safe and idempotent.
 * The stored session score is the source of truth — negative marking and
 * violation deductions were already applied live by the server.
 */

export interface AnsweredEntry {
  questionId?: string;
  isCorrect?: boolean;
  difficulty?: string;
  pointsEarned?: number;
}

export interface BreakdownRow {
  label: string;
  correct: number;
  total: number;
  marks: number;
}

export interface ComputedResult {
  studentId: string;
  name: string;
  rollNo: string;
  systemNo: number;
  department: string;
  classYear: string;
  section: string;
  assignedAt: string | null;
  sessionId: string | null;
  sessionStatus: string;
  score: number;
  maxMarks: number;
  percentage: number | null;
  grade: string | null;
  result: 'Pass' | 'Fail' | 'Absent' | 'In progress' | 'Under review' | 'Disqualified' | 'Not started';
  rank: number | null;
  answeredCount: number;
  correctCount: number;
  wrongCount: number;
  skippedCount: number | null;
  accuracy: number;
  violationCount: number;
  violationPenalty: number;
  startedAt: string | null;
  endedAt: string | null;
  certificateCode: string | null;
  certificateEligible: boolean;
  certificateSkipReason: string | null;
  difficultyBreakdown: BreakdownRow[];
  topicBreakdown: BreakdownRow[];
}

export interface ResultsSummary {
  assigned: number;
  appeared: number;
  notStarted: number;
  absent: number;
  inProgress: number;
  submitted: number;
  underReview: number;
  disqualified: number;
  passed: number;
  failed: number;
  passPercentage: number;
  withViolations: number;
  averageScore: number;
  averagePercentage: number;
  highestScore: number;
  topper: { name: string; rollNo: string; score: number; percentage: number } | null;
}

export const DEFAULT_PASS_PERCENTAGE = 40;

export function gradeFor(percentage: number, passPercentage: number): string {
  if (percentage < passPercentage) return 'F';
  if (percentage >= 90) return 'A+';
  if (percentage >= 80) return 'A';
  if (percentage >= 70) return 'B';
  if (percentage >= 60) return 'C';
  if (percentage >= 50) return 'D';
  return 'E';
}

function parseAnswered(raw: unknown): AnsweredEntry[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const FINAL_STATUSES = ['submitted', 'under_review', 'disqualified'];

export function computeResults(exam: any): { rows: ComputedResult[]; summary: ResultsSummary } {
  const examId = exam.id as string;
  const maxMarks = examMaxMarks(examId);
  const passPercentage =
    exam.passPercentage === null || exam.passPercentage === undefined
      ? DEFAULT_PASS_PERCENTAGE
      : Number(exam.passPercentage);
  const deductionPerViolation = Number(exam.pointDeductionPerViolation) || 0;
  const violationThreshold = Number(exam.violationThreshold) || 3;

  const totalQuestions = (
    db.prepare('SELECT COUNT(*) AS n FROM questions WHERE examId = ?').get(examId) as { n: number }
  ).n;
  const topicByQuestion = new Map<string, string>(
    (db.prepare('SELECT id, topic FROM questions WHERE examId = ?').all(examId) as any[]).map(
      (q) => [q.id, q.topic || 'General']
    )
  );

  const assigned = db
    .prepare(
      `SELECT e.assignedAt, u.id AS studentId, u.name, u.rollNo, u.systemNo,
              u.department, u.classYear, u.section
         FROM exam_candidate_eligibilities e
         JOIN users u ON u.id = e.studentId
        WHERE e.examId = ?
        ORDER BY u.rollNo ASC`
    )
    .all(examId) as any[];
  const sessions = db
    .prepare(
      `SELECT s.*, u.name, u.rollNo, u.systemNo, u.department, u.classYear, u.section
         FROM exam_sessions s JOIN users u ON u.id = s.studentId
        WHERE s.examId = ?`
    )
    .all(examId) as any[];
  const sessionByStudent = new Map(sessions.map((s) => [s.studentId, s]));

  const people: Array<{ person: any; session: any | undefined; assignedAt: string | null }> = [];
  const seen = new Set<string>();
  for (const person of assigned) {
    seen.add(person.studentId);
    people.push({ person, session: sessionByStudent.get(person.studentId), assignedAt: person.assignedAt });
  }
  // A completed attempt is never hidden because the roster changed.
  for (const session of sessions) {
    if (seen.has(session.studentId)) continue;
    people.push({
      person: {
        studentId: session.studentId, name: session.name, rollNo: session.rollNo,
        systemNo: session.systemNo, department: session.department,
        classYear: session.classYear, section: session.section,
      },
      session,
      assignedAt: null,
    });
  }

  const rows: ComputedResult[] = people.map(({ person, session, assignedAt }) => {
    const answered = parseAnswered(session?.answeredQuestions);
    const correctCount = answered.filter((a) => a.isCorrect).length;
    const status: string = session?.status ?? 'not_started';
    const isFinal = FINAL_STATUSES.includes(status);
    const score = Number(session?.score) || 0;
    const percentage = isFinal && maxMarks > 0 ? Math.round((score / maxMarks) * 1000) / 10 : null;
    const violationCount = Number(session?.violationCount) || 0;

    let result: ComputedResult['result'];
    if (status === 'not_started' || status === 'pending') result = 'Absent';
    else if (status === 'active') result = 'In progress';
    else if (status === 'disqualified') result = 'Disqualified';
    else if (status === 'under_review') result = 'Under review';
    else result = percentage !== null && percentage >= passPercentage ? 'Pass' : 'Fail';

    const certificateEligible =
      !!session &&
      ['submitted', 'under_review'].includes(status) &&
      violationCount < violationThreshold;
    const certificateSkipReason = certificateEligible
      ? null
      : !session || status === 'not_started' || status === 'pending'
        ? 'Absent — did not write the exam'
        : status === 'active'
          ? 'Exam still in progress'
          : status === 'disqualified' || violationCount >= violationThreshold
            ? 'Violations exceeded the limit'
            : 'Not eligible';

    const difficulty = new Map<string, BreakdownRow>();
    const topics = new Map<string, BreakdownRow>();
    for (const entry of answered) {
      const dLabel = (entry.difficulty || 'easy').replace(/^./, (c) => c.toUpperCase());
      const tLabel = (entry.questionId && topicByQuestion.get(entry.questionId)) || 'General';
      for (const [map, label] of [[difficulty, dLabel], [topics, tLabel]] as const) {
        const row = map.get(label) ?? { label, correct: 0, total: 0, marks: 0 };
        row.total += 1;
        if (entry.isCorrect) row.correct += 1;
        row.marks += Number(entry.pointsEarned) || 0;
        map.set(label, row);
      }
    }
    const order = ['Easy', 'Medium', 'Hard'];

    return {
      studentId: person.studentId,
      name: person.name,
      rollNo: person.rollNo,
      systemNo: Number(person.systemNo) || 0,
      department: person.department ?? '',
      classYear: person.classYear ?? '',
      section: person.section ?? '',
      assignedAt,
      sessionId: session?.id ?? null,
      sessionStatus: status,
      score,
      maxMarks,
      percentage,
      grade: percentage === null ? null : gradeFor(percentage, passPercentage),
      result,
      rank: null,
      answeredCount: answered.length,
      correctCount,
      wrongCount: answered.length - correctCount,
      skippedCount: isFinal ? Math.max(0, totalQuestions - answered.length) : null,
      accuracy: answered.length > 0 ? Math.round((correctCount / answered.length) * 100) : 0,
      violationCount,
      violationPenalty: violationCount * deductionPerViolation,
      startedAt: session?.startTime ?? null,
      endedAt: session?.endTime ?? null,
      certificateCode: session?.certificateCode ?? null,
      certificateEligible,
      certificateSkipReason,
      difficultyBreakdown: [...difficulty.values()].sort(
        (a, b) => order.indexOf(a.label) - order.indexOf(b.label)
      ),
      topicBreakdown: [...topics.values()].sort((a, b) => a.label.localeCompare(b.label)),
    };
  });

  // Competition ranking ("1224"): equal scores share a rank. Only final,
  // non-disqualified attempts are ranked.
  const ranked = rows
    .filter((r) => ['submitted', 'under_review'].includes(r.sessionStatus))
    .sort((a, b) => b.score - a.score || a.rollNo.localeCompare(b.rollNo));
  ranked.forEach((row, index) => {
    row.rank = index > 0 && ranked[index - 1].score === row.score ? ranked[index - 1].rank : index + 1;
  });

  const submitted = rows.filter((r) => r.sessionStatus === 'submitted');
  const appearedRows = rows.filter((r) => FINAL_STATUSES.includes(r.sessionStatus));
  const passed = submitted.filter((r) => r.result === 'Pass').length;
  const failed = submitted.filter((r) => r.result === 'Fail').length;
  const top = ranked[0] ?? null;

  const summary: ResultsSummary = {
    assigned: rows.length,
    appeared: appearedRows.length,
    notStarted: rows.filter((r) => r.sessionStatus === 'not_started').length,
    absent: rows.filter((r) => r.result === 'Absent').length,
    inProgress: rows.filter((r) => r.sessionStatus === 'active').length,
    submitted: submitted.length,
    underReview: rows.filter((r) => r.sessionStatus === 'under_review').length,
    disqualified: rows.filter((r) => r.sessionStatus === 'disqualified').length,
    passed,
    failed,
    passPercentage:
      passed + failed > 0 ? Math.round((passed / (passed + failed)) * 1000) / 10 : 0,
    withViolations: rows.filter((r) => r.violationCount > 0).length,
    averageScore: appearedRows.length
      ? Math.round((appearedRows.reduce((s, r) => s + r.score, 0) / appearedRows.length) * 10) / 10
      : 0,
    averagePercentage:
      appearedRows.length && maxMarks > 0
        ? Math.round((appearedRows.reduce((s, r) => s + (r.percentage ?? 0), 0) / appearedRows.length) * 10) / 10
        : 0,
    highestScore: top ? top.score : 0,
    topper: top
      ? { name: top.name, rollNo: top.rollNo, score: top.score, percentage: top.percentage ?? 0 }
      : null,
  };

  return { rows, summary };
}

/** Certificate verification code, created once and then stable. */
export function ensureCertificateCode(sessionId: string, existing?: string | null): string {
  if (existing) return existing;
  const row = db.prepare('SELECT certificateCode FROM exam_sessions WHERE id = ?').get(sessionId) as
    | { certificateCode: string | null }
    | undefined;
  if (row?.certificateCode) return row.certificateCode;
  const code = `SA-${Date.now().toString(36).toUpperCase()}-${Math.random()
    .toString(36)
    .slice(2, 7)
    .toUpperCase()}`;
  db.prepare('UPDATE exam_sessions SET certificateCode = ? WHERE id = ?').run(code, sessionId);
  return code;
}

export interface CertificateSettings {
  /** Certificate design: classic (default) / modern / royal / emerald. */
  template: CertificateTemplate;
  institutionName: string;
  institutionTagline: string;
  principalName: string;
  teacherLabel: string;
  principalLabel: string;
}

function labSetting(key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM lab_settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value?.trim() ? row.value.trim() : null;
  } catch {
    return null;
  }
}

/** Admin setting (lab_settings) wins, then env, then a clear placeholder. */
export function certificateSettings(): CertificateSettings {
  const storedTemplate = labSetting('certificateTemplate') || process.env.CERTIFICATE_TEMPLATE;
  return {
    template: isCertificateTemplate(storedTemplate) ? storedTemplate : 'classic',
    institutionName:
      labSetting('institutionName') || process.env.INSTITUTION_NAME || 'SecureAssess Institute',
    institutionTagline:
      labSetting('institutionTagline') || process.env.INSTITUTION_TAGLINE || '',
    principalName: labSetting('principalName') || process.env.PRINCIPAL_NAME || '',
    teacherLabel: labSetting('teacherSignatureLabel') || 'Class Teacher',
    principalLabel: labSetting('principalSignatureLabel') || 'Principal',
  };
}

export function updateCertificateSettings(input: Partial<CertificateSettings>): CertificateSettings {
  const map: Array<[Exclude<keyof CertificateSettings, 'template'>, string, number]> = [
    ['institutionName', 'institutionName', 120],
    ['institutionTagline', 'institutionTagline', 160],
    ['principalName', 'principalName', 80],
    ['teacherLabel', 'teacherSignatureLabel', 60],
    ['principalLabel', 'principalSignatureLabel', 60],
  ];
  if (input.template !== undefined) {
    if (!isCertificateTemplate(input.template)) {
      throw new Error(
        `template must be one of: ${CERTIFICATE_TEMPLATES.map((t) => t.id).join(', ')}.`
      );
    }
    db.prepare(
      `INSERT INTO lab_settings (key, value, updatedAt) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = datetime('now')`
    ).run('certificateTemplate', input.template);
  }
  for (const [field, key, max] of map) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > max) {
      throw new Error(`${field} must be text up to ${max} characters.`);
    }
    db.prepare(
      `INSERT INTO lab_settings (key, value, updatedAt) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = datetime('now')`
    ).run(key, value.trim());
  }
  return certificateSettings();
}
