import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';

const app = createApp();
const INSIDE = '10.20.5.7';
const OUTSIDE = '10.99.5.7';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

async function examFixture() {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  seedQuestion(examId, 'easy');
  seedQuestion(examId, 'medium');
  seedQuestion(examId, 'hard');
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
  const student = await seedUser();
  db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId) VALUES (?,?,?)').run(uuid(), examId, student.id);
  const { agent } = await loginAgent(app, student.rollNo, student.password);
  const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
  return { teacher, teacherAgent: teacherLogin.agent, examId, student, agent };
}

function withDevice(req: any, deviceId: string, credential: string, ip = INSIDE) {
  return req.set('X-Forwarded-For', ip).set('x-device-id', deviceId).set('x-device-credential', credential);
}

async function bulk(admin: any, prefix: string, count: number) {
  const res = await admin.post('/api/infrastructure/devices/bulk').send({ labRoom: 'Lab 1', prefix, count });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

async function enroll(code: string, ip = INSIDE) {
  return request(app).post('/api/device-enroll').set('X-Forwarded-For', ip).send({ code });
}

describe('Phase 3 lab-only lock', () => {
  it('bulk-creates 70 pending PCs with one-time codes and does not activate enforcement yet', async () => {
    const admin = await adminAgent();
    const body = await bulk(admin, 'LABA', 70);
    assert.equal(body.devices.length, 70);
    assert.equal(body.devices[0].deviceId, 'LABA-001');
    assert.equal(body.devices[69].deviceId, 'LABA-070');
    assert.equal(new Set(body.devices.map((d: any) => d.enrollmentCode)).size, 70);
    assert.ok(body.devices.every((d: any) => d.status === 'pending' && d.enrollPath.startsWith('/device-enroll#code=')));

    // Rerun is safe: existing PCs are skipped, not duplicated.
    const again = await bulk(admin, 'LABA', 70);
    assert.equal(again.devices.length, 0);
    assert.equal(again.skipped.length, 70);

    const fixture = await examFixture();
    const status = await fixture.agent.get('/api/device-status').set('X-Forwarded-For', INSIDE);
    assert.equal(status.body.enforcementActive, false);
    assert.equal(status.body.clientIp, INSIDE);
    assert.equal(status.body.suggestedSubnet, '10.20.5.0/24');
    assert.equal(status.body.labNetworkAllowed, true);
  });

  it('enrolls a PC once; code reuse, wrong and expired codes fail clearly', async () => {
    const admin = await adminAgent();
    const body = await bulk(admin, 'LABB', 2);
    const [pc1, pc2] = body.devices;

    const wrong = await enroll('LABB-999.XXXXXXXXXXXXXXXX');
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.code, 'ENROLLMENT_CODE_INVALID');

    const ok = await enroll(pc1.enrollmentCode);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.deviceId, 'LABB-001');
    assert.ok(ok.body.credential.length >= 32);

    const reuse = await enroll(pc1.enrollmentCode);
    assert.equal(reuse.status, 400);
    assert.equal(reuse.body.code, 'ENROLLMENT_CODE_INVALID');

    // Expired code: clear error, not a silent block.
    db.prepare("UPDATE lab_devices SET enrollmentExpiresAt = ? WHERE deviceId = 'LABB-002'").run(Date.now() - 1000);
    const expired = await enroll(pc2.enrollmentCode);
    assert.equal(expired.status, 400);
    assert.equal(expired.body.code, 'ENROLLMENT_CODE_EXPIRED');

    // Enrolled credential works; re-enroll rotates and kills the old one.
    const heartbeat = await request(app)
      .post('/api/infrastructure/devices/heartbeat')
      .set('x-device-id', ok.body.deviceId)
      .set('x-device-credential', ok.body.credential);
    assert.equal(heartbeat.status, 200);
    assert.equal(heartbeat.body.device.status, 'approved');
    assert.ok(heartbeat.body.device.enrolledAt);

    const reissue = await admin.post(`/api/infrastructure/devices/${pc1.id}/enrollment-code`);
    assert.equal(reissue.status, 200);
    const reenrolled = await enroll(reissue.body.enrollmentCode);
    assert.equal(reenrolled.status, 200);
    assert.notEqual(reenrolled.body.credential, ok.body.credential);
    const oldDead = await request(app)
      .post('/api/infrastructure/devices/heartbeat')
      .set('x-device-id', ok.body.deviceId)
      .set('x-device-credential', ok.body.credential);
    assert.equal(oldDead.status, 401);
  });

  it('blocks outside network, phone, unenrolled personal laptop and revoked PC', async () => {
    const admin = await adminAgent();
    const body = await bulk(admin, 'LABC', 2);
    const pc = (await enroll(body.devices[0].enrollmentCode)).body;
    const fixture = await examFixture();
    const url = `/api/exam/${fixture.examId}`;

    const outside = await withDevice(fixture.agent.get(url), pc.deviceId, pc.credential, OUTSIDE);
    assert.equal(outside.status, 403);
    assert.equal(outside.body.code, 'EXAM_UNAUTHORIZED_NETWORK');

    const phone = await withDevice(fixture.agent.get(url), pc.deviceId, pc.credential).set('User-Agent', PHONE_UA);
    assert.equal(phone.status, 403);
    assert.equal(phone.body.code, 'EXAM_WORKSTATION_REQUIRED');

    const personalLaptop = await fixture.agent.get(url).set('X-Forwarded-For', INSIDE);
    assert.equal(personalLaptop.status, 403);
    assert.equal(personalLaptop.body.code, 'EXAM_DEVICE_UNAUTHORIZED');

    const allowed = await withDevice(fixture.agent.get(url), pc.deviceId, pc.credential);
    assert.equal(allowed.status, 200);

    await admin.post(`/api/infrastructure/devices/${body.devices[0].id}/revoke`);
    const revoked = await withDevice(fixture.agent.get(url), pc.deviceId, pc.credential);
    assert.equal(revoked.status, 403);
    assert.equal(revoked.body.code, 'EXAM_DEVICE_NOT_APPROVED');
  });

  it('binds session to one PC; teacher-approved transfer to spare PC keeps answers and deadline', async () => {
    const admin = await adminAgent();
    const body = await bulk(admin, 'LABD', 2);
    const pc1 = (await enroll(body.devices[0].enrollmentCode)).body;
    const pc2 = (await enroll(body.devices[1].enrollmentCode)).body;
    const fixture = await examFixture();

    const started = await withDevice(
      fixture.agent.post(`/api/exam/${fixture.examId}/session/start`),
      pc1.deviceId, pc1.credential
    );
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const sessionId = started.body.id;
    const deadlineAt = started.body.deadlineAt;
    const questionId = started.body.currentQuestion.id;

    const answered = await withDevice(
      fixture.agent.post(`/api/exam/session/${sessionId}/answer`).send({ questionId, selectedOption: 1 }),
      pc1.deviceId, pc1.credential
    );
    assert.equal(answered.status, 200);

    // Crash/refresh on same PC resumes.
    const resumed = await withDevice(
      fixture.agent.post(`/api/exam/${fixture.examId}/session/start`),
      pc1.deviceId, pc1.credential
    );
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.id, sessionId);

    // Second PC without teacher approval: blocked with a clear code.
    const blocked = await withDevice(
      fixture.agent.post(`/api/exam/${fixture.examId}/session/start`),
      pc2.deviceId, pc2.credential
    );
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'EXAM_DEVICE_MISMATCH');

    // Another teacher cannot approve the transfer.
    const otherTeacher = await seedUser({ role: 'teacher' });
    const otherLogin = await loginAgent(app, otherTeacher.rollNo, otherTeacher.password);
    const forbidden = await otherLogin.agent.post(`/api/exam/session/${sessionId}/approve-transfer`);
    assert.equal(forbidden.status, 403);

    const approved = await fixture.teacherAgent.post(`/api/exam/session/${sessionId}/approve-transfer`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.transferApproved, true);

    const transferred = await withDevice(
      fixture.agent.post(`/api/exam/${fixture.examId}/session/start`),
      pc2.deviceId, pc2.credential
    );
    assert.equal(transferred.status, 200, JSON.stringify(transferred.body));
    assert.equal(transferred.body.id, sessionId);
    assert.equal(transferred.body.deadlineAt, deadlineAt);
    assert.equal(JSON.parse(transferred.body.answeredQuestions).length, 1);

    // Old PC is now the wrong PC.
    const oldPc = await withDevice(
      fixture.agent.post(`/api/exam/${fixture.examId}/session/start`),
      pc1.deviceId, pc1.credential
    );
    assert.equal(oldPc.status, 409);
    assert.equal(oldPc.body.code, 'EXAM_DEVICE_MISMATCH');
  });

  it('copied credential cannot host a second live session; enforcement mode is admin-controlled', async () => {
    const admin = await adminAgent();
    const body = await bulk(admin, 'LABE', 1);
    const pc = (await enroll(body.devices[0].enrollmentCode)).body;
    const first = await examFixture();
    const started = await withDevice(
      first.agent.post(`/api/exam/${first.examId}/session/start`),
      pc.deviceId, pc.credential
    );
    assert.equal(started.status, 200);

    // Second student presenting the copied credential on the same exam.
    const student2 = await seedUser();
    db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId) VALUES (?,?,?)').run(uuid(), first.examId, student2.id);
    const login2 = await loginAgent(app, student2.rollNo, student2.password);
    const copied = await withDevice(
      login2.agent.post(`/api/exam/${first.examId}/session/start`),
      pc.deviceId, pc.credential, '10.20.5.99'
    );
    assert.equal(copied.status, 409);
    assert.equal(copied.body.code, 'EXAM_DEVICE_MISMATCH');

    const mode = await admin.post('/api/infrastructure/devices/enforcement/mode').send({ mode: 'off' });
    assert.equal(mode.body.active, false);
    const statusOff = await first.agent.get('/api/device-status').set('X-Forwarded-For', INSIDE);
    assert.equal(statusOff.body.enforcementActive, false);
    const back = await admin.post('/api/infrastructure/devices/enforcement/mode').send({ mode: 'auto' });
    assert.equal(back.body.active, true);
  });
});

