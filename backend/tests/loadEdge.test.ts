import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';
import { bulkCreateDevices } from '../src/infrastructure/services/devices';
import { pollAgentCommands, queueLaunchForExamDetailed } from '../src/services/agent';
import { launchStatus } from '../src/services/launch';
import { hashPassword } from '../src/services/passwords';
import { authenticateDeviceCredentials } from '../src/services/deviceIdentity';

const app = createApp();

/** Seat N students on N agent-enrolled PCs for one exam. */
async function seatedAgentExam(count: number, prefix: string) {
  const admin = await seedUser({ role: 'admin' });
  const bulk = await bulkCreateDevices({ labRoom: prefix, prefix, count }, admin.id);
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  db.prepare('UPDATE exams SET assignedTeacherId = ?, launchedAt = ?, startedAt = NULL WHERE id = ?')
    .run(teacher.id, new Date().toISOString(), examId);
  for (const level of ['easy', 'medium', 'hard'] as const) seedQuestion(examId, level);
  const pcs: Array<{ deviceId: string; deviceDbId: string; studentId: string }> = [];
  for (let i = 0; i < bulk.devices.length; i++) {
    const pc = bulk.devices[i];
    const enroll = await request(app).post('/api/agent/enroll')
      .send({ code: pc.enrollmentCode, agentVersion: '1.1.0' });
    assert.equal(enroll.status, 200, JSON.stringify(enroll.body));
    const student = await seedUser();
    const deviceRow = db.prepare('SELECT id FROM lab_devices WHERE deviceId = ?').get(pc.deviceId) as any;
    db.prepare('INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)')
      .run(uuid(), examId, student.id, teacher.id);
    db.prepare(
      `INSERT INTO exam_seat_assignments (id, examId, studentId, deviceDbId, seatNo, mode)
       VALUES (?, ?, ?, ?, ?, 'roll')`
    ).run(uuid(), examId, student.id, deviceRow.id, i + 1);
    pcs.push({ deviceId: pc.deviceId, deviceDbId: deviceRow.id, studentId: student.id });
  }
  return { examId, teacher, pcs };
}

describe('launch batching + edge cases', () => {
  it('releases PCs in batches; double Launch is idempotent; retry only failed', async () => {
    process.env.LAUNCH_BATCH_SIZE = '2';
    process.env.LAUNCH_BATCH_GAP_MS = '60000';
    try {
      const { examId, pcs } = await seatedAgentExam(5, 'BAT');
      const first = queueLaunchForExamDetailed(examId);
      assert.equal(first.queued, 5);
      assert.equal(first.batches, 3, '5 PCs in batches of 2 = 3 batches');

      // Batch 1 available now, later batches held back by availableAt.
      assert.equal(pollAgentCommands(pcs[0].deviceDbId).length, 1);
      assert.equal(pollAgentCommands(pcs[1].deviceDbId).length, 1);
      assert.equal(pollAgentCommands(pcs[2].deviceDbId).length, 0, 'batch 2 not released yet');
      assert.equal(pollAgentCommands(pcs[4].deviceDbId).length, 0, 'batch 3 not released yet');

      // Double Launch click: nothing relaunched.
      const again = queueLaunchForExamDetailed(examId);
      assert.equal(again.queued, 0);
      assert.equal(again.skippedAlreadyLaunched, 5);

      // One PC fails (e.g. SEB missing): Retry reaches only that PC.
      db.prepare("UPDATE agent_commands SET status = 'failed', ackDetail = 'Safe Exam Browser is not installed' WHERE deviceDbId = ? AND type = 'launch'")
        .run(pcs[0].deviceDbId);
      const retry = queueLaunchForExamDetailed(examId);
      assert.equal(retry.queued, 1, 'retry only the failed PC');
      assert.equal(retry.skippedAlreadyLaunched, 4);

      // Teacher panel names the failed PC with its reason, counts the rest.
      const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId) as any;
      const status = launchStatus(exam);
      assert.equal(status.total, 5);
      const failedRow = status.rows.find((r) => r.agentCommandStatus === 'pending');
      assert.ok(failedRow, 'retried PC shows pending again');
    } finally {
      delete process.env.LAUNCH_BATCH_SIZE;
      delete process.env.LAUNCH_BATCH_GAP_MS;
    }
  });

  it('legacy bcrypt device credential still works and upgrades to fast token hash', async () => {
    const { pcs } = await seatedAgentExam(1, 'LEG');
    const secret = 'legacy-device-credential-0123456789abcdef';
    db.prepare('UPDATE lab_devices SET credentialHash = ? WHERE id = ?')
      .run(await hashPassword(secret), pcs[0].deviceDbId);
    const ok = await authenticateDeviceCredentials(pcs[0].deviceId, secret);
    assert.equal(ok.ok, true);
    const row = db.prepare('SELECT credentialHash FROM lab_devices WHERE id = ?').get(pcs[0].deviceDbId) as any;
    assert.match(row.credentialHash, /^sha256:/, 'upgraded after first good verify');
    const again = await authenticateDeviceCredentials(pcs[0].deviceId, secret);
    assert.equal(again.ok, true);
    const wrong = await authenticateDeviceCredentials(pcs[0].deviceId, 'wrong-credential-wrong-credential-00');
    assert.equal(wrong.ok, false);
  });

  it('simple health: plain numbers for teacher, refused for student/anon', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const { agent } = await loginAgent(app, teacher.rollNo, teacher.password);
    const res = await agent.get('/api/health/simple');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(typeof res.body.onlinePcs, 'number');
    assert.equal(typeof res.body.totalStudentPcs, 'number');
    assert.equal(typeof res.body.studentsInExam, 'number');
    assert.ok('lastBackupAt' in res.body);
    assert.ok(['fast', 'okay', 'slow', 'no answers yet'].includes(res.body.answers.label));
    assert.ok(res.body.serverTime, 'server time is authoritative and shown');

    const anon = await request(app).get('/api/health/simple');
    assert.equal(anon.status, 401);
    const student = await seedUser();
    const { agent: studentAgent } = await loginAgent(app, student.rollNo, student.password);
    const refused = await studentAgent.get('/api/health/simple');
    assert.equal(refused.status, 403);
  });
});
