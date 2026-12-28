import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config/env';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

let cctvCounter = 0;

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

async function newDevice(admin: any, overrides: Record<string, unknown> = {}) {
  cctvCounter += 1;
  const res = await admin.post('/api/infrastructure/cctv').send({
    name: `Lab Camera ${cctvCounter}`,
    type: 'camera',
    vendor: 'Generic',
    model: 'Cam A',
    managementHost: `cctv-${cctvCounter}.lab.test`,
    managementPort: 554,
    labRoom: 'Lab A',
    cameraLocation: 'Front corner',
    protocol: 'rtsp, onvif',
    capabilities: 'ptz',
    ...overrides,
  });
  return { res, device: res.body.device };
}

describe('CCTV and NVR inventory', () => {
  it('restricts CCTV management to administrators', async () => {
    assert.equal((await request(app).get('/api/infrastructure/cctv')).status, 401);

    const student = await seedUser();
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentLogin.agent.get('/api/infrastructure/cctv')).status, 403);
    assert.equal((await studentLogin.agent.post('/api/infrastructure/cctv').send({ name: 'Nope' })).status, 403);
    assert.equal((await studentLogin.agent.post('/api/infrastructure/cctv/anything/poll')).status, 403);
    assert.equal(
      (await studentLogin.agent.patch('/api/infrastructure/cctv/anything').send({ monitoringEnabled: false })).status,
      403
    );

    const teacher = await seedUser({ role: 'teacher' });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    assert.equal((await teacherLogin.agent.get('/api/infrastructure/cctv')).status, 403);
    assert.equal((await teacherLogin.agent.post('/api/infrastructure/cctv/poll')).status, 403);
  });

  it('registers devices with configured and observation fields kept separate', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, {
      name: 'Entrance NVR',
      type: 'nvr',
      labRoom: 'Lab A',
      cameraLocation: 'Server rack',
      protocol: 'onvif',
      capabilities: 'recording-status',
    });

    assert.equal(created.res.status, 201);
    assert.equal(created.device.name, 'Entrance NVR');
    assert.equal(created.device.type, 'nvr');
    assert.equal(created.device.cameraLocation, 'Server rack');
    assert.equal(created.device.protocol, 'onvif');
    assert.equal(created.device.capabilities, 'recording-status');
    assert.equal(created.device.monitoringEnabled, true);
    assert.equal(created.device.observation.status, 'unknown');
    assert.equal(created.device.observation.lastCheckedAt, null);
    assert.equal(created.device.observation.lastSuccessAt, null);
    assert.equal(created.device.observation.source, null);
    assert.match(created.device.observation.note, /No connectivity check/);

    const serialized = JSON.stringify(created.res.body);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('secret'), false);
    assert.equal(serialized.includes('token'), false);
    assert.equal(serialized.includes('credential'), false);
    assert.equal(serialized.includes('rtsp://'), false);
  });

  it('validates device fields, rejects secrets/URLs in capability fields, and rejects duplicates', async () => {
    const admin = await adminAgent();

    assert.equal((await newDevice(admin, { type: 'sensor' })).res.status, 400);
    assert.equal((await newDevice(admin, { managementHost: 'rtsp://10.20.10.5/stream' })).res.status, 400);
    assert.equal((await newDevice(admin, { managementHost: 'not a hostname' })).res.status, 400);
    assert.equal((await newDevice(admin, { managementPort: 70000 })).res.status, 400);
    assert.equal((await newDevice(admin, { name: '' })).res.status, 400);
    assert.equal((await newDevice(admin, { monitoringEnabled: 'yes' })).res.status, 400);

    assert.equal((await newDevice(admin, { protocol: 'rtsp://user:pass@10.20.10.5:554' })).res.status, 400);
    assert.equal((await newDevice(admin, { capabilities: 'password=secret123' })).res.status, 400);
    assert.equal((await newDevice(admin, { capabilities: 'token=abc' })).res.status, 400);

    const first = await newDevice(admin, { managementHost: '10.20.10.9', managementPort: 554 });
    assert.equal(first.res.status, 201);
    const duplicate = await newDevice(admin, { managementHost: '10.20.10.9', managementPort: 554 });
    assert.equal(duplicate.res.status, 409);
    assert.equal(duplicate.res.body.code, 'DUPLICATE_DEVICE');
  });

  it('records a successful mock connectivity check', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { name: 'Reachable Camera' });

    const polled = await admin.post(`/api/infrastructure/cctv/${created.device.id}/poll`);
    assert.equal(polled.status, 200);

    const observation = polled.body.device.observation;
    assert.equal(observation.status, 'reachable');
    assert.equal(observation.source, 'mock');
    assert.equal(observation.mock, true);
    assert.ok(observation.lastCheckedAt);
    assert.ok(observation.lastSuccessAt);
    assert.ok(observation.latencyMs >= 0);
    assert.match(observation.note, /MOCK RESULT/);
    assert.match(observation.note, /Connectivity does not verify video quality or successful recording/);

    const row = db
      .prepare('SELECT observedStatus, lastProbeSource FROM cctv_devices WHERE id = ?')
      .get(created.device.id) as { observedStatus: string; lastProbeSource: string };
    assert.equal(row.observedStatus, 'reachable');
    assert.equal(row.lastProbeSource, 'mock');
  });

  it('records unavailable devices without failing the request', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { managementHost: 'offline-camera.lab.test' });

    const polled = await admin.post(`/api/infrastructure/cctv/${created.device.id}/poll`);
    assert.equal(polled.status, 200);
    assert.equal(polled.body.device.observation.status, 'unreachable');
    assert.equal(polled.body.device.observation.errorCode, 'CONNECTION_REFUSED');
    assert.equal(polled.body.device.observation.lastSuccessAt, null);
  });

  it('applies the probe timeout to slow or unresponsive devices', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { managementHost: 'timeout-nvr.lab.test', type: 'nvr' });

    const startedAt = Date.now();
    const polled = await admin.post(`/api/infrastructure/cctv/${created.device.id}/poll`);
    const elapsed = Date.now() - startedAt;

    assert.equal(polled.status, 200);
    assert.equal(polled.body.device.observation.status, 'unreachable');
    assert.equal(polled.body.device.observation.errorCode, 'TIMEOUT');
    assert.ok(elapsed >= 200, `expected the configured timeout to be applied, elapsed ${elapsed}ms`);
  });

  it('supports editing and disabling monitoring', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { name: 'Editable DVR', type: 'dvr' });

    const updated = await admin.patch(`/api/infrastructure/cctv/${created.device.id}`).send({
      name: 'Renamed DVR',
      vendor: 'Acme',
      labRoom: 'Lab C',
      cameraLocation: 'Rear wall',
      protocol: 'tcp',
      monitoringEnabled: false,
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.device.name, 'Renamed DVR');
    assert.equal(updated.body.device.cameraLocation, 'Rear wall');
    assert.equal(updated.body.device.monitoringEnabled, false);
    assert.match(updated.body.device.observation.note, /disabled/);

    const poll = await admin.post(`/api/infrastructure/cctv/${created.device.id}/poll`);
    assert.equal(poll.status, 409);
    assert.equal(poll.body.code, 'MONITORING_DISABLED');

    const audit = db
      .prepare("SELECT metadata FROM audit_logs WHERE eventType = 'CCTV_UPDATED' LIMIT 1")
      .get() as { metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(JSON.parse(audit!.metadata).monitoringEnabled, false);
  });

  it('polls all enabled devices and excludes disabled entries', async () => {
    const admin = await adminAgent();
    const reachable = await newDevice(admin, { name: 'Bulk Reachable' });
    const unreachable = await newDevice(admin, { name: 'Bulk Offline', managementHost: 'offline-bulk-cctv.lab.test' });
    const disabled = await newDevice(admin, { name: 'Bulk Disabled' });
    await admin.patch(`/api/infrastructure/cctv/${disabled.device.id}`).send({ monitoringEnabled: false });

    const result = await admin.post('/api/infrastructure/cctv/poll');
    assert.equal(result.status, 200);
    assert.equal(result.body.summary.checked, result.body.devices.length);
    assert.equal(result.body.summary.reachable + result.body.summary.unreachable, result.body.summary.checked);

    const byId = new Map<string, any>(result.body.devices.map((item: any) => [item.id, item]));
    assert.equal((byId.get(reachable.device.id) as any).observation.status, 'reachable');
    assert.equal((byId.get(unreachable.device.id) as any).observation.status, 'unreachable');
    assert.equal(byId.has(disabled.device.id), false);
  });

  it('audits registration and polls without storing secrets', async () => {
    const admin = await adminAgent();
    const created = await newDevice(admin, { name: 'Audit Camera' });
    await admin.post(`/api/infrastructure/cctv/${created.device.id}/poll`);

    const registered = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'CCTV_REGISTERED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${created.device.id}%`) as { metadata: string } | undefined;
    assert.ok(registered);
    assert.equal(JSON.parse(registered!.metadata).type, 'camera');

    const polled = db
      .prepare(
        "SELECT metadata FROM audit_logs WHERE eventType = 'CCTV_POLL_COMPLETED' AND metadata LIKE ? LIMIT 1"
      )
      .get(`%${created.device.id}%`) as { metadata: string } | undefined;
    assert.ok(polled);
    const metadata = JSON.parse(polled!.metadata);
    assert.equal(metadata.scope, 'one');
    assert.equal(metadata.source, 'mock');

    const serialized = JSON.stringify([registered, polled, created.res.body]);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('secret'), false);
    assert.equal(serialized.includes('token'), false);
    assert.equal(serialized.includes('credential'), false);
    assert.equal(serialized.includes('rtsp://user'), false);
  });

  it('keeps CCTV monitoring failures isolated from examination access', async () => {
    const admin = await adminAgent();
    const broken = await newDevice(admin, { name: 'Failure Isolation', managementHost: 'offline-isolated-cctv.lab.test' });
    const polled = await admin.post(`/api/infrastructure/cctv/${broken.device.id}/poll`);
    assert.equal(polled.status, 200);
    assert.equal(polled.body.device.observation.status, 'unreachable');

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

  it('refuses the mock CCTV monitoring adapter in production', () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'production',
          JWT_SECRET: 'a'.repeat(40),
          ALLOWED_ORIGINS: 'https://proctify.example.edu',
          LAB_SUBNET_CIDRS: '10.20.0.0/16',
          CCTV_MONITOR_ADAPTER: 'mock',
        }),
      /CCTV_MONITOR_ADAPTER/
    );

    const tcp = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      ALLOWED_ORIGINS: 'https://proctify.example.edu',
      LAB_SUBNET_CIDRS: '10.20.0.0/16',
    });
    assert.equal(tcp.cctvMonitorAdapter, 'tcp');
  });
});
