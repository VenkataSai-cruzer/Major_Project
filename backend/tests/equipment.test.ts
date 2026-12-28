import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config/env';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

let equipmentCounter = 0;

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

async function newEquipment(admin: any, overrides: Record<string, unknown> = {}) {
  equipmentCounter += 1;
  const res = await admin.post('/api/infrastructure/equipment').send({
    name: `Lab Equipment ${equipmentCounter}`,
    type: 'switch',
    managementHost: `equipment-${equipmentCounter}.lab.test`,
    managementPort: 161,
    vendor: 'Generic',
    model: 'Model A',
    labRoom: 'Lab A',
    ...overrides,
  });
  return { res, equipment: res.body.equipment };
}

describe('Network equipment inventory', () => {
  it('restricts management to administrators', async () => {
    assert.equal((await request(app).get('/api/infrastructure/equipment')).status, 401);

    const student = await seedUser();
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentLogin.agent.get('/api/infrastructure/equipment')).status, 403);
    assert.equal(
      (await studentLogin.agent.post('/api/infrastructure/equipment').send({ name: 'Nope' })).status,
      403
    );
    assert.equal(
      (await studentLogin.agent.post('/api/infrastructure/equipment/anything/poll')).status,
      403
    );
    assert.equal(
      (await studentLogin.agent.patch('/api/infrastructure/equipment/anything').send({ monitoringEnabled: false }))
        .status,
      403
    );

    const teacher = await seedUser({ role: 'teacher' });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    assert.equal((await teacherLogin.agent.get('/api/infrastructure/equipment')).status, 403);
    assert.equal(
      (await teacherLogin.agent.post('/api/infrastructure/equipment/poll')).status,
      403
    );
  });

  it('registers equipment with configured and observation fields kept separate', async () => {
    const admin = await adminAgent();
    const created = await newEquipment(admin, { name: 'Core Switch', type: 'switch', labRoom: 'Lab A' });

    assert.equal(created.res.status, 201);
    assert.equal(created.equipment.name, 'Core Switch');
    assert.equal(created.equipment.type, 'switch');
    assert.equal(created.equipment.monitoringEnabled, true);
    assert.equal(created.equipment.observation.status, 'unknown');
    assert.equal(created.equipment.observation.lastCheckedAt, null);
    assert.equal(created.equipment.observation.lastSuccessAt, null);
    assert.equal(created.equipment.observation.source, null);
    assert.match(created.equipment.observation.note, /No monitoring check/);

    const serialized = JSON.stringify(created.res.body);
    assert.equal(serialized.includes('community'), false);
    assert.equal(serialized.includes('credential'), false);
    assert.equal(serialized.includes('password'), false);
  });

  it('validates equipment fields and rejects duplicate management endpoints', async () => {
    const admin = await adminAgent();

    assert.equal((await newEquipment(admin, { type: 'firewall' })).res.status, 400);
    assert.equal((await newEquipment(admin, { managementHost: 'http://10.20.0.2' })).res.status, 400);
    assert.equal((await newEquipment(admin, { managementHost: 'not a hostname' })).res.status, 400);
    assert.equal((await newEquipment(admin, { managementPort: 70000 })).res.status, 400);
    assert.equal((await newEquipment(admin, { name: '' })).res.status, 400);
    assert.equal((await newEquipment(admin, { monitoringEnabled: 'yes' })).res.status, 400);

    const first = await newEquipment(admin, { managementHost: '10.20.0.9', managementPort: 161 });
    assert.equal(first.res.status, 201);
    const duplicate = await newEquipment(admin, { managementHost: '10.20.0.9', managementPort: 161 });
    assert.equal(duplicate.res.status, 409);
    assert.equal(duplicate.res.body.code, 'DUPLICATE_EQUIPMENT');

    const ipv6 = await newEquipment(admin, { managementHost: 'fd00::10' });
    assert.equal(ipv6.res.status, 201);
    assert.equal(ipv6.equipment.managementHost, 'fd00::10');
  });

  it('records a successful mock reachability check', async () => {
    const admin = await adminAgent();
    const created = await newEquipment(admin, { name: 'Reachable Switch' });

    const polled = await admin.post(`/api/infrastructure/equipment/${created.equipment.id}/poll`);
    assert.equal(polled.status, 200);

    const observation = polled.body.equipment.observation;
    assert.equal(observation.status, 'reachable');
    assert.equal(observation.source, 'mock');
    assert.equal(observation.mock, true);
    assert.ok(observation.lastCheckedAt);
    assert.ok(observation.lastSuccessAt);
    assert.ok(observation.latencyMs >= 0);
    assert.match(observation.note, /MOCK RESULT/);

    const row = db
      .prepare('SELECT observedStatus, lastProbeSource FROM network_equipment WHERE id = ?')
      .get(created.equipment.id) as { observedStatus: string; lastProbeSource: string };
    assert.equal(row.observedStatus, 'reachable');
    assert.equal(row.lastProbeSource, 'mock');
  });

  it('records unavailable equipment without failing the request', async () => {
    const admin = await adminAgent();
    const created = await newEquipment(admin, { managementHost: 'offline-switch.lab.test' });

    const polled = await admin.post(`/api/infrastructure/equipment/${created.equipment.id}/poll`);
    assert.equal(polled.status, 200);
    assert.equal(polled.body.equipment.observation.status, 'unreachable');
    assert.equal(polled.body.equipment.observation.errorCode, 'CONNECTION_REFUSED');
    assert.equal(polled.body.equipment.observation.lastSuccessAt, null);
  });

  it('applies the probe timeout to slow or unresponsive equipment', async () => {
    const admin = await adminAgent();
    const created = await newEquipment(admin, { managementHost: 'timeout-switch.lab.test' });

    const startedAt = Date.now();
    const polled = await admin.post(`/api/infrastructure/equipment/${created.equipment.id}/poll`);
    const elapsed = Date.now() - startedAt;

    assert.equal(polled.status, 200);
    assert.equal(polled.body.equipment.observation.status, 'unreachable');
    assert.equal(polled.body.equipment.observation.errorCode, 'TIMEOUT');
    assert.ok(elapsed >= 200, `expected the configured timeout to be applied, elapsed ${elapsed}ms`);
  });

  it('supports editing and disabling monitoring', async () => {
    const admin = await adminAgent();
    const created = await newEquipment(admin, { name: 'Editable Router', type: 'router' });

    const updated = await admin
      .patch(`/api/infrastructure/equipment/${created.equipment.id}`)
      .send({ name: 'Renamed Router', vendor: 'Acme', labRoom: 'Lab C', monitoringEnabled: false });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.equipment.name, 'Renamed Router');
    assert.equal(updated.body.equipment.vendor, 'Acme');
    assert.equal(updated.body.equipment.monitoringEnabled, false);
    assert.match(updated.body.equipment.observation.note, /disabled/);

    const poll = await admin.post(`/api/infrastructure/equipment/${created.equipment.id}/poll`);
    assert.equal(poll.status, 409);
    assert.equal(poll.body.code, 'MONITORING_DISABLED');

    const audit = db
      .prepare("SELECT metadata FROM audit_logs WHERE eventType = 'EQUIPMENT_UPDATED' LIMIT 1")
      .get() as { metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(JSON.parse(audit!.metadata).monitoringEnabled, false);
  });

  it('polls all enabled equipment and excludes disabled entries', async () => {
    const admin = await adminAgent();
    const reachable = await newEquipment(admin, { name: 'Bulk Reachable' });
    const unreachable = await newEquipment(admin, { name: 'Bulk Offline', managementHost: 'offline-bulk.lab.test' });
    const disabled = await newEquipment(admin, { name: 'Bulk Disabled' });
    await admin
      .patch(`/api/infrastructure/equipment/${disabled.equipment.id}`)
      .send({ monitoringEnabled: false });

    const result = await admin.post('/api/infrastructure/equipment/poll');
    assert.equal(result.status, 200);
    assert.equal(result.body.summary.checked, result.body.equipment.length);
    assert.equal(
      result.body.summary.reachable + result.body.summary.unreachable,
      result.body.summary.checked
    );

    const byId = new Map<string, any>(result.body.equipment.map((item: any) => [item.id, item]));
    assert.equal((byId.get(reachable.equipment.id) as any).observation.status, 'reachable');
    assert.equal((byId.get(unreachable.equipment.id) as any).observation.status, 'unreachable');
    assert.equal(byId.has(disabled.equipment.id), false);
  });

  it('audits registration and polls without storing secrets', async () => {
    const admin = await adminAgent();
    const created = await newEquipment(admin, { name: 'Audit Switch' });
    await admin.post(`/api/infrastructure/equipment/${created.equipment.id}/poll`);

    const registered = db
      .prepare("SELECT metadata FROM audit_logs WHERE eventType = 'EQUIPMENT_REGISTERED' LIMIT 1")
      .get() as { metadata: string } | undefined;
    assert.ok(registered);
    assert.equal(JSON.parse(registered!.metadata).type, 'switch');

    const polled = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'EQUIPMENT_POLL_COMPLETED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${created.equipment.id}%`) as { metadata: string } | undefined;
    assert.ok(polled);
    const metadata = JSON.parse(polled!.metadata);
    assert.equal(metadata.scope, 'one');
    assert.equal(metadata.source, 'mock');

    const serialized = JSON.stringify([registered, polled]);
    assert.equal(serialized.includes('community'), false);
    assert.equal(serialized.includes('credential'), false);
    assert.equal(serialized.includes('password'), false);
  });

  it('keeps monitoring failures isolated from examination access', async () => {
    const admin = await adminAgent();
    const broken = await newEquipment(admin, { name: 'Failure Isolation', managementHost: 'offline-isolated.lab.test' });
    const polled = await admin.post(`/api/infrastructure/equipment/${broken.equipment.id}/poll`);
    assert.equal(polled.status, 200);
    assert.equal(polled.body.equipment.observation.status, 'unreachable');

    const teacher = await seedUser({ role: 'teacher' });
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);
    const student = await seedUser();
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(uuid(), examId, student.id, teacher.id);
    seedSession(student.id, examId);
    const studentLogin = await loginAgent(app, student.rollNo, student.password);

    const exam = await studentLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(exam.status, 200);
    assert.deepEqual(exam.body.questions, [], 'students never receive the question bank');
  });

  it('refuses the mock monitoring adapter in production', () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'production',
          JWT_SECRET: 'a'.repeat(40),
          ALLOWED_ORIGINS: 'https://proctify.example.edu',
          LAB_SUBNET_CIDRS: '10.20.0.0/16',
          EQUIPMENT_MONITOR_ADAPTER: 'mock',
        }),
      /EQUIPMENT_MONITOR_ADAPTER/
    );

    const tcp = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      ALLOWED_ORIGINS: 'https://proctify.example.edu',
      LAB_SUBNET_CIDRS: '10.20.0.0/16',
    });
    assert.equal(tcp.equipmentMonitorAdapter, 'tcp');
  });
});
