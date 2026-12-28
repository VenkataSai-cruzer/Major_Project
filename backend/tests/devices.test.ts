import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

const INSIDE = '10.20.5.7';
const OUTSIDE = '10.99.5.7';
let deviceCounter = 0;

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

/** Register a computer through the admin API with a generated test credential. */
async function newDevice(admin: any, overrides: Record<string, unknown> = {}) {
  deviceCounter += 1;
  const deviceId = typeof overrides.deviceId === 'string' ? overrides.deviceId : `LAB-PC-${deviceCounter}`;
  const credential = `device-credential-${deviceId}-0123456789abcdef`;
  const res = await admin.post('/api/infrastructure/devices').send({
    deviceId,
    name: `Laboratory PC ${deviceCounter}`,
    labRoom: 'Lab A',
    assignedIp: '10.20.5.21',
    credential,
    ...overrides,
  });
  return { res, deviceId, credential, device: res.body.device };
}

async function approvedDevice(admin: any, overrides: Record<string, unknown> = {}) {
  const created = await newDevice(admin, overrides);
  const approved = await admin.post(`/api/infrastructure/devices/${created.device.id}/approve`);
  assert.equal(approved.status, 200);
  return { ...created, device: approved.body.device };
}

async function examFixture() {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  const questionId = seedQuestion(examId);
  const student = await seedUser();
  const sessionId = seedSession(student.id, examId);
  const { agent } = await loginAgent(app, student.rollNo, student.password);
  return { teacher, examId, questionId, student, sessionId, agent };
}

function assign(studentId: string, teacherId: string, examId: string) {
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacherId, examId);
  db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId) VALUES (?,?,?)').run(
    uuid(),
    examId,
    studentId
  );
}

function via(req: any, ip = INSIDE) {
  return req.set('X-Forwarded-For', ip);
}

function withDevice(req: any, deviceId: string, credential: string, ip = INSIDE) {
  return req.set('X-Forwarded-For', ip).set('x-device-id', deviceId).set('x-device-credential', credential);
}

function heartbeat(deviceId: string, credential: string) {
  return request(app)
    .post('/api/infrastructure/devices/heartbeat')
    .set('x-device-id', deviceId)
    .set('x-device-credential', credential);
}