describe('Console vs student PC + admin hardening', () => {
  it('student blocked on console, staff blocked on student PC, seating excludes console, admin console-only', async () => {
    const admin = await adminAgent();
    const bulkRes = await admin.post('/api/infrastructure/devices/bulk').send({ labRoom: 'Role Lab', prefix: 'ROLE', count: 3 });
    const [d1, d2, d3] = bulkRes.body.devices;
    const enrollOne = async (d: any) =>
      (await request(app).post('/api/device-enroll').set('X-Forwarded-For', INSIDE).send({ code: d.enrollmentCode })).body;
    const consolePc = await enrollOne(d1);
    const studentPc = await enrollOne(d2);
    const sparePc = await enrollOne(d3);
    const roleRes = await admin.post(`/api/infrastructure/devices/${d1.id}/role`).send({ role: 'console' });
    assert.equal(roleRes.body.device.deviceRole, 'console');

    const teacher = await seedUser({ role: 'teacher' });
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId, 'easy'); seedQuestion(examId, 'medium'); seedQuestion(examId, 'hard');
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
    const student = await seedUser();
    db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId) VALUES (?,?,?)').run(uuid(), examId, student.id);
    const { agent } = await loginAgent(app, student.rollNo, student.password);

    // Student exam on console PC blocked with clear code.
    const onConsole = await withDevice(agent.get(`/api/exam/${examId}`), consolePc.deviceId, consolePc.credential);
    assert.equal(onConsole.status, 403);
    assert.equal(onConsole.body.code, 'EXAM_CONSOLE_DEVICE_BLOCKED');

    // Teacher login presenting student-PC proof blocked; console proof allowed.
    const teacherOnStudentPc = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', INSIDE)
      .set('x-device-id', studentPc.deviceId)
      .set('x-device-credential', studentPc.credential)
      .send({ identifier: teacher.rollNo, password: teacher.password, portal: 'staff' });
    assert.equal(teacherOnStudentPc.status, 403);
    assert.equal(teacherOnStudentPc.body.code, 'STAFF_ON_STUDENT_PC');

    // Admin login from student PC (correct password) blocked; from console allowed.
    const adminUser = await seedUser({ role: 'admin' });
    const adminOnStudentPc = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', INSIDE)
      .set('x-device-id', studentPc.deviceId)
      .set('x-device-credential', studentPc.credential)
      .send({ identifier: adminUser.rollNo, password: adminUser.password, portal: 'admin' });
    assert.equal(adminOnStudentPc.status, 403);
    assert.equal(adminOnStudentPc.body.code, 'ADMIN_CONSOLE_ONLY');

    const adminOnConsole = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', INSIDE)
      .set('x-device-id', consolePc.deviceId)
      .set('x-device-credential', consolePc.credential)
      .send({ identifier: adminUser.rollNo, password: adminUser.password, portal: 'admin' });
    assert.equal(adminOnConsole.status, 200);

    // Teacher/student accounts rejected on admin portal.
    const teacherOnAdminPortal = await request(app)
      .post('/api/auth/login')
      .send({ identifier: teacher.rollNo, password: teacher.password, portal: 'admin' });
    assert.equal(teacherOnAdminPortal.status, 401);
    const studentOnAdminPortal = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password, portal: 'admin' });
    assert.equal(studentOnAdminPortal.status, 401);

    // Admin API from non-localhost without console proof blocked.
    const adminAgent2 = request.agent(app);
    await adminAgent2.post('/api/auth/login').send({ identifier: adminUser.rollNo, password: adminUser.password, portal: 'admin' });
    const adminApiRemote = await adminAgent2.get('/api/admin/candidates').set('X-Forwarded-For', INSIDE);
    assert.equal(adminApiRemote.status, 403);
    assert.equal(adminApiRemote.body.code, 'ADMIN_CONSOLE_ONLY');

    // Seating never assigns console PC.
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    const seating = await teacherLogin.agent
      .post(`/api/exam/${examId}/seating/assign`)
      .send({ mode: 'roll', labRoom: 'Role Lab' });
    assert.equal(seating.status, 200, JSON.stringify(seating.body));
    assert.ok(seating.body.assignments.every((a: any) => a.deviceId !== consolePc.deviceId));
    assert.ok([studentPc.deviceId, sparePc.deviceId].includes(seating.body.assignments[0].deviceId));
  });
});
