import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { db, loginAgent, seedUser } from './helpers';

const app = createApp();

async function adminSession() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo);
  return { admin, agent };
}

function userByRoll(rollNo: string): any {
  return db.prepare('SELECT * FROM users WHERE rollNo = ?').get(rollNo);
}

describe('Candidate registration and management', () => {
  it('creates a pending account on registration and rejects duplicate roll numbers', async () => {
    const rollNo = 'REG001';
    const payload = {
      name: 'Priya Sharma',
      rollNo,
      email: 'priya@test.edu',
      department: 'CSE',
      password: 'RegistrationPass1!',
    };

    const created = await request(app).post('/api/auth/register').send(payload);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, 'pending');

    const row = userByRoll(rollNo);
    assert.ok(row);
    assert.equal(row.role, 'student');
    assert.equal(row.status, 'pending');
    assert.notEqual(row.passwordHash, payload.password);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ identifier: rollNo, password: payload.password });
    assert.equal(login.status, 403);
    assert.equal(login.body.status, 'pending');

    const duplicateRoll = await request(app)
      .post('/api/auth/register')
      .send({ ...payload, email: 'other@test.edu' });
    assert.equal(duplicateRoll.status, 409);
    assert.equal(duplicateRoll.body.code, 'DUPLICATE_ROLL_NO');

    const duplicateEmail = await request(app)
      .post('/api/auth/register')
      .send({ ...payload, rollNo: 'REG002' });
    assert.equal(duplicateEmail.status, 409);
    assert.equal(duplicateEmail.body.code, 'DUPLICATE_EMAIL');
  });

  it('activates eligibility only after administrator approval', async () => {
    const rollNo = 'REG010';
    const password = 'ApprovalPass1!';
    await request(app).post('/api/auth/register').send({
      name: 'Approved Candidate',
      rollNo,
      email: 'approved@test.edu',
      password,
    });

    const { agent } = await adminSession();
    const target = userByRoll(rollNo);

    const approved = await agent.post(`/api/admin/candidates/${target.id}/approve`);
    assert.equal(approved.status, 200);
    assert.equal(approved.body.candidate.status, 'active');

    const login = await request(app).post('/api/auth/login').send({ identifier: rollNo, password });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.status, 'active');
  });

  it('keeps rejected and suspended candidates blocked', async () => {
    const rollNo = 'REG020';
    const password = 'RejectionPass1!';
    await request(app).post('/api/auth/register').send({
      name: 'Rejected Candidate',
      rollNo,
      email: 'rejected@test.edu',
      password,
    });

    const { agent } = await adminSession();
    const target = userByRoll(rollNo);

    await agent.post(`/api/admin/candidates/${target.id}/reject`).expect(200);
    const rejectedLogin = await request(app).post('/api/auth/login').send({ identifier: rollNo, password });
    assert.equal(rejectedLogin.status, 403);
    assert.equal(rejectedLogin.body.status, 'rejected');

    await agent.post(`/api/admin/candidates/${target.id}/activate`).expect(200);
    const restoredLogin = await request(app).post('/api/auth/login').send({ identifier: rollNo, password });
    assert.equal(restoredLogin.status, 200);

    // Suspension revokes live sessions immediately.
    const studentRoll = 'REG021';
    const student = await seedUser({ rollNo: studentRoll });
    const { agent: studentAgent } = await loginAgent(app, student.rollNo);
    await agent.post(`/api/admin/candidates/${student.id}/suspend`).expect(200);
    const suspendedSession = await studentAgent.get('/api/auth/me');
    assert.equal(suspendedSession.status, 403);
    assert.equal(suspendedSession.body.code, 'ACCOUNT_INACTIVE');
    const suspendedLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password });
    assert.equal(suspendedLogin.status, 403);
    assert.equal(suspendedLogin.body.status, 'suspended');
  });

  it('validates CSV rows independently and creates pending students only', async () => {
    const { agent } = await adminSession();
    const csv = [
      'name,rollNo,email,department,systemNo',
      'Alice Kumar,CSV001,alice@test.edu,CSE,5',
      'Bob Singh,CSV002,bob@test.edu,ECE,6',
      'Duplicate Roll,CSV001,dup@test.edu,,7',
      ',CSV003,,,8',
      'Invalid System,CSV004,inv@test.edu,,not-a-number',
    ].join('\n');

    const res = await agent
      .post('/api/admin/candidates/import')
      .attach('file', Buffer.from(csv, 'utf8'), 'candidates.csv');

    assert.equal(res.status, 201);
    assert.deepEqual(res.body.summary, { totalRows: 5, created: 2, rejected: 3 });
    assert.equal(res.body.activationLinks.length, 2);

    for (const rollNo of ['CSV001', 'CSV002']) {
      const row = userByRoll(rollNo);
      assert.equal(row.role, 'student');
      assert.equal(row.status, 'pending');
      assert.equal(row.passwordHash, null);
    }
    assert.equal(userByRoll('CSV003'), undefined);
  });

  it('refuses CSV imports that try to introduce privileged columns', async () => {
    const { agent } = await adminSession();
    const csv = ['name,rollNo,role', 'Malicious Admin,PRIV001,admin'].join('\n');

    const res = await agent
      .post('/api/admin/candidates/import')
      .attach('file', Buffer.from(csv, 'utf8'), 'privileged.csv');

    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_CSV_HEADERS');
    assert.equal(userByRoll('PRIV001'), undefined);
  });

  it('supports the admin-issued activation link flow', async () => {
    const { agent } = await adminSession();

    const created = await agent.post('/api/admin/candidates').send({
      role: 'student',
      name: 'Invited Candidate',
      rollNo: 'INV001',
      email: 'invited@test.edu',
    });
    assert.equal(created.status, 201);
    assert.ok(created.body.activationToken);

    const token = created.body.activationToken;
    const loginBefore = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'INV001', password: 'AnythingPass1!' });
    assert.equal(loginBefore.status, 401);

    // A weak password must not burn the one-time token.
    const weak = await request(app).post('/api/auth/activate').send({ token, password: 'password123' });
    assert.equal(weak.status, 400);

    const activated = await request(app)
      .post('/api/auth/activate')
      .send({ token, password: 'ActivatedPass1!' });
    assert.equal(activated.status, 200);

    const login = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'INV001', password: 'ActivatedPass1!' });
    assert.equal(login.status, 200);
  });

  it('requires approval for imported candidates even after activation', async () => {
    const { agent } = await adminSession();
    const csv = ['name,rollNo', 'Imported Candidate,IMP001'].join('\n');
    const imported = await agent
      .post('/api/admin/candidates/import')
      .attach('file', Buffer.from(csv, 'utf8'), 'import.csv');
    assert.equal(imported.status, 201);

    const token = imported.body.activationLinks[0].activationToken;
    await request(app).post('/api/auth/activate').send({ token, password: 'Zx9Kp2Qw7Lm!' }).expect(200);

    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'IMP001', password: 'Zx9Kp2Qw7Lm!' });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.status, 'pending');

    const target = userByRoll('IMP001');
    await agent.post(`/api/admin/candidates/${target.id}/approve`).expect(200);

    const allowed = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'IMP001', password: 'Zx9Kp2Qw7Lm!' });
    assert.equal(allowed.status, 200);
  });

  it('lets administrators create teachers but not additional administrators', async () => {
    const { agent } = await adminSession();

    const teacher = await agent.post('/api/admin/candidates').send({
      role: 'teacher',
      name: 'New Teacher',
      rollNo: 'NEWT01',
      email: 'newteacher@test.edu',
      password: 'Zx9Kp2Qw7Lm!',
    });
    assert.equal(teacher.status, 201);
    assert.equal(teacher.body.candidate.role, 'teacher');

    const teacherLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'NEWT01', password: 'Zx9Kp2Qw7Lm!' });
    assert.equal(teacherLogin.status, 200);
    assert.equal(teacherLogin.body.user.role, 'teacher');

    const elevated = await agent.post('/api/admin/candidates').send({
      role: 'admin',
      name: 'Second Admin',
      rollNo: 'ADM999',
      email: 'sneaky@test.edu',
      password: 'AdminPassw0rd1!',
    });
    assert.equal(elevated.status, 400);
    assert.equal(userByRoll('ADM999'), undefined);
  });

  it('refuses to suspend an administrator through candidate endpoints', async () => {
    const { admin, agent } = await adminSession();
    const res = await agent.post(`/api/admin/candidates/${admin.id}/suspend`);
    assert.equal(res.status, 403);

    const row = db.prepare('SELECT status FROM users WHERE id = ?').get(admin.id) as { status: string };
    assert.equal(row.status, 'active');
  });

  it('issues a working one-time password reset token', async () => {
    const { agent } = await adminSession();
    const student = await seedUser({ rollNo: 'RESET01' });

    const issued = await agent.post(`/api/admin/candidates/${student.id}/password-reset-token`);
    assert.equal(issued.status, 200);
    assert.ok(issued.body.resetToken);

    const reset = await request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token: issued.body.resetToken, newPassword: 'ResetPassw0rd1!' });
    assert.equal(reset.status, 200);

    const oldLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'RESET01', password: student.password });
    assert.equal(oldLogin.status, 401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'RESET01', password: 'ResetPassw0rd1!' });
    assert.equal(newLogin.status, 200);

    const reuse = await request(app)
      .post('/api/auth/password-reset/confirm')
      .send({ token: issued.body.resetToken, newPassword: 'AnotherPassw0rd1!' });
    assert.equal(reuse.status, 400);
  });
});