describe('Laboratory computer inventory', () => {
  it('restricts inventory management to administrators', async () => {
    assert.equal((await request(app).get('/api/infrastructure/devices')).status, 401);
    assert.equal((await heartbeat('unknown', 'unknown')).status, 401);

    const student = await seedUser();
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentLogin.agent.get('/api/infrastructure/devices')).status, 403);
    assert.equal(
      (await studentLogin.agent.post('/api/infrastructure/devices').send({ deviceId: 'STUDENT-PC' })).status,
      403
    );
    assert.equal(
      (await studentLogin.agent.post('/api/infrastructure/devices/anything/approve')).status,
      403
    );
    assert.equal(
      (await studentLogin.agent.post('/api/infrastructure/devices/anything/revoke')).status,
      403
    );

    const teacher = await seedUser({ role: 'teacher' });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    assert.equal((await teacherLogin.agent.get('/api/infrastructure/devices')).status, 403);
    assert.equal(
      (await teacherLogin.agent.post('/api/infrastructure/devices').send({ deviceId: 'TEACHER-PC' })).status,
      403
    );
  });

  it('registers a pending computer and never returns credential material', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { deviceId: 'LAB-REGISTER-01' });

    assert.equal(created.res.status, 201);
    assert.equal(created.device.status, 'pending');
    assert.equal(created.device.lastSeenAt, null);
    assert.equal(created.device.credentialVersion, 1);
    assert.equal(created.device.credential, undefined);
    assert.equal(created.device.credentialHash, undefined);

    const serialized = JSON.stringify(created.res.body);
    assert.equal(serialized.includes(created.credential), false);
    assert.equal(serialized.includes('credentialHash'), false);

    const row = db
      .prepare('SELECT credentialHash FROM lab_devices WHERE deviceId = ?')
      .get(created.deviceId) as { credentialHash: string };
    assert.notEqual(row.credentialHash, created.credential);
    assert.match(row.credentialHash, /^sha256:[a-f0-9]{64}$/, 'high-entropy device token stored as SHA-256, not bcrypt (load)');
  });

  it('rejects duplicate device IDs and invalid enrollment fields', async () => {
    const admin = await adminAgent();
    await newDevice(admin, { deviceId: 'LAB-DUPLICATE-01' });

    const duplicate = await newDevice(admin, { deviceId: 'lab-duplicate-01' });
    assert.equal(duplicate.res.status, 409);
    assert.equal(duplicate.res.body.code, 'DUPLICATE_DEVICE_ID');

    const badIp = await newDevice(admin, { deviceId: 'LAB-BAD-IP', assignedIp: '10.20.5.999' });
    assert.equal(badIp.res.status, 400);
    assert.equal(badIp.res.body.code, 'VALIDATION_ERROR');

    const shortCredential = await newDevice(admin, { deviceId: 'LAB-SHORT-CRED', credential: 'too-short' });
    assert.equal(shortCredential.res.status, 400);

    const noName = await newDevice(admin, { deviceId: 'LAB-NO-NAME', name: '' });
    assert.equal(noName.res.status, 400);
  });

  it('approves a pending computer and records the decision', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { deviceId: 'LAB-APPROVE-01' });

    const approved = await admin.post(`/api/infrastructure/devices/${created.device.id}/approve`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.device.status, 'approved');
    assert.ok(approved.body.device.approvedAt);

    const again = await admin.post(`/api/infrastructure/devices/${created.device.id}/approve`);
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'INVALID_STATE');

    const audit = db
      .prepare("SELECT metadata FROM audit_logs WHERE eventType = 'DEVICE_APPROVED' ORDER BY createdAt DESC LIMIT 1")
      .get() as { metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(JSON.parse(audit!.metadata).deviceId, created.deviceId);
  });

  it('authenticates heartbeats and records last-seen', async () => {
    const admin = await adminAgent();
    const device = await approvedDevice(admin, { deviceId: 'LAB-HEARTBEAT-01' });

    const ok = await heartbeat(device.deviceId, device.credential);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.device.status, 'approved');
    assert.ok(ok.body.device.lastSeenAt);
    assert.equal(JSON.stringify(ok.body).includes(device.credential), false);

    assert.equal((await heartbeat(device.deviceId, 'wrong-credential-0123456789abcdef0123456789')).status, 401);
    assert.equal((await heartbeat('UNKNOWN-DEVICE', device.credential)).status, 401);

    const pending = await newDevice(admin, { deviceId: 'LAB-HEARTBEAT-PENDING' });
    const pendingResult = await heartbeat(pending.deviceId, pending.credential);
    assert.equal(pendingResult.status, 403);
    assert.equal(pendingResult.body.code, 'DEVICE_NOT_APPROVED');

    await admin.post(`/api/infrastructure/devices/${device.device.id}/revoke`);
    const revoked = await heartbeat(device.deviceId, device.credential);
    assert.equal(revoked.status, 403);
    assert.equal(revoked.body.code, 'DEVICE_NOT_APPROVED');
  });

  it('rotates credentials and invalidates the previous one', async () => {
    const admin = await adminAgent();
    const device = await approvedDevice(admin, { deviceId: 'LAB-ROTATE-01' });
    const nextCredential = 'rotated-device-credential-0123456789abcdef';

    const rotated = await admin
      .post(`/api/infrastructure/devices/${device.device.id}/rotate-credential`)
      .send({ credential: nextCredential });
    assert.equal(rotated.status, 200);
    assert.equal(rotated.body.device.credentialVersion, 2);
    assert.equal(rotated.body.device.status, 'approved');
    assert.equal(JSON.stringify(rotated.body).includes(nextCredential), false);

    assert.equal((await heartbeat(device.deviceId, device.credential)).status, 401);
    assert.equal((await heartbeat(device.deviceId, nextCredential)).status, 200);

    const audit = db
      .prepare("SELECT metadata FROM audit_logs WHERE eventType = 'DEVICE_CREDENTIAL_ROTATED' LIMIT 1")
      .get() as { metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(JSON.parse(audit!.metadata).credentialVersion, 2);
  });
});

