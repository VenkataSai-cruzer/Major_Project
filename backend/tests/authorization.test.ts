import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { randomUUID as uuid } from 'node:crypto';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

describe('Role-based authorization', () => {
  it('blocks students from administrator and teacher endpoints', async () => {
    const student = await seedUser({ role: 'student' });
    const { agent } = await loginAgent(app, student.rollNo);

    assert.equal((await agent.get('/api/admin/candidates')).status, 403);
    assert.equal((await agent.get('/api/admin/audit-logs')).status, 403);
    assert.equal((await agent.post('/api/admin/candidates').send({ role: 'student' })).status, 403);
    assert.equal((await agent.get('/api/exam')).status, 403);
    assert.equal((await agent.get('/api/students')).status, 403);
    assert.equal((await agent.get(`/api/questions/${seedExam(student.id)}`)).status, 403);
  });

  it('blocks teachers from administrator-only operations', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const { agent } = await loginAgent(app, teacher.rollNo);

    assert.equal((await agent.get('/api/admin/candidates')).status, 403);
    assert.equal((await agent.post('/api/admin/candidates').send({ role: 'student' })).status, 403);
    assert.equal((await agent.post('/api/students').send({ name: 'Blocked Student' })).status, 403);

    // Teachers keep their legitimate read access.
    assert.equal((await agent.get('/api/exam')).status, 200);
    assert.equal((await agent.get('/api/students')).status, 200);
  });

  it("blocks a student from another student's profile and sessions", async () => {
    const student = await seedUser();
    const other = await seedUser();
    const { agent } = await loginAgent(app, student.rollNo);

    assert.equal((await agent.get(`/api/students/${other.id}`)).status, 403);
    assert.equal((await agent.get(`/api/students/${other.id}/sessions`)).status, 403);
    assert.equal((await agent.get(`/api/students/${student.id}`)).status, 200);

    const examId = seedExam(other.id);
    const otherSession = seedSession(other.id, examId);
    assert.equal((await agent.get(`/api/exam/session/${otherSession}`)).status, 403);
    assert.equal((await agent.post(`/api/exam/session/${otherSession}/answer`).send({ questionId: 'x' })).status, 403);

    const completed = seedSession(other.id, examId, 'submitted');
    assert.equal((await agent.get(`/api/certificate/${completed}`)).status, 403);
  });

  it('ignores client-supplied roles and identity fields', async () => {
    const student = await seedUser();
    const { agent, res } = await loginAgent(app, student.rollNo);
    assert.equal(res.body.user.role, 'student');

    const injected = await agent
      .post('/api/exam')
      .send({ title: 'Injected Exam', role: 'admin', userId: 'someone-else' });
    assert.equal(injected.status, 403);

    // Sending a role at login does not change the server-side role.
    const relogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password, role: 'admin' });
    assert.equal(relogin.status, 200);
    assert.equal(relogin.body.user.role, 'student');
  });

  it('rejects unauthenticated requests to protected APIs', async () => {
    assert.equal((await request(app).get('/api/admin/candidates')).status, 401);
    assert.equal((await request(app).get('/api/students')).status, 401);
    assert.equal((await request(app).get('/api/exam')).status, 401);
    assert.equal((await request(app).post('/api/exam').send({ title: 'No auth' })).status, 401);
  });

  it('never exposes the answer key to students', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);

    const teacherLogin = await loginAgent(app, teacher.rollNo);
    const teacherView = await teacherLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(teacherView.status, 200);
    assert.equal(typeof teacherView.body.questions[0].correctOption, 'number');

    const studentLogin = await loginAgent(app, student.rollNo);
    // Not assigned: no exam metadata and no question bank at all.
    const unassignedView = await studentLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(unassignedView.status, 403);
    assert.equal(unassignedView.body.code, 'EXAM_UNASSIGNED');

    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(uuid(), examId, student.id, teacher.id);
    const studentView = await studentLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(studentView.status, 200);
    // Assigned students get metadata only — never the bank or the answer key.
    assert.deepEqual(studentView.body.questions, []);
    assert.equal(JSON.stringify(studentView.body).includes('correctOption'), false);
  });

  it('blocks student from starting exam without explicit assignment', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const other = await seedUser();
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);
    const otherSession = seedSession(other.id, examId);

    // Student has no explicit eligibility record.
    const { agent } = await loginAgent(app, student.rollNo);
    const start = await agent.post(`/api/exam/${examId}/session/start`);
    // Phase 1.2: students may not start without explicit assignment.
    assert.equal(start.status, 403);
    assert.equal(start.body.code, 'EXAM_UNASSIGNED');

    // Answering own session still works when a session exists.
    // (A session would normally be created after approval/assignment,
    //  but we test the authorization gate here.)
    const attempt = await agent
      .post(`/api/exam/session/${otherSession}/answer`)
      .send({ questionId: 'whatever', selectedOption: 1 });
    // Session not owned by student.
    assert.equal(attempt.status, 403);
  });
});
