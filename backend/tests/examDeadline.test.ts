import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';
import {
  ensureSessionDeadline,
  remainingSecondsFor,
  startExamDeadlineSweeper,
  stopExamDeadlineSweeper,
  submitExpiredSessions,
} from '../src/services/examTiming';

const app = createApp();

/** An active examination owned by a teacher, with one assigned, signed-in student. */
async function fixture() {
  const teacher = await seedUser({ role: 'teacher' });
  const student = await seedUser();
  const examId = seedExam(teacher.id, 'active');
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
  const questionId = seedQuestion(examId);
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, student.id, teacher.id);

  const { agent } = await loginAgent(app, student.rollNo, student.password);
  return { teacher, student, examId, questionId, agent };
}

function pastDeadline(): string {
  return new Date(Date.now() - 60_000).toISOString();
}

function futureDeadline(): string {
  return new Date(Date.now() + 30 * 60_000).toISOString();
}

describe('Server-authoritative examination deadline', () => {
  it('fixes the deadline at start time and reports it to the student', async () => {
    const { examId, agent } = await fixture();

    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));

    const deadlineAt = started.body.deadlineAt as string;
    assert.ok(deadlineAt, 'start must return a server deadline');
    assert.ok(Date.parse(deadlineAt) > Date.now(), 'deadline must be in the future');
    assert.ok(started.body.serverTime);
    // Remaining must agree with deadline vs the server's own clock, however
    // long the request took on a slow runner (no fixed wall-clock window).
    const expectedRemaining = Math.round(
      (Date.parse(deadlineAt) - Date.parse(started.body.serverTime)) / 1000
    );
    assert.ok(
      Math.abs(started.body.remainingSeconds - expectedRemaining) <= 2,
      `remaining ${started.body.remainingSeconds} vs expected ${expectedRemaining}`
    );
    assert.ok(started.body.remainingSeconds <= 3600);

    const sessionId = started.body.id ?? started.body._id;
    const first = await agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(first.status, 200);
    assert.equal(first.body.deadlineAt, deadlineAt);
    assert.ok(first.body.remainingSeconds > 0);

    // Repeated reads never move the deadline.
    const second = await agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(second.body.deadlineAt, deadlineAt);
  });

  it('rejects an answer after the deadline and submits the session', async () => {
    const { examId, student, questionId, agent } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(pastDeadline(), sessionId);

    const answer = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId, selectedOption: 1, timeTaken: 1 });

    assert.equal(answer.status, 409);
    assert.equal(answer.body.code, 'EXAM_TIME_EXPIRED');
    assert.equal(answer.body.remainingSeconds, 0);

    const row = db
      .prepare('SELECT status, score, endTime FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { status: string; score: number; endTime: string | null };
    assert.equal(row.status, 'submitted');
    assert.equal(row.score, 0);
    assert.ok(row.endTime);
  });

  it('accepts an answer before the deadline', async () => {
    const { examId, student, questionId, agent } = await fixture();
    // Keep a question available at the next difficulty, so this attempt is not
    // finished by its answer and the session must stay active.
    seedQuestion(examId, 'medium');
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(futureDeadline(), sessionId);

    const answer = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId, selectedOption: 1, timeTaken: 2 });

    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.isCorrect, true);
    assert.ok(answer.body.remainingSeconds > 0);

    const row = db
      .prepare('SELECT status FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { status: string };
    assert.equal(row.status, 'active');
  });

  it('closes an expired session when it is read, so a reload cannot revive it', async () => {
    const { examId, student, agent } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(pastDeadline(), sessionId);

    const read = await agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(read.status, 200);
    assert.equal(read.body.status, 'submitted');
    assert.equal(read.body.remainingSeconds, 0);
    assert.ok(read.body.endTime);
  });

  it('does not extend an expired session on restart or resume', async () => {
    const { examId, agent } = await fixture();

    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200);
    const sessionId = started.body.id ?? started.body._id;

    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(pastDeadline(), sessionId);

    const resumed = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(resumed.status, 409);
    assert.equal(resumed.body.code, 'EXAM_TIME_EXPIRED');
    assert.equal(resumed.body.submitted, true);

    const row = db
      .prepare('SELECT status, deadlineAt FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { status: string; deadlineAt: string };
    assert.equal(row.status, 'submitted');
    assert.ok(Date.parse(row.deadlineAt) < Date.now(), 'deadline must not have been moved forward');
  });

  it('gives a legacy session a deadline derived from its start time', async () => {
    const { examId, student } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');

    const before = db
      .prepare('SELECT deadlineAt FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { deadlineAt: string | null };
    assert.equal(before.deadlineAt, null);

    const timing = ensureSessionDeadline(sessionId);
    assert.ok(timing);
    // Legacy deadline = startTime + duration; remaining must agree with it.
    const expectedLegacy = Math.round((Date.parse(timing!.deadlineAt) - Date.now()) / 1000);
    assert.ok(Math.abs(timing!.remainingSeconds - expectedLegacy) <= 2);
    assert.ok(timing!.remainingSeconds <= 3600);

    const after = db
      .prepare('SELECT deadlineAt FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { deadlineAt: string | null };
    assert.ok(after.deadlineAt);

    // The stored deadline is stable.
    assert.equal(ensureSessionDeadline(sessionId)!.deadlineAt, timing!.deadlineAt);
  });

  it('frequency of client interaction cannot add time', async () => {
    const { examId, student } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(futureDeadline(), sessionId);

    const deadline = ensureSessionDeadline(sessionId)!.deadlineAt;
    for (let i = 0; i < 5; i += 1) {
      assert.equal(ensureSessionDeadline(sessionId)!.deadlineAt, deadline);
    }

    const deadlineMs = Date.parse(deadline);
    assert.ok(remainingSecondsFor(deadline, deadlineMs - 10_000) <= 10);
    assert.equal(remainingSecondsFor(deadline, deadlineMs + 5_000), 0);
  });

  it('sweeps expired sessions and leaves live ones untouched', async () => {
    const { examId, student } = await fixture();
    const expiredSession = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(pastDeadline(), expiredSession);

    const liveStudent = await seedUser();
    const liveSession = seedSession(liveStudent.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(futureDeadline(), liveSession);

    const swept = submitExpiredSessions();
    assert.equal(swept.some((entry) => entry.sessionId === expiredSession), true);
    assert.equal(swept.some((entry) => entry.sessionId === liveSession), false);

    const rows = db
      .prepare('SELECT id, status FROM exam_sessions WHERE id IN (?, ?)')
      .all(expiredSession, liveSession) as Array<{ id: string; status: string }>;
    const byId = new Map(rows.map((row) => [row.id, row.status]));
    assert.equal(byId.get(expiredSession), 'submitted');
    assert.equal(byId.get(liveSession), 'active');

    const audit = db
      .prepare(
        "SELECT actorRole, metadata FROM audit_logs WHERE eventType = 'EXAM_SESSION_SUBMITTED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${expiredSession}%`) as { actorRole: string; metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(audit!.actorRole, 'system');
    assert.equal(JSON.parse(audit!.metadata).reason, 'timeout');
  });

  it('sweeps immediately on startup, covering a restart during an examination', async () => {
    const { examId, student } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(pastDeadline(), sessionId);

    const notified: string[] = [];
    startExamDeadlineSweeper((sessions) => {
      for (const session of sessions) notified.push(session.sessionId);
    }, 60_000);
    stopExamDeadlineSweeper();

    assert.equal(notified.includes(sessionId), true);
    const row = db
      .prepare('SELECT status FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { status: string };
    assert.equal(row.status, 'submitted');
  });

  it('keeps submission protected after expiry', async () => {
    const { examId, student, questionId, agent } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(pastDeadline(), sessionId);

    await agent.post(`/api/exam/session/${sessionId}/answer`).send({ questionId, selectedOption: 1 });

    const again = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId, selectedOption: 1 });
    assert.ok([400, 409].includes(again.status));
    assert.equal(again.body.code, 'INVALID_STATE');
  });

  it('never leaks another student deadline through the session endpoint', async () => {
    const { examId, student } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');
    db.prepare('UPDATE exam_sessions SET deadlineAt = ? WHERE id = ?').run(futureDeadline(), sessionId);

    const intruder = await seedUser();
    const intruderLogin = await loginAgent(app, intruder.rollNo, intruder.password);
    const res = await intruderLogin.agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(res.status, 403);
    assert.equal(JSON.stringify(res.body).includes('deadlineAt'), false);
    assert.equal((await request(app).get(`/api/exam/session/${sessionId}`)).status, 401);
  });
});
