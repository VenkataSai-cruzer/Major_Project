import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { auditRows, db, loginAgent, seedUser } from './helpers';

const app = createApp();

async function adminSession() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo);
  return { admin, agent };
}

describe('Audit logging', () => {
  it('records successful and failed login events without secrets', async () => {
    const student = await seedUser({ rollNo: 'AUD001', password: 'AuditLoginPass1!' });

    await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password });
    await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: 'WrongAuditPass1!' });

    const rows = auditRows();
    const success = rows.find((row) => row.eventType === 'LOGIN_SUCCESS' && row.targetUserId === student.id);
    const failed = rows.find((row) => row.eventType === 'LOGIN_FAILED' && row.targetUserId === student.id);

    assert.ok(success, 'successful login audited');
    assert.ok(failed, 'failed login audited');
    assert.equal(failed.metadata.includes('WrongAuditPass1!'), false);
  });

  it('records registration approval and suspension events', async () => {
    const { agent } = await adminSession();
    const rollNo = 'AUD010';
    await request(app).post('/api/auth/register').send({
      name: 'Audited Candidate',
      rollNo,
      email: 'audited@test.edu',
      password: 'Zx9Kp2Qw7Lm!',
    });

    const target = db.prepare('SELECT id FROM users WHERE rollNo = ?').get(rollNo) as { id: string };
    await agent.post(`/api/admin/candidates/${target.id}/approve`).expect(200);
    await agent.post(`/api/admin/candidates/${target.id}/suspend`).expect(200);

    const events = auditRows()
      .filter((row) => row.targetUserId === target.id)
      .map((row) => row.eventType);

    assert.ok(events.includes('REGISTRATION_SUBMITTED'));
    assert.ok(events.includes('REGISTRATION_APPROVED'));
    assert.ok(events.includes('ACCOUNT_SUSPENDED'));
  });

  it('never stores passwords, session tokens or one-time tokens in audit metadata', async () => {
    const { agent } = await adminSession();
    const student = await seedUser({ rollNo: 'AUD020', password: 'SecretAuditPass1!' });

    const created = await agent.post('/api/admin/candidates').send({
      role: 'student',
      name: 'Token Candidate',
      rollNo: 'AUD021',
      email: 'tokens@test.edu',
    });
    const activationToken = created.body.activationToken as string;

    const reset = await agent.post(`/api/admin/candidates/${student.id}/password-reset-token`);
    const resetToken = reset.body.resetToken as string;

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password });
    const setCookie = (loginRes.headers['set-cookie'] as unknown as string[]) || [];
    const accessCookie = setCookie.find((cookie) => cookie.startsWith('proctify_at=')) || '';
    const accessToken = accessCookie.split(';')[0].replace('proctify_at=', '');

    assert.ok(activationToken && resetToken && accessToken);

    const serialized = JSON.stringify(auditRows());
    assert.equal(serialized.includes(student.password), false);
    assert.equal(serialized.includes(activationToken), false);
    assert.equal(serialized.includes(resetToken), false);
    assert.equal(serialized.includes(accessToken), false);
    assert.equal(serialized.toLowerCase().includes('passwordhash'), false);
  });

  it('blocks application-level updates and deletes of audit records', () => {
    const id = uuid();
    db.prepare("INSERT INTO audit_logs (id, eventType, metadata) VALUES (?, 'LOGIN_SUCCESS', '{}')").run(id);

    assert.throws(
      () => db.prepare("UPDATE audit_logs SET eventType = 'TAMPERED' WHERE id = ?").run(id),
      /append-only/
    );
    assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = ?').run(id), /append-only/);

    const row = db.prepare('SELECT eventType FROM audit_logs WHERE id = ?').get(id) as { eventType: string };
    assert.equal(row.eventType, 'LOGIN_SUCCESS');
  });
});
