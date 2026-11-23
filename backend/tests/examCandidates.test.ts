import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

async function agentFor(role: 'admin' | 'teacher' | 'student') {
  const user = await seedUser({ role });
  const { agent } = await loginAgent(app, user.rollNo, user.password);
  return { user, agent };
}

/** Create an exam owned by `teacherId` with the teacher assigned. */
function ownedExam(teacherId: string): string {
  const examId = seedExam(teacherId, 'active');
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacherId, examId);
  seedQuestion(examId);
  return examId;
}

describe('Exam candidate assignment', () => {
  it('is staff-only and restricted to the owning teacher', async () => {
    const owner = await agentFor('teacher');
    const other = await agentFor('teacher');
    const student = await agentFor('student');
    const examId = ownedExam(owner.user.id);

    assert.equal((await request(app).get(`/api/exam/${examId}/candidates`)).status, 401);
    assert.equal((await student.agent.get(`/api/exam/${examId}/candidates`)).status, 403);

    assert.equal((await owner.agent.get(`/api/exam/${examId}/candidates`)).status, 200);
    assert.equal((await other.agent.get(`/api/exam/${examId}/candidates`)).status, 403);

    const otherAssign = await other.agent
      .post(`/api/exam/${examId}/candidates`)
      .send({ studentIds: [student.user.id] });
    assert.equal(otherAssign.status, 403);

    const otherRemove = await other.agent.delete(`/api/exam/${examId}/candidates/${student.user.id}`);
    assert.equal(otherRemove.status, 403);
  });

  it('lets an administrator assign candidates to any examination', async () => {
    const admin = await agentFor('admin');
    const teacher = await agentFor('teacher');
    const student = await agentFor('student');
    const examId = ownedExam(teacher.user.id);

    const listed = await admin.agent.get(`/api/exam/${examId}/candidates`);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.assigned.length, 0);
    assert.equal(listed.body.available.some((row: any) => row.id === student.user.id), true);

    const assigned = await admin.agent
      .post(`/api/exam/${examId}/candidates`)
      .send({ studentIds: [student.user.id] });
    assert.equal(assigned.status, 201);
    assert.equal(assigned.body.added, 1);
    assert.equal(assigned.body.summary.assigned, 1);
  });

  it('validates students and never lists private account fields', async () => {
    const owner = await agentFor('teacher');
    const active = await agentFor('student');
    const pending = await seedUser({ status: 'pending' });
    const examId = ownedExam(owner.user.id);

    assert.equal(
      (await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [] })).status,
      400
    );
    assert.equal(
      (await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: ['missing-id'] })).status,
      400
    );
    assert.equal(
      (await owner.agent
        .post(`/api/exam/${examId}/candidates`)
        .send({ studentIds: [pending.id] })).status,
      400
    );
    assert.equal(
      (await owner.agent
        .post(`/api/exam/${examId}/candidates`)
        .send({ studentIds: [owner.user.id] })).status,
      400
    );

    await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [active.user.id] });
    const listed = await owner.agent.get(`/api/exam/${examId}/candidates`);
    const serialized = JSON.stringify(listed.body);

    assert.equal(serialized.includes('passwordHash'), false);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('tokenVersion'), false);
    assert.equal(serialized.includes('credential'), false);
  });

  it('is idempotent and can remove an assignment', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const examId = ownedExam(owner.user.id);

    const first = await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [student.user.id] });
    assert.equal(first.status, 201);

    const second = await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [student.user.id] });
    assert.equal(second.status, 200);
    assert.equal(second.body.added, 0);
    assert.equal(second.body.alreadyAssigned, 1);

    const removed = await owner.agent.delete(`/api/exam/${examId}/candidates/${student.user.id}`);
    assert.equal(removed.status, 200);
    assert.equal(removed.body.removed, true);

    const again = await owner.agent.delete(`/api/exam/${examId}/candidates/${student.user.id}`);
    assert.equal(again.status, 404);
  });

  it('gates examination start on assignment', async () => {
    const owner = await agentFor('teacher');
    const assigned = await agentFor('student');
    const unassigned = await agentFor('student');
    const examId = ownedExam(owner.user.id);

    await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [assigned.user.id] });

    const allowed = await assigned.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));

    const denied = await unassigned.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_UNASSIGNED');

    // Removing the assignment keeps the session row but blocks re-entry: the
    // start gate re-checks eligibility on every call.
    const removed = await owner.agent.delete(`/api/exam/${examId}/candidates/${assigned.user.id}`);
    assert.equal(removed.body.activeSessionContinues, true);
    assert.equal(removed.body.reentryRequiresAssignment, true);

    const resume = await assigned.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(resume.status, 403);
    assert.equal(resume.body.code, 'EXAM_UNASSIGNED');

    const sessionRow = db
      .prepare('SELECT status FROM exam_sessions WHERE examId = ? AND studentId = ?')
      .get(examId, assigned.user.id) as { status: string } | undefined;
    assert.equal(sessionRow?.status, 'active');
  });

  it('requires an assigned teacher before any candidate can start', async () => {
    const admin = await agentFor('admin');
    const teacher = await agentFor('teacher');
    const student = await agentFor('student');

    const examId = seedExam(admin.user.id, 'active');
    seedQuestion(examId);
    db.prepare('UPDATE exams SET assignedTeacherId = NULL WHERE id = ?').run(examId);

    const assigned = await admin.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [student.user.id] });
    assert.equal(assigned.status, 201);
    assert.equal(assigned.body.canStart, false);
    assert.equal(assigned.body.assignedTeacher, null);

    const blocked = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(blocked.status, 403);

    const withTeacher = await admin.agent
      .post(`/api/exam/${examId}/candidates`)
      .send({ studentIds: [student.user.id], teacherId: teacher.user.id });
    assert.equal(withTeacher.status, 200);
    assert.equal(withTeacher.body.canStart, true);
    assert.equal(withTeacher.body.assignedTeacher.id, teacher.user.id);

    const allowed = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  });

  it('records assignment and removal in the audit log', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const examId = ownedExam(owner.user.id);

    await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [student.user.id] });
    await owner.agent.delete(`/api/exam/${examId}/candidates/${student.user.id}`);

    const assigned = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'EXAM_CANDIDATES_ASSIGNED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${examId}%`) as { metadata: string } | undefined;
    assert.ok(assigned);
    const assignedMeta = JSON.parse(assigned!.metadata);
    assert.equal(assignedMeta.examId, examId);
    assert.equal(assignedMeta.added, 1);

    const removed = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'EXAM_CANDIDATE_UNASSIGNED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${examId}%`) as { metadata: string } | undefined;
    assert.ok(removed);
    assert.equal(JSON.parse(removed!.metadata).studentId, student.user.id);

    const serialized = JSON.stringify([assigned, removed]);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('credential'), false);
  });

  it('keeps session ownership independent of the roster', async () => {
    const owner = await agentFor('teacher');
    const student = await agentFor('student');
    const intruder = await agentFor('student');
    const examId = ownedExam(owner.user.id);
    await owner.agent.post(`/api/exam/${examId}/candidates`).send({ studentIds: [student.user.id] });

    const sessionId = seedSession(student.user.id, examId, 'active');

    const own = await student.agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(own.status, 200);

    const cross = await intruder.agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(cross.status, 403);
  });
});