describe('Device authorization for examinations', () => {
  it('requires an approved, credential-verified computer for student exam access', async () => {
    const admin = await adminAgent();
    const device = await approvedDevice(admin, { deviceId: 'LAB-EXAM-01' });
    const fixture = await examFixture();

    const missing = await via(fixture.agent.get(`/api/exam/${fixture.examId}`));
    assert.equal(missing.status, 403);
    assert.equal(missing.body.code, 'EXAM_DEVICE_UNAUTHORIZED');

    const wrong = await withDevice(
      fixture.agent.get(`/api/exam/${fixture.examId}`),
      device.deviceId,
      'wrong-credential-0123456789abcdef0123456789'
    );
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.code, 'EXAM_DEVICE_UNAUTHORIZED');

    assign(fixture.student.id, fixture.teacher.id, fixture.examId);
    const allowed = await withDevice(fixture.agent.get(`/api/exam/${fixture.examId}`), device.deviceId, device.credential);
    assert.equal(allowed.status, 200);

    const started = await withDevice(
      fixture.agent.post(`/api/exam/${fixture.examId}/session/start`),
      device.deviceId,
      device.credential
    );
    assert.equal(started.status, 200);
    assert.equal(started.body.studentId, fixture.student.id);

    const pending = await newDevice(admin, { deviceId: 'LAB-EXAM-PENDING' });
    const notApproved = await withDevice(
      fixture.agent.get(`/api/exam/${fixture.examId}`),
      pending.deviceId,
      pending.credential
    );
    assert.equal(notApproved.status, 403);
    assert.equal(notApproved.body.code, 'EXAM_DEVICE_NOT_APPROVED');
  });

  it('keeps LAN enforcement ahead of device approval', async () => {
    const admin = await adminAgent();
    const device = await approvedDevice(admin, { deviceId: 'LAB-EXAM-LAN' });
    const fixture = await examFixture();

    const outside = await withDevice(
      fixture.agent.get(`/api/exam/${fixture.examId}`),
      device.deviceId,
      device.credential,
      OUTSIDE
    );
    assert.equal(outside.status, 403);
    assert.equal(outside.body.code, 'EXAM_UNAUTHORIZED_NETWORK');
  });

  it('blocks a revoked computer while preserving the saved examination session', async () => {
    const admin = await adminAgent();
    const device = await approvedDevice(admin, { deviceId: 'LAB-EXAM-REVOKE' });
    const fixture = await examFixture();

    const answered = await withDevice(
      fixture.agent
        .post(`/api/exam/session/${fixture.sessionId}/answer`)
        .send({ questionId: fixture.questionId, selectedOption: 1 }),
      device.deviceId,
      device.credential
    );
    assert.equal(answered.status, 200);
    assert.equal(answered.body.isCorrect, true);

    const revoked = await admin.post(`/api/infrastructure/devices/${device.device.id}/revoke`);
    assert.equal(revoked.status, 200);

    const denied = await withDevice(
      fixture.agent.get(`/api/exam/session/${fixture.sessionId}`),
      device.deviceId,
      device.credential
    );
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_DEVICE_NOT_APPROVED');

    const row = db.prepare('SELECT answeredQuestions FROM exam_sessions WHERE id = ?').get(fixture.sessionId) as {
      answeredQuestions: string;
    };
    const answers = JSON.parse(row.answeredQuestions);
    assert.equal(answers.length, 1);
    assert.equal(answers[0].questionId, fixture.questionId);
  });

  it('leaves teacher supervision and administrator operations unaffected', async () => {
    const admin = await adminAgent();
    await approvedDevice(admin, { deviceId: 'LAB-EXAM-STAFF' });

    const teacher = await seedUser({ role: 'teacher' });
    const examId = seedExam(teacher.id, 'active');
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);

    assert.equal((await teacherLogin.agent.get(`/api/exam/${examId}`)).status, 200);
    assert.equal((await teacherLogin.agent.get(`/api/exam/${examId}/sessions`)).status, 200);
    assert.equal((await teacherLogin.agent.get('/api/students')).status, 200);

    assert.equal((await admin.get('/api/infrastructure/devices')).status, 200);
    assert.equal((await admin.get('/api/admin/candidates')).status, 200);
  });

  it('never writes device credentials into the audit trail', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { deviceId: 'LAB-AUDIT-01' });
    const wrongSecret = 'leaked-credential-must-never-appear-0123456789';

    await heartbeat(created.deviceId, wrongSecret);

    const rows = db
      .prepare("SELECT metadata, ip FROM audit_logs WHERE eventType IN ('DEVICE_AUTH_FAILED', 'DEVICE_REGISTERED')")
      .all() as Array<{ metadata: string; ip: string | null }>;
    assert.ok(rows.length >= 1);

    const serialized = JSON.stringify(rows);
    assert.equal(serialized.includes(created.credential), false);
    assert.equal(serialized.includes(wrongSecret), false);

    const stored = db
      .prepare('SELECT credentialHash FROM lab_devices WHERE deviceId = ?')
      .get(created.deviceId) as { credentialHash: string };
    assert.equal(serialized.includes(stored.credentialHash), false);
  });
});
