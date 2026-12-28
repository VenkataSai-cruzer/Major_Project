import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

async function agentFor(role: 'admin' | 'teacher' | 'student', department?: string) {
  const user = await seedUser({ role, department });
  const { agent } = await loginAgent(app, user.rollNo, user.password);
  return { user, agent };
}

function assignByDb(studentId: string, examId: string, by: string) {
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, studentId, by);
}

function readyExam(teacherId: string, status: 'draft' | 'active' = 'active') {
  const examId = seedExam(teacherId, status);
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacherId, examId);
  return examId;
}

describe('Negative marking', () => {
  it('validates the factor when creating and updating an examination', async () => {
    const teacher = await agentFor('teacher');

    const created = await teacher.agent.post('/api/exam').send({
      title: `Negative marking ${Date.now()}`,
      duration: 1800,
      negativeMarking: 0.5,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.negativeMarking, 0.5);

    const invalidCreate = await teacher.agent.post('/api/exam').send({
      title: `Bad negative marking ${Date.now()}`,
      negativeMarking: 2,
    });
    assert.equal(invalidCreate.status, 400);
    assert.equal(invalidCreate.body.code, 'VALIDATION_ERROR');

    const examId = created.body.id;
    const updated = await teacher.agent.patch(`/api/exam/${examId}/settings`).send({ negativeMarking: 0.33 });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.exam.negativeMarking, 0.33);

    assert.equal(
      (await teacher.agent.patch(`/api/exam/${examId}/settings`).send({ negativeMarking: -1 })).status,
      400
    );
    assert.equal(
      (await teacher.agent.patch(`/api/exam/${examId}/settings`).send({ negativeMarking: 'abc' })).status,
      400
    );
  });

  it('deducts the configured fraction for a wrong answer and clamps the score at zero', async () => {
    const teacher = await agentFor('teacher');
    const created = await teacher.agent.post('/api/exam').send({
      title: `Negative marking run ${Date.now()}`,
      duration: 1800,
      negativeMarking: 0.5,
    });
    const examId = created.body.id;
    const questionId = seedQuestion(examId, 'easy'); // 10 points
    seedQuestion(examId, 'medium');
    seedQuestion(examId, 'hard');
    await teacher.agent.patch(`/api/exam/${examId}/status`).send({ status: 'active' });
    // Teacher pressed Start (socket control persists startedAt in production).
    db.prepare('UPDATE exams SET startedAt = ? WHERE id = ?').run(new Date().toISOString(), examId);

    const student = await agentFor('student');
    assignByDb(student.user.id, examId, teacher.user.id);

    const start = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(start.status, 200, JSON.stringify(start.body));

    const answer = await student.agent
      .post(`/api/exam/session/${start.body.id}/answer`)
      .send({ questionId, selectedOption: 0 });

    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.isCorrect, false);
    assert.equal(answer.body.pointsEarned, -5);
    assert.equal(answer.body.newScore, 0);
    assert.equal(answer.body.examComplete, false); // medium/hard questions remain

    const stored = db
      .prepare('SELECT score, status, answeredQuestions FROM exam_sessions WHERE id = ?')
      .get(start.body.id) as { score: number; status: string; answeredQuestions: string };
    assert.equal(stored.score, 0);
    assert.equal(stored.status, 'active');
    assert.equal(JSON.parse(stored.answeredQuestions)[0].pointsEarned, -5);
  });

  it('keeps negative marking off by default', async () => {
    const teacher = await agentFor('teacher');
    const examId = readyExam(teacher.user.id);
    const questionId = seedQuestion(examId, 'easy');
    const student = await agentFor('student');
    assignByDb(student.user.id, examId, teacher.user.id);

    const start = await student.agent.post(`/api/exam/${examId}/session/start`);
    const answer = await student.agent
      .post(`/api/exam/session/${start.body.id}/answer`)
      .send({ questionId, selectedOption: 0 });

    assert.equal(answer.body.pointsEarned, 0);
    assert.equal(answer.body.newScore, 0);
  });
});

