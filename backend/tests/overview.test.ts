import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { db, loginAgent, seedUser } from './helpers';

const app = createApp();

let sequence = 0;

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

function nextSuffix(): string {
  sequence += 1;
  return String(sequence);
}

describe('Unified infrastructure overview', () => {
  it('restricts the overview to administrators', async () => {
    assert.equal((await request(app).get('/api/infrastructure/overview')).status, 401);

    const student = await seedUser();
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentLogin.agent.get('/api/infrastructure/overview')).status, 403);

    const teacher = await seedUser({ role: 'teacher' });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    assert.equal((await teacherLogin.agent.get('/api/infrastructure/overview')).status, 403);
  });

  it('returns every infrastructure section with consistent status counts', async () => {
    const admin = await adminAgent();
    const res = await admin.get('/api/infrastructure/overview');

    assert.equal(res.status, 200);
    const overview = res.body.overview;

    for (const section of ['network', 'labDevices', 'equipment', 'cctv', 'server', 'audit']) {
      assert.ok(overview[section], `missing section ${section}`);
      assert.ok(
        ['healthy', 'warning', 'critical', 'unavailable'].includes(overview[section].status),
        `invalid status for ${section}`
      );
      assert.equal(typeof overview[section].href, 'string');
    }

    assert.equal(overview.checks.length, 6);
    assert.ok(Array.isArray(overview.issues));
    // Empty inventory and audit sections must surface as issues, not be hidden.
    assert.equal(overview.issues.length >= 3, true);
    assert.equal(
      overview.issues.every((issue: { status: string }) => issue.status !== 'healthy'),
      true
    );
    assert.equal(
      overview.overall.counts.healthy +
        overview.overall.counts.warning +
        overview.overall.counts.critical +
        overview.overall.counts.unavailable,
      6
    );

    // Test environment boundary is 10.20.0.0/16 and no profile is active.
    assert.deepEqual(overview.network.boundary, ['10.20.0.0/16']);
    assert.equal(overview.network.enforced, true);
    assert.equal(overview.network.policySource, 'environment');
    assert.equal(overview.network.status, 'healthy');
    assert.equal(overview.network.activeProfile, null);

    assert.ok(overview.server.uptimeSeconds >= 0);
    assert.equal(overview.server.databaseLatencyMs !== null, true);

    // Empty inventory is reported as unavailable, never as healthy.
    assert.equal(overview.labDevices.total, 0);
    assert.equal(overview.labDevices.status, 'unavailable');
    assert.equal(overview.equipment.total, 0);
    assert.equal(overview.equipment.status, 'unavailable');
    assert.equal(overview.cctv.total, 0);
    assert.equal(overview.cctv.status, 'unavailable');
    assert.equal(overview.audit.recent.length, 0);
    assert.equal(overview.audit.status, 'unavailable');
  });

  it('reflects device inventory state without exposing credentials', async () => {
    const admin = await adminAgent();
    const suffix = nextSuffix();
    const credential = 'overview-test-credential-'.padEnd(40, 'x');

    const created = await admin.post('/api/infrastructure/devices').send({
      deviceId: `OVERVIEW-PC-${suffix}`,
      name: `Overview PC ${suffix}`,
      labRoom: 'Lab A',
      credential,
    });
    assert.equal(created.status, 201);

    const pending = await admin.get('/api/infrastructure/overview');
    assert.equal(pending.body.overview.labDevices.pending >= 1, true);
    assert.equal(pending.body.overview.labDevices.approved, 0);
    assert.equal(pending.body.overview.labDevices.status, 'warning');

    await admin.post(`/api/infrastructure/devices/${created.body.device.id}/approve`);

    const approved = await admin.get('/api/infrastructure/overview');
    assert.equal(approved.body.overview.labDevices.approved >= 1, true);
    assert.equal(approved.body.overview.labDevices.pending, 0);
    assert.equal(approved.body.overview.labDevices.awaitingHeartbeat >= 1, true);
    assert.equal(approved.body.overview.labDevices.online, 0);
    assert.equal(approved.body.overview.labDevices.offline >= 1, true);
    assert.equal(approved.body.overview.labDevices.status, 'warning');
    assert.equal(approved.body.overview.labDevices.onlineWindowMinutes, 5);

    const serialized = JSON.stringify(approved.body);
    assert.equal(serialized.includes(credential), false);
    assert.equal(serialized.includes('credentialHash'), false);
    assert.equal(serialized.includes('credentialVersion'), false);
    assert.equal(serialized.includes('password'), false);
  });

  it('aggregates equipment and CCTV observations from their own services', async () => {
    const admin = await adminAgent();
    const suffix = nextSuffix();

    const equipment = await admin.post('/api/infrastructure/equipment').send({
      name: `Overview Switch ${suffix}`,
      type: 'switch',
      managementHost: `overview-switch-${suffix}.lab.test`,
      managementPort: 161,
    });
    assert.equal(equipment.status, 201);
    await admin.post(`/api/infrastructure/equipment/${equipment.body.equipment.id}/poll`);

    const camera = await admin.post('/api/infrastructure/cctv').send({
      name: `Overview Camera ${suffix}`,
      type: 'camera',
      managementHost: `overview-camera-${suffix}.lab.test`,
      managementPort: 554,
    });
    assert.equal(camera.status, 201);
    await admin.post(`/api/infrastructure/cctv/${camera.body.device.id}/poll`);

    const res = await admin.get('/api/infrastructure/overview');
    const overview = res.body.overview;

    assert.equal(overview.equipment.total >= 1, true);
    assert.equal(overview.equipment.reachable >= 1, true);
    assert.equal(overview.equipment.unknown, 0);
    assert.ok(overview.equipment.lastCheckedAt);

    assert.equal(overview.cctv.total >= 1, true);
    assert.equal(overview.cctv.cameras >= 1, true);
    assert.equal(overview.cctv.reachable >= 1, true);
    assert.ok(overview.cctv.lastCheckedAt);

    // Values match the dedicated inventory endpoint, proving this is an
    // aggregation of Phase 2E/2F data rather than a separate monitor.
    const equipmentList = await admin.get('/api/infrastructure/equipment');
    assert.equal(overview.equipment.total, equipmentList.body.equipment.length);

    const cctvList = await admin.get('/api/infrastructure/cctv');
    assert.equal(overview.cctv.total, cctvList.body.devices.length);
  });

  it('surfaces recent infrastructure audit events without secrets', async () => {
    const admin = await adminAgent();
    const suffix = nextSuffix();

    await admin.post('/api/infrastructure/equipment').send({
      name: `Audited Router ${suffix}`,
      type: 'router',
      managementHost: `audited-router-${suffix}.lab.test`,
      managementPort: 161,
    });

    const res = await admin.get('/api/infrastructure/overview');
    const recent = res.body.overview.audit.recent as Array<{
      eventType: string;
      resource: string | null;
      resourceType: string;
      outcome: string;
      createdAt: string;
      metadata: Record<string, unknown>;
    }>;

    assert.equal(res.body.overview.audit.status, 'healthy');
    assert.ok(recent.length > 0);
    assert.equal(recent.some((event) => event.eventType === 'EQUIPMENT_REGISTERED'), true);

    const registered = recent.find((event) => event.eventType === 'EQUIPMENT_REGISTERED');
    assert.ok(registered);
    assert.equal(registered!.resourceType, 'equipment');
    assert.equal(typeof registered!.resource, 'string');
    assert.equal(registered!.outcome, 'success');
    assert.ok(registered!.createdAt);

    const serialized = JSON.stringify(recent);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('credential'), false);
    assert.equal(serialized.includes('token'), false);
    assert.equal(serialized.includes('secret'), false);
  });

  it('sanitizes infrastructure audit metadata before it reaches the dashboard', async () => {
    const admin = await adminAgent();

    // Simulate a record written with a secret-like key; the read model must strip it.
    db.prepare(
      `INSERT INTO audit_logs (id, eventType, actorId, actorRole, targetUserId, ip, userAgent, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'overview-sanitize-audit-row',
      'CCTV_UPDATED',
      null,
      'admin',
      null,
      null,
      null,
      JSON.stringify({
        deviceId: 'SANITIZE-CAM',
        name: 'Sanitize Camera',
        password: 'hunter2-not-for-client',
        credential: 'device-credential-value',
        token: 'internal-token',
      })
    );

    const res = await admin.get('/api/infrastructure/overview');
    assert.equal(res.status, 200);

    const event = res.body.overview.audit.recent.find(
      (entry: { id: string }) => entry.id === 'overview-sanitize-audit-row'
    );
    assert.ok(event);
    assert.equal(event.resource, 'SANITIZE-CAM');
    assert.equal(event.metadata.password, undefined);
    assert.equal(event.metadata.credential, undefined);
    assert.equal(event.metadata.token, undefined);

    const serialized = JSON.stringify(event);
    assert.equal(serialized.includes('hunter2-not-for-client'), false);
    assert.equal(serialized.includes('device-credential-value'), false);
    assert.equal(serialized.includes('internal-token'), false);
  });

  it('keeps the overview read-only', async () => {
    const admin = await adminAgent();
    assert.equal((await admin.post('/api/infrastructure/overview')).status, 404);
    assert.equal((await admin.patch('/api/infrastructure/overview')).status, 404);
    assert.equal((await admin.delete('/api/infrastructure/overview')).status, 404);
  });
});
