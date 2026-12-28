import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';

const app = createApp();

async function fixture() {
  const admin = await seedUser({ role: 'admin' });
  const { agent: adminAgent } = await loginAgent(app, admin.rollNo, admin.password);
  const bulk = await adminAgent
    .post('/api/infrastructure/devices/bulk')
    .send({ labRoom: 'Lab 1', prefix: `LOB${Math.floor(Math.random() * 900 + 100)}`, count: 2 });
  assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
  const [pc1, pc2] = bulk.body.devices;
  const enroll = async (code: string) => {
    const res = await request(app).post('/api/device-enroll').send({ code });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body as { deviceId: string; credential: string };
  };
  const dev1 = await enroll(pc1.enrollmentCode);
  const dev2 = await enroll(pc2.enrollmentCode);
  const deviceRow = db.prepare('SELECT id FROM lab_devices WHERE deviceId = ?').get(dev1.deviceId) as { id: string };

  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  seedQuestion(examId, 'easy'); seedQuestion(examId, 'medium'); seedQuestion(examId, 'hard');
  db.prepare('UPDATE exams SET assignedTeacherId = ?, launchedAt = ?, startedAt = NULL WHERE id = ?')
    .run(teacher.id, new Date().toISOString(), examId);
  const student = await seedUser({ name: 'Lobby Student' });
  // Registry students carry a temp password flag; lobby must ignore it.
  db.prepare('UPDATE users SET mustChangePassword = 1 WHERE id = ?').run(student.id);
  db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId) VALUES (?,?,?)')
    .run(uuid(), examId, student.id);
  db.prepare(
    "INSERT INTO exam_seat_assignments (id, examId, studentId, deviceDbId, seatNo, mode) VALUES (?,?,?,?,1,'roll')"
  ).run(uuid(), examId, student.id, deviceRow.id);
  return { examId, student, teacher, dev1, dev2 };
}

const asDevice = (req: any, d: { deviceId: string; credential: string }) =>
  req.set('x-device-id', d.deviceId).set('x-device-credential', d.credential);

describe('passwordless student lobby', () => {
  it('no device credential = no identity, no exam', async () => {
    await fixture();
    const res = await request(app).get('/api/lobby');
    assert.equal(res.status, 403);
    assert.equal(res.body.student, undefined);
    const start = await request(app).post('/api/lobby/start');
    assert.equal(start.status, 403);
  });

  it('assigned PC lobby shows student + exam, Start OFF until teacher Start + identity approval', async () => {
    const { examId, student, teacher, dev1, dev2 } = await fixture();

    const lobby = await asDevice(request(app).get('/api/lobby'), dev1);
    assert.equal(lobby.status, 200, JSON.stringify(lobby.body));
    assert.equal(lobby.body.state, 'waiting');
    assert.equal(lobby.body.student.name, 'Lobby Student');
    assert.equal(lobby.body.student.rollNo, student.rollNo);
    assert.equal(lobby.body.student.seatNo, 1);
    assert.equal(lobby.body.exam.title, 'Test Examination');
    assert.equal(lobby.body.canStart, false);
    assert.match(lobby.body.message, /Waiting for teacher to start/);

    // Start refused before teacher Start.
    const early = await asDevice(request(app).post('/api/lobby/start'), dev1);
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'EXAM_NOT_STARTED');

    // Other enrolled PC has no seat: unassigned lobby, start refused.
    const other = await asDevice(request(app).get('/api/lobby'), dev2);
    assert.equal(other.body.state, 'unassigned');
    assert.match(other.body.message, /Waiting for seat assignment/);
    const otherStart = await asDevice(request(app).post('/api/lobby/start'), dev2);
    assert.equal(otherStart.status, 409);
    assert.equal(otherStart.body.code, 'SEAT_NOT_ASSIGNED');

    // Teacher Start alone is not enough: identity approval still required.
    db.prepare('UPDATE exams SET startedAt = ? WHERE id = ?').run(new Date().toISOString(), examId);
    const noApproval = await asDevice(request(app).post('/api/lobby/start'), dev1);
    assert.equal(noApproval.status, 409);
    assert.equal(noApproval.body.code, 'IDENTITY_NOT_APPROVED');

    db.prepare('UPDATE exam_seat_assignments SET identityApprovedAt = ?, identityApprovedBy = ? WHERE examId = ?')
      .run(new Date().toISOString(), teacher.id, examId);
    const ready = await asDevice(request(app).get('/api/lobby'), dev1);
    assert.equal(ready.body.state, 'ready');
    assert.equal(ready.body.canStart, true);

    // Start issues a session without any password; exam session then opens.
    const agent = request.agent(app);
    const started = await asDevice(agent.post('/api/lobby/start'), dev1);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.user.rollNo, student.rollNo);
    const session = await asDevice(agent.post(`/api/exam/${examId}/session/start`), dev1);
    assert.equal(session.status, 200, JSON.stringify(session.body));
  });
});
