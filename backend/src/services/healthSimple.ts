import db from '../db/database';
import { isAgentOnline } from './agent';
import { getBackupStatus } from './backup';

/**
 * Simple health view for teacher/admin: plain words, no jargon.
 * "Are the computers online? How many students are writing? When was the
 * last backup? Are answers saving fast?"
 */

// Recent answer-save times (ms), ring buffer. Server-side only.
const answerLatencies: number[] = [];
const MAX_SAMPLES = 500;

export function recordAnswerLatency(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  answerLatencies.push(ms);
  if (answerLatencies.length > MAX_SAMPLES) answerLatencies.shift();
}

export function answerLatencySummary(): {
  samples: number;
  typicalMs: number | null;
  slowMs: number | null;
  label: 'fast' | 'okay' | 'slow' | 'no answers yet';
} {
  if (answerLatencies.length === 0) {
    return { samples: 0, typicalMs: null, slowMs: null, label: 'no answers yet' };
  }
  const sorted = [...answerLatencies].sort((a, b) => a - b);
  const at = (q: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]);
  const typicalMs = at(0.5);
  const slowMs = at(0.95);
  return {
    samples: sorted.length,
    typicalMs,
    slowMs,
    label: slowMs <= 300 ? 'fast' : slowMs <= 1000 ? 'okay' : 'slow',
  };
}

export function simpleHealth() {
  const devices = db
    .prepare(
      `SELECT id, name, deviceRole, status, agentCredentialHash, agentLastSeenAt, lastSeenAt
         FROM lab_devices WHERE deviceRole = 'student'`
    )
    .all() as any[];
  const now = Date.now();
  const onlinePcs = devices.filter((d) => {
    if (isAgentOnline(d)) return true;
    if (!d.lastSeenAt) return false;
    const seen = Date.parse(String(d.lastSeenAt).replace(' ', 'T') + 'Z');
    return Number.isFinite(seen) && now - seen <= 2 * 60 * 1000;
  }).length;

  const inExam = db
    .prepare(
      `SELECT COUNT(*) AS c FROM exam_sessions s JOIN exams e ON e.id = s.examId
        WHERE s.status = 'active' AND e.status = 'active'`
    )
    .get() as { c: number };

  let backup: { healthy: boolean; lastBackupAt: string | null; lastBackupAgeSeconds: number | null } | null = null;
  try {
    const b = getBackupStatus();
    backup = { healthy: b.healthy, lastBackupAt: b.lastBackupAt, lastBackupAgeSeconds: b.lastBackupAgeSeconds };
  } catch {
    backup = null;
  }

  return {
    onlinePcs,
    totalStudentPcs: devices.length,
    studentsInExam: Number(inExam.c) || 0,
    lastBackupAt: backup?.lastBackupAt ?? null,
    lastBackupAgeSeconds: backup?.lastBackupAgeSeconds ?? null,
    backupHealthy: backup?.healthy ?? false,
    answers: answerLatencySummary(),
    serverTime: new Date().toISOString(),
  };
}