describe('Department batch assignment', () => {
  it('assigns every active unassigned student in a department, once', async () => {
    const teacher = await agentFor('teacher');
    const examId = readyExam(teacher.user.id);

    await agentFor('student', 'ECE');
    await agentFor('student', 'ECE');
    const cse = await agentFor('student', 'CSE');

    const first = await teacher.agent.post(`/api/exam/${examId}/candidates/batch`).send({ department: 'ECE' });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.added, 2);
    assert.equal(first.body.summary.assigned, 2);
    assert.equal(first.body.scope, 'department');

    const second = await teacher.agent.post(`/api/exam/${examId}/candidates/batch`).send({ department: 'ECE' });
    assert.equal(second.status, 200);
    assert.equal(second.body.added, 0);

    // CSE was never touched and is still offered as a department group.
    const payload = await teacher.agent.get(`/api/exam/${examId}/candidates`);
    assert.equal(payload.body.assigned.length, 2);
    const cseGroup = payload.body.departments.find((entry: any) => entry.department === 'CSE');
    assert.ok(cseGroup);
    assert.equal(cseGroup.count >= 1, true);
    assert.equal(payload.body.available.some((row: any) => row.id === cse.user.id), true);

    const audit = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'EXAM_CANDIDATES_ASSIGNED' AND metadata LIKE ? LIMIT 1"
      )
      .get('%"scope":"department"%') as { metadata: string } | undefined;
    assert.ok(audit);
    const metadata = JSON.parse(audit!.metadata);
    assert.equal(metadata.department, 'ECE');
    assert.equal(metadata.added, 2);
  });

  it('rejects an empty or reversed batch request', async () => {
    const teacher = await agentFor('teacher');
    const examId = readyExam(teacher.user.id);

    assert.equal(
      (await teacher.agent.post(`/api/exam/${examId}/candidates/batch`).send({ department: '' })).status,
      400
    );
    assert.equal(
      (await teacher.agent
        .post(`/api/exam/${examId}/candidates/batch`)
        .send({ department: 'ECE', systemFrom: 20, systemTo: 10 })).status,
      400
    );

    const other = await agentFor('teacher');
    assert.equal(
      (await other.agent.post(`/api/exam/${examId}/candidates/batch`).send({ department: 'ECE' })).status,
      403
    );
  });
});

describe('Attendance and violation reports', () => {
  async function reportFixture() {
    const teacher = await agentFor('teacher');
    const examId = readyExam(teacher.user.id);

    const present = await agentFor('student');
    const running = await agentFor('student');
    const absent = await agentFor('student');
    for (const student of [present, running, absent]) {
      assignByDb(student.user.id, examId, teacher.user.id);
    }

    const submittedSession = seedSession(present.user.id, examId, 'submitted');
    db.prepare(
      'UPDATE exam_sessions SET score=?, endTime=?, violations=?, violationCount=? WHERE id=?'
    ).run(
      10,
      new Date().toISOString(),
      JSON.stringify([
        { violationType: 'tab_switch', timestamp: '2026-01-01T10:00:00.000Z' },
        { violationType: 'tab_switch', timestamp: '2026-01-01T10:05:00.000Z' },
        { violationType: 'fullscreen_exit', timestamp: '2026-01-01T10:06:00.000Z' },
      ]),
      3,
      submittedSession
    );

    seedSession(running.user.id, examId, 'active');

    return { teacher, examId, present, running, absent };
  }

  it('exports an attendance register with present, in-progress and absent candidates', async () => {
    const { teacher, examId, present, absent } = await reportFixture();

    const exported = await teacher.agent.get(`/api/exam/${examId}/reports/attendance`);
    assert.equal(exported.status, 200);
    assert.match(String(exported.headers['content-type']), /text\/csv/);
    assert.match(String(exported.headers['content-disposition']), /attendance/);
    assert.match(exported.text, /Attendance/);
    assert.match(exported.text, /Present/);
    assert.match(exported.text, /In progress/);
    assert.match(exported.text, /Absent/);
    assert.match(exported.text, new RegExp(present.user.rollNo));
    assert.match(exported.text, new RegExp(absent.user.rollNo));
  });

  it('exports violations with type counts and first/last timestamps', async () => {
    const { teacher, examId, present } = await reportFixture();

    const exported = await teacher.agent.get(`/api/exam/${examId}/reports/violations`);
    assert.equal(exported.status, 200);
    assert.match(String(exported.headers['content-type']), /text\/csv/);
    assert.match(exported.text, /Violation Types/);
    assert.match(exported.text, /tab_switch x2/);
    assert.match(exported.text, /fullscreen_exit x1/);
    assert.match(exported.text, /2026-01-01T10:00:00.000Z/);
    assert.match(exported.text, /2026-01-01T10:06:00.000Z/);
    assert.match(exported.text, new RegExp(present.user.rollNo));

    const other = await agentFor('teacher');
    assert.equal((await other.agent.get(`/api/exam/${examId}/reports/violations`)).status, 403);
  });
});

describe('Result publication gate on the completion payload', () => {
  it('exposes resultsPublished so the client can withhold the score', async () => {
    const teacher = await agentFor('teacher');
    const examId = readyExam(teacher.user.id);
    const student = await agentFor('student');
    assignByDb(student.user.id, examId, teacher.user.id);
    seedQuestion(examId, 'easy');

    const start = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(start.status, 200, JSON.stringify(start.body));

    const before = await student.agent.get(`/api/exam/session/${start.body.id}`);
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal(Number(before.body.examId.resultsPublished), 0);

    await teacher.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });

    const after = await student.agent.get(`/api/exam/session/${start.body.id}`);
    assert.equal(Number(after.body.examId.resultsPublished), 1);
  });
});
