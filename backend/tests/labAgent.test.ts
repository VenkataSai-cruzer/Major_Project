import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';
import { bulkCreateDevices } from '../src/infrastructure/services/devices';
import { isAgentOnline, queueAgentCommand, queueLaunchForExam } from '../src/services/agent';
import { launchStatus } from '../src/services/launch';

const app = createApp();

async function enrolledAgentPc(prefix: string) {
  const admin = await seedUser({ role: 'admin' });
  const bulk = await bulkCreateDevices({ labRoom: prefix, prefix, count: 1 }, admin.id);
  const pc = bulk.devices[0];
  const enroll = await request(app)
    .post('/api/agent/enroll')
    .send({ code: pc.enrollmentCode, agentVersion: '1.0.0' });
  assert.equal(enroll.status, 200, JSON.stringify(enroll.body));
  return { admin, pc, agentCredential: enroll.body.agentCredential as string };
}

function agentHeaders(deviceId: string, credential: string) {
  return { 'x-device-id': deviceId, 'x-agent-credential': credential };
}

describe('SecureAssess Lab Agent', () => {
  it('enroll once, heartbeat, wrong credential and code reuse refused', async () => {
    const { pc, agentCredential } = await enrolledAgentPc('AGTA');
    assert.ok(agentCredential.length >= 32);

    const heartbeat = await request(app)
      .post('/api/agent/heartbeat')
      .set(agentHeaders(pc.deviceId, agentCredential))
      .send({ agentVersion: '1.0.0', state: 'idle' });
    assert.equal(heartbeat.status, 200);
    assert.equal(heartbeat.body.latestAgentVersion, '1.1.0');

    const wrong = await request(app)
      .post('/api/agent/heartbeat')
      .set(agentHeaders(pc.deviceId, 'wrong-credential-wrong-credential'))
      .send({});
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, 'AGENT_UNAUTHORIZED');

    // One-time code is dead after enrollment.
    const reuse = await request(app)
      .post('/api/agent/enroll')
      .send({ code: pc.enrollmentCode, agentVersion: '1.0.0' });
    assert.equal(reuse.status, 400);
    assert.equal(reuse.body.code, 'ENROLLMENT_CODE_INVALID');

    const row = db.prepare('SELECT agentVersion, agentLastSeenAt, status FROM lab_devices WHERE deviceId = ?')
      .get(pc.deviceId) as any;
    assert.equal(row.status, 'approved');
    assert.equal(row.agentVersion, '1.0.0');
    assert.ok(row.agentLastSeenAt);
  });

  it('teacher launch queues agent command; poll once, ack, handoff rotates browser credential', async () => {
    const { pc, agentCredential } = await enrolledAgentPc('AGTB');
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id, 'active');
    db.prepare('UPDATE exams SET assignedTeacherId = ?, launchedAt = ? WHERE id = ?')
      .run(teacher.id, new Date().toISOString(), examId);
    for (const level of ['easy', 'medium', 'hard'] as const) seedQuestion(examId, level);
    db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)')
      .run(uuid(), examId, student.id, teacher.id);
    const deviceRow = db.prepare('SELECT id FROM lab_devices WHERE deviceId = ?').get(pc.deviceId) as any;
    db.prepare(
      `INSERT INTO exam_seat_assignments (id, examId, studentId, deviceDbId, seatNo, mode)
       VALUES (?, ?, ?, ?, 1, 'roll')`
    ).run(uuid(), examId, student.id, deviceRow.id);

    assert.equal(queueLaunchForExam(examId), 1, 'one agent PC queued');

    const poll = await request(app)
      .get('/api/agent/commands')
      .set(agentHeaders(pc.deviceId, agentCredential));
    assert.equal(poll.status, 200);
    assert.equal(poll.body.commands.length, 1);
    const command = poll.body.commands[0];
    assert.equal(command.type, 'launch');
    assert.equal(command.payload.examId, examId);
    assert.ok(command.nonce.length >= 16);
    assert.ok(command.payload.handoffCode);

    // Poll again: command handed out exactly once (no replay from server).
    const pollAgain = await request(app)
      .get('/api/agent/commands')
      .set(agentHeaders(pc.deviceId, agentCredential));
    assert.equal(pollAgain.body.commands.length, 0);

    // Browser handoff: fresh credential, code dies, reuse refused.
    const handoff = await request(app)
      .post('/api/device-handoff')
      .send({ code: command.payload.handoffCode });
    assert.equal(handoff.status, 200, JSON.stringify(handoff.body));
    assert.equal(handoff.body.deviceId, pc.deviceId);
    assert.ok(handoff.body.credential.length >= 32);
    const handoffReuse = await request(app)
      .post('/api/device-handoff')
      .send({ code: command.payload.handoffCode });
    assert.equal(handoffReuse.status, 400);

    // Fresh browser credential proves the PC; agent credential still works.
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    const status = await studentLogin.agent
      .get('/api/device-status')
      .set('x-device-id', pc.deviceId)
      .set('x-device-credential', handoff.body.credential);
    assert.equal(status.body.enrolled, true);

    const ack = await request(app)
      .post(`/api/agent/commands/${command.id}/ack`)
      .set(agentHeaders(pc.deviceId, agentCredential))
      .send({ ok: true, detail: 'exam window launched' });
    assert.equal(ack.status, 200);

    // Teacher launch status shows agent online + launched via agent ack.
    const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
    const launch = launchStatus(exam);
    assert.equal(launch.rows.length, 1);
    assert.equal(launch.rows[0].agentInstalled, true);
    assert.equal(launch.rows[0].agentOnline, true);
    assert.equal(launch.rows[0].agentCommandStatus, 'acked');
    assert.equal(launch.rows[0].status, 'launched');

    // Double ack refused (already answered).
    const ackAgain = await request(app)
      .post(`/api/agent/commands/${command.id}/ack`)
      .set(agentHeaders(pc.deviceId, agentCredential))
      .send({ ok: true });
    assert.equal(ackAgain.status, 404);
  });

  it('revoked PC agent is stopped; update package needs agent credential and hash matches', async () => {
    const { pc, agentCredential } = await enrolledAgentPc('AGTC');

    const noAuth = await request(app).get('/api/agent/package');
    assert.equal(noAuth.status, 401);

    const pkg = await request(app)
      .get('/api/agent/package')
      .set(agentHeaders(pc.deviceId, agentCredential));
    assert.equal(pkg.status, 200);
    assert.equal(pkg.body.version, '1.1.0');
    assert.match(pkg.body.files['src/launcher.js'], /Safe Exam Browser/, 'update bundle carries SEB support');
    assert.ok(pkg.body.files['src/agent.js'].includes('LabAgent'));
    const crypto = await import('crypto');
    const hash = crypto.createHash('sha256').update(JSON.stringify(pkg.body.files)).digest('hex');
    assert.equal(hash, pkg.body.sha256);

    db.prepare("UPDATE lab_devices SET status = 'revoked', revokedAt = datetime('now') WHERE deviceId = ?")
      .run(pc.deviceId);
    const stopped = await request(app)
      .post('/api/agent/heartbeat')
      .set(agentHeaders(pc.deviceId, agentCredential))
      .send({ agentVersion: '1.0.0' });
    assert.equal(stopped.status, 403);
    assert.equal(stopped.body.code, 'DEVICE_NOT_APPROVED');
  });
  it('poll/ack prove agent alive; same-second commands keep queue order', async () => {
    const { pc, agentCredential } = await enrolledAgentPc('AGTD');
    const deviceRow = db.prepare('SELECT id FROM lab_devices WHERE deviceId = ?').get(pc.deviceId) as any;

    // Age last-seen far past the online window: online state must be
    // refreshed by the poll itself, not by heartbeat timing luck.
    db.prepare("UPDATE lab_devices SET agentLastSeenAt = datetime('now', '-1 hour') WHERE id = ?")
      .run(deviceRow.id);
    let row = db.prepare('SELECT agentCredentialHash, agentLastSeenAt FROM lab_devices WHERE id = ?')
      .get(deviceRow.id) as any;
    assert.equal(isAgentOnline(row), false);

    // Launch + close + launch queued inside one second (createdAt has
    // second resolution): poll must hand them out in queue order.
    queueAgentCommand(deviceRow.id, 'launch', null, { n: 1 });
    queueAgentCommand(deviceRow.id, 'close', null, { n: 2 });
    queueAgentCommand(deviceRow.id, 'launch', null, { n: 3 });
    const poll = await request(app)
      .get('/api/agent/commands')
      .set(agentHeaders(pc.deviceId, agentCredential));
    assert.equal(poll.status, 200);
    assert.deepEqual(poll.body.commands.map((c: any) => c.payload.n), [1, 2, 3]);

    row = db.prepare('SELECT agentCredentialHash, agentLastSeenAt FROM lab_devices WHERE id = ?')
      .get(deviceRow.id) as any;
    assert.equal(isAgentOnline(row), true, 'poll refreshes last-seen');

    // Ack refreshes too, even if last-seen aged again before the ack.
    db.prepare("UPDATE lab_devices SET agentLastSeenAt = datetime('now', '-1 hour') WHERE id = ?")
      .run(deviceRow.id);
    const ack = await request(app)
      .post(`/api/agent/commands/${poll.body.commands[0].id}/ack`)
      .set(agentHeaders(pc.deviceId, agentCredential))
      .send({ ok: true });
    assert.equal(ack.status, 200);
    row = db.prepare('SELECT agentCredentialHash, agentLastSeenAt FROM lab_devices WHERE id = ?')
      .get(deviceRow.id) as any;
    assert.equal(isAgentOnline(row), true, 'ack refreshes last-seen');
  });
});
