import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

async function agentFor(role: 'admin' | 'teacher' | 'student') {
  const user = await seedUser({ role });
  const { agent } = await loginAgent(app, user.rollNo, user.password);
  return { user, agent };
}

function liveExam(teacherId: string, status: 'draft' | 'active' = 'active') {
  const examId = seedExam(teacherId, status);
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacherId, examId);
  const questionId = seedQuestion(examId, 'easy');
  return { examId, questionId };
}

async function assign(studentId: string, examId: string, by: string) {
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, studentId, by);
}

function inMinutes(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

describe('Examination schedule, instructions, results and lifecycle audit', () => {
  it('stores schedule and instructions, and exposes them to staff and students', async () => {
    const owner = await agentFor('teacher');
    const { examId } = liveExam(owner.user.id);

    const saved = await owner.agent.patch(`/api/exam/${examId}/settings`).send({
      instructions: 'Bring your roll number slip. No external devices.\nRead every question twice.',
      scheduledStartAt: inMinutes(30),
      scheduledEndAt: inMinutes(120),
    });

    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.exam.scheduledStartAt !== null, true);
    assert.equal(saved.body.window.state, 'before');
    assert.match(saved.body.exam.instructions, /roll number slip/);

    const asTeacher = await owner.agent.get(`/api/exam/${examId}`);
    assert.equal(asTeacher.status, 200);
    assert.match(asTeacher.body.instructions, /No external devices/);
    assert.ok(asTeacher.body.scheduledStartAt);
  });

  it('validates the window and restricts settings to the owning staff', async () => {
    const owner = await agentFor('teacher');
    const other = await agentFor('teacher');
    const student = await agentFor('student');
    const { examId } = liveExam(owner.user.id);

    assert.equal(
      (await owner.agent.patch(`/api/exam/${examId}/settings`).send({
        scheduledStartAt: inMinutes(60),
        scheduledEndAt: inMinutes(30),
      })).status,
      400
    );
    assert.equal(
      (await owner.agent.patch(`/api/exam/${examId}/settings`).send({ scheduledStartAt: 'not-a-date' }))
        .status,
      400
    );
    assert.equal(
      (await other.agent.patch(`/api/exam/${examId}/settings`).send({ instructions: 'nope' })).status,
      403
    );
    assert.equal(
      (await student.agent.patch(`/api/exam/${examId}/settings`).send({ instructions: 'nope' })).status,
      403
    );
  });

  it('refuses a start before the window opens and after it closes', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const { examId } = liveExam(owner.user.id);
    await assign(student.user.id, examId, owner.user.id);

    await owner.agent.patch(`/api/exam/${examId}/settings`).send({
      scheduledStartAt: inMinutes(30),
      scheduledEndAt: inMinutes(90),
    });
    const early = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'EXAM_NOT_STARTED_YET');

    await owner.agent.patch(`/api/exam/${examId}/settings`).send({
      scheduledStartAt: inMinutes(-120),
      scheduledEndAt: inMinutes(-60),
    });
    const late = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(late.status, 409);
    assert.equal(late.body.code, 'EXAM_WINDOW_CLOSED');
  });

  it('caps the session deadline at the scheduled end of the window', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const { examId } = liveExam(owner.user.id);
    await assign(student.user.id, examId, owner.user.id);

    // Duration is one hour, but the window closes in ten minutes.
    await owner.agent.patch(`/api/exam/${examId}/settings`).send({
      scheduledStartAt: inMinutes(-5),
      scheduledEndAt: inMinutes(10),
    });

    const started = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.ok(started.body.remainingSeconds <= 600, `expected <= 600, got ${started.body.remainingSeconds}`);
    assert.ok(started.body.remainingSeconds > 0);

    const deadline = Date.parse(started.body.deadlineAt);
    // Deadline is capped at the scheduled end (~10 min out when set above);
    // remaining must agree with deadline vs server clock, not a fixed window.
    const expectedRemaining = Math.round((deadline - Date.parse(started.body.serverTime)) / 1000);
    assert.ok(Math.abs(started.body.remainingSeconds - expectedRemaining) <= 2);
  });

  it('builds a cohort result summary and protects it from other teachers and students', async () => {
    const owner = await agentFor('teacher');
    const other = await agentFor('teacher');
    const studentA = await agentFor('student');
    const studentB = await agentFor('student');
    const { examId, questionId } = liveExam(owner.user.id);
    await assign(studentA.user.id, examId, owner.user.id);
    await assign(studentB.user.id, examId, owner.user.id);

    const sessionId = seedSession(studentA.user.id, examId, 'submitted');
    db.prepare('UPDATE exam_sessions SET score = ?, answeredQuestions = ?, violationCount = ?, endTime = ? WHERE id = ?').run(
      10,
      JSON.stringify([
        { questionId, selectedOption: 1, isCorrect: true, difficulty: 'easy', pointsEarned: 10 },
      ]),
      1,
      new Date().toISOString(),
      sessionId
    );

    const results = await owner.agent.get(`/api/exam/${examId}/results`);
    assert.equal(results.status, 200, JSON.stringify(results.body));

    assert.equal(results.body.summary.assigned, 2);
    assert.equal(results.body.summary.submitted, 1);
    assert.equal(results.body.summary.notStarted, 1);
    assert.equal(results.body.summary.averageScore, 10);
    assert.equal(results.body.summary.highestScore, 10);
    assert.equal(results.body.summary.withViolations, 1);
    assert.equal(results.body.exam.maxMarks, 10);
    assert.equal(results.body.results.length, 2);
    assert.equal(results.body.exam.resultsPublished, false);

    const submittedRow = results.body.results.find((row: any) => row.studentId === studentA.user.id);
    assert.equal(submittedRow.score, 10);
    assert.equal(submittedRow.correctCount, 1);
    assert.equal(submittedRow.accuracy, 100);
    assert.equal(submittedRow.violationCount, 1);

    assert.equal((await other.agent.get(`/api/exam/${examId}/results`)).status, 403);
    assert.equal((await studentA.agent.get(`/api/exam/${examId}/results`)).status, 403);
    assert.equal((await request(app).get(`/api/exam/${examId}/results`)).status, 401);
  });

  it('publishes results to students only when staff publish them', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const { examId } = liveExam(owner.user.id);
    await assign(student.user.id, examId, owner.user.id);
    seedSession(student.user.id, examId, 'submitted');

    const before = await student.agent.get('/api/exam/results/published');
    assert.equal(before.status, 200);
    assert.equal(before.body.results.length, 0);

    const publish = await owner.agent
      .patch(`/api/exam/${examId}/results/publish`)
      .send({ published: true });
    assert.equal(publish.status, 200);
    assert.equal(publish.body.resultsPublished, true);

    const after = await student.agent.get('/api/exam/results/published');
    assert.equal(after.body.results.length, 1);
    assert.equal(after.body.results[0].examId, examId);

    assert.equal(
      (await owner.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: 'yes' })).status,
      400
    );

    const audit = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'EXAM_RESULT_PUBLISHED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${examId}%`) as { metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(JSON.parse(audit!.metadata).published, true);
  });

  it('exports results as CSV', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const { examId } = liveExam(owner.user.id);
    await assign(student.user.id, examId, owner.user.id);
    seedSession(student.user.id, examId, 'submitted');

    const exported = await owner.agent.get(`/api/exam/${examId}/results/export`);
    assert.equal(exported.status, 200);
    assert.match(String(exported.headers['content-type']), /text\/csv/);
    assert.match(String(exported.headers['content-disposition']), /attachment/);
    assert.match(exported.text, /Roll No/);
    assert.match(exported.text, new RegExp(student.user.rollNo));
    assert.match(exported.text, /Max Marks/);

    const studentExport = await student.agent.get(`/api/exam/${examId}/results/export`);
    assert.equal(studentExport.status, 403);
  });

  it('records the examination lifecycle in the audit log', async () => {
    const owner = await agentFor('teacher');

    const created = await owner.agent.post('/api/exam').send({
      title: `Lifecycle Audit ${Date.now()}`,
      duration: 1800,
      instructions: 'Initial instructions',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const examId = created.body.id;

    await owner.agent.patch(`/api/exam/${examId}/settings`).send({ instructions: 'Updated instructions' });
    seedQuestion(examId, 'easy');
    seedQuestion(examId, 'medium');
    seedQuestion(examId, 'hard');
    await owner.agent.patch(`/api/exam/${examId}/status`).send({ status: 'active' });
    await owner.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });

    const trail = await owner.agent.get(`/api/exam/${examId}/audit`);
    assert.equal(trail.status, 200);
    const types = (trail.body.events as Array<{ eventType: string }>).map((event) => event.eventType);
    for (const expected of ['EXAM_CREATED', 'EXAM_UPDATED', 'EXAM_STATUS_CHANGED', 'EXAM_RESULT_PUBLISHED']) {
      assert.equal(types.includes(expected), true, `missing ${expected}`);
    }

    const serialized = JSON.stringify(trail.body);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('token'), false);
    assert.equal(serialized.includes('credential'), false);

    const other = await agentFor('teacher');
    assert.equal((await other.agent.get(`/api/exam/${examId}/audit`)).status, 403);
  });

  it('prevents a non-owning teacher from changing exam status', async () => {
    const owner = await agentFor('teacher');
    const other = await agentFor('teacher');
    const { examId } = liveExam(owner.user.id, 'draft');
    seedQuestion(examId, 'medium');
    seedQuestion(examId, 'hard');

    assert.equal((await other.agent.patch(`/api/exam/${examId}/status`).send({ status: 'active' })).status, 403);
    assert.equal((await owner.agent.patch(`/api/exam/${examId}/status`).send({ status: 'active' })).status, 200);
  });
});
