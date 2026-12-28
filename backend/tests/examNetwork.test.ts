import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app';
import { isExamNetworkAllowed } from '../src/middleware/examNetwork';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

const INSIDE = '10.20.5.7';
const OUTSIDE = '10.99.5.7';

/** Present a client IP through the trusted local proxy used by supertest. */
function via(req: any, ip: string) {
  return req.set('X-Forwarded-For', ip);
}

async function fixture(status: 'active' | 'draft' = 'active') {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, status);
  const questionId = seedQuestion(examId);
  const student = await seedUser();
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, student.id, teacher.id);
  const sessionId = seedSession(student.id, examId);
  const { agent } = await loginAgent(app, student.rollNo, student.password);
  return { teacher, examId, questionId, student, sessionId, agent };
}

describe('Student LAN enforcement (REST)', () => {
  it('matches IPv4, IPv4-mapped IPv6 and outside addresses consistently', () => {
    assert.equal(isExamNetworkAllowed('10.20.5.7'), true);
    assert.equal(isExamNetworkAllowed('::ffff:10.20.5.7'), true);
    assert.equal(isExamNetworkAllowed('10.99.5.7'), false);
    assert.equal(isExamNetworkAllowed('fd00::1'), false);
  });

  it('denies exam details and question delivery from outside the laboratory network', async () => {
    const { examId, agent } = await fixture();

    const denied = await via(agent.get(`/api/exam/${examId}`), OUTSIDE);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_UNAUTHORIZED_NETWORK');
    const serialized = JSON.stringify(denied.body);
    assert.equal(serialized.includes('10.20'), false, 'error body must not expose policy CIDRs');
    assert.equal(serialized.includes('LAB_SUBNET_CIDRS'), false);

    const allowed = await via(agent.get(`/api/exam/${examId}`), INSIDE);
    assert.equal(allowed.status, 200);
    assert.deepEqual(allowed.body.questions, [], 'students never receive the question bank');
  });

  it('denies active-exam lookup from outside the laboratory network', async () => {
    const { agent } = await fixture();

    assert.equal((await via(agent.get('/api/exam/active/current'), OUTSIDE)).status, 403);

    const allowed = await via(agent.get('/api/exam/active/current'), INSIDE);
    assert.equal(allowed.status, 200);
    assert.ok(allowed.body && allowed.body.id);
  });

  it('denies session resume and status from outside the laboratory network', async () => {
    const { sessionId, agent } = await fixture();

    const denied = await via(agent.get(`/api/exam/session/${sessionId}`), OUTSIDE);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_UNAUTHORIZED_NETWORK');

    const allowed = await via(agent.get(`/api/exam/session/${sessionId}`), INSIDE);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.id, sessionId);
  });

  it('denies answer saving from outside the laboratory network', async () => {
    const { sessionId, questionId, agent } = await fixture();

    const denied = await via(
      agent.post(`/api/exam/session/${sessionId}/answer`).send({ questionId, selectedOption: 1 }),
      OUTSIDE
    );
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_UNAUTHORIZED_NETWORK');

    const row = db.prepare('SELECT answeredQuestions FROM exam_sessions WHERE id = ?').get(sessionId) as {
      answeredQuestions: string;
    };
    assert.deepEqual(JSON.parse(row.answeredQuestions), []);

    const allowed = await via(
      agent.post(`/api/exam/session/${sessionId}/answer`).send({ questionId, selectedOption: 1 }),
      INSIDE
    );
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.isCorrect, true);
  });

  it('denies question navigation from outside the laboratory network', async () => {
    const { sessionId, agent } = await fixture();

    assert.equal((await via(agent.get(`/api/questions/next/${sessionId}`), OUTSIDE)).status, 403);

    const allowed = await via(agent.get(`/api/questions/next/${sessionId}`), INSIDE);
    assert.equal(allowed.status, 200);
    assert.ok(allowed.body.question);
    assert.equal(allowed.body.question.correctOption, undefined);
  });

  it('denies own session history from outside the laboratory network', async () => {
    const { student, agent } = await fixture();

    assert.equal((await via(agent.get(`/api/students/${student.id}/sessions`), OUTSIDE)).status, 403);

    const allowed = await via(agent.get(`/api/students/${student.id}/sessions`), INSIDE);
    assert.equal(allowed.status, 200);
    assert.ok(Array.isArray(allowed.body));
    assert.equal(allowed.body[0].studentId, student.id);
  });

  it('denies session start from outside the network and allows it inside', async () => {
    const { teacher, examId, student, agent } = await fixture();

    // LAN denial happens before eligibility checks.
    const denied = await via(agent.post(`/api/exam/${examId}/session/start`), OUTSIDE);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_UNAUTHORIZED_NETWORK');

    // Explicit assignment is still required for a permitted network.
    // Fixture already assigned this student to the examination.

    const allowed = await via(agent.post(`/api/exam/${examId}/session/start`), INSIDE);
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.studentId, student.id);
  });

  it('confines teacher supervision to the laboratory network', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const examId = seedExam(teacher.id, 'active');
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);

    const outside = await via(teacherLogin.agent.get(`/api/exam/${examId}`), OUTSIDE);
    assert.equal(outside.status, 403);
    assert.equal(outside.body.code, 'EXAM_UNAUTHORIZED_NETWORK');

    assert.equal((await via(teacherLogin.agent.get(`/api/exam/${examId}`), INSIDE)).status, 200);
    assert.equal((await via(teacherLogin.agent.get(`/api/exam/${examId}/sessions`), INSIDE)).status, 200);
    assert.equal((await via(teacherLogin.agent.get('/api/students'), INSIDE)).status, 200);
  });

  it('does not restrict administrator operations by network', async () => {
    const admin = await seedUser({ role: 'admin' });
    const adminLogin = await loginAgent(app, admin.rollNo, admin.password);
    assert.equal((await via(adminLogin.agent.get('/api/admin/candidates'), OUTSIDE)).status, 200);
    assert.equal((await via(adminLogin.agent.get('/api/exam'), OUTSIDE)).status, 200);
  });

  it('rejects unauthenticated access before any network decision', async () => {
    const { examId } = await fixture();
    const res = await request(app).get(`/api/exam/${examId}`).set('X-Forwarded-For', OUTSIDE);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'AUTH_REQUIRED');
  });

  it('records a security audit event without leaking network details', async () => {
    const { examId, student, agent } = await fixture();
    await via(agent.get(`/api/exam/${examId}`), OUTSIDE);

    const row = db
      .prepare("SELECT actorId, actorRole, metadata FROM audit_logs WHERE eventType = 'EXAM_NETWORK_DENIED' AND actorId = ?")
      .get(student.id) as { actorId: string; actorRole: string; metadata: string } | undefined;

    assert.ok(row);
    assert.equal(row!.actorRole, 'student');
    const metadata = JSON.parse(row!.metadata);
    assert.equal(metadata.channel, 'rest');
    assert.equal(JSON.stringify(metadata).includes('10.20'), false);
    assert.equal(JSON.stringify(metadata).includes('10.99'), false);
  });

  it('applies an active administrator network profile to student access', async () => {
    const admin = await seedUser({ role: 'admin' });
    const adminLogin = await loginAgent(app, admin.rollNo, admin.password);

    const created = await adminLogin.agent
      .post('/api/infrastructure/network/profiles')
      .send({ name: 'Phase 2C Narrow Lab', cidrs: '10.20.5.0/24' });
    assert.equal(created.status, 201);
    const profileId = created.body.profile.id;

    const activated = await adminLogin.agent.post(`/api/infrastructure/network/profiles/${profileId}/activate`);
    assert.equal(activated.status, 200);

    try {
      const { examId, agent } = await fixture();

      // Inside the environment boundary but outside the active profile.
      const narrowed = await via(agent.get(`/api/exam/${examId}`), '10.20.9.9');
      assert.equal(narrowed.status, 403);
      assert.equal(narrowed.body.code, 'EXAM_UNAUTHORIZED_NETWORK');

      // Inside the active profile.
      assert.equal((await via(agent.get(`/api/exam/${examId}`), INSIDE)).status, 200);
    } finally {
      // Restore the environment policy for any later test in this file.
      db.prepare('UPDATE network_profiles SET isActive = 0').run();
    }
  });
});
