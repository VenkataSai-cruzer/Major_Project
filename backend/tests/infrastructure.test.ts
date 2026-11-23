import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config/env';
import { loginAgent, seedUser } from './helpers';

const app = createApp();

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

let firstProfileId = '';
let secondProfileId = '';

describe('Infrastructure network profiles', () => {
  it('rejects unauthenticated requests', async () => {
    const res = await request(app).get('/api/infrastructure/network/profiles');
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'AUTH_REQUIRED');
  });

  it('rejects student and teacher access', async () => {
    const student = await seedUser();
    const { agent: studentAgent } = await loginAgent(app, student.rollNo, student.password);
    const studentRes = await studentAgent.get('/api/infrastructure/network/profiles');
    assert.equal(studentRes.status, 403);
    assert.equal(studentRes.body.code, 'FORBIDDEN');

    const teacher = await seedUser({ role: 'teacher' });
    const { agent: teacherAgent } = await loginAgent(app, teacher.rollNo, teacher.password);
    const teacherRes = await teacherAgent.get('/api/infrastructure/network/profiles');
    assert.equal(teacherRes.status, 403);
    assert.equal(teacherRes.body.code, 'FORBIDDEN');
  });

  it('starts from the environment boundary when no profile is active', async () => {
    const agent = await adminAgent();
    const res = await agent.get('/api/infrastructure/network/policy');

    assert.equal(res.status, 200);
    assert.equal(res.body.effective.source, 'environment');
    assert.deepEqual(res.body.effective.cidrs, ['10.20.0.0/16']);
    assert.deepEqual(res.body.boundary, ['10.20.0.0/16']);
  });

  it('rejects invalid and out-of-boundary CIDRs', async () => {
    const agent = await adminAgent();

    const invalid = await agent
      .post('/api/infrastructure/network/profiles')
      .send({ name: 'Invalid Lab', cidrs: '10.20.5.0/99' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'VALIDATION_ERROR');

    const outside = await agent
      .post('/api/infrastructure/network/profiles')
      .send({ name: 'Outside Lab', cidrs: '10.99.0.0/24' });
    assert.equal(outside.status, 400);
    assert.equal(outside.body.code, 'OUTSIDE_BOUNDARY');
  });

  it('creates a profile inside the boundary as inactive', async () => {
    const agent = await adminAgent();
    const res = await agent
      .post('/api/infrastructure/network/profiles')
      .send({ name: 'Main Lab', description: 'Primary examination lab', cidrs: '10.20.5.0/24' });

    assert.equal(res.status, 201);
    assert.equal(res.body.profile.isActive, false);
    assert.deepEqual(res.body.profile.cidrs, ['10.20.5.0/24']);
    firstProfileId = res.body.profile.id;
  });

  it('activates a profile and exposes it as the effective policy', async () => {
    const agent = await adminAgent();
    const res = await agent.post(`/api/infrastructure/network/profiles/${firstProfileId}/activate`);

    assert.equal(res.status, 200);
    assert.equal(res.body.profile.isActive, true);
    assert.equal(res.body.previousProfileId, null);

    const policy = await agent.get('/api/infrastructure/network/policy');
    assert.equal(policy.body.effective.source, 'profile');
    assert.deepEqual(policy.body.effective.cidrs, ['10.20.5.0/24']);
    assert.equal(policy.body.effective.profileId, firstProfileId);
  });

  it('refuses to edit the active profile', async () => {
    const agent = await adminAgent();
    const res = await agent
      .patch(`/api/infrastructure/network/profiles/${firstProfileId}`)
      .send({ name: 'Main Lab', cidrs: '10.20.6.0/24' });

    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'PROFILE_ACTIVE');
  });

  it('activates a second profile and records the previous one', async () => {
    const agent = await adminAgent();
    const created = await agent
      .post('/api/infrastructure/network/profiles')
      .send({ name: 'Backup Lab', cidrs: '10.20.6.0/24' });
    assert.equal(created.status, 201);
    secondProfileId = created.body.profile.id;

    const activated = await agent.post(`/api/infrastructure/network/profiles/${secondProfileId}/activate`);
    assert.equal(activated.status, 200);
    assert.equal(activated.body.previousProfileId, firstProfileId);

    const policy = await agent.get('/api/infrastructure/network/policy');
    assert.deepEqual(policy.body.effective.cidrs, ['10.20.6.0/24']);
  });

  it('rolls back to the previous profile', async () => {
    const agent = await adminAgent();
    const res = await agent.post('/api/infrastructure/network/rollback');

    assert.equal(res.status, 200);
    assert.equal(res.body.profile.id, firstProfileId);
    assert.equal(res.body.profile.isActive, true);

    const policy = await agent.get('/api/infrastructure/network/policy');
    assert.deepEqual(policy.body.effective.cidrs, ['10.20.5.0/24']);
  });

  it('reports observed interfaces separately from configured policy', async () => {
    const agent = await adminAgent();
    const res = await agent.get('/api/infrastructure/network/diagnostics');

    assert.equal(res.status, 200);
    assert.deepEqual(res.body.configured.environmentBoundary, ['10.20.0.0/16']);
    assert.ok(Array.isArray(res.body.observed));
    assert.match(res.body.note, /operating-system/);
    assert.match(res.body.note, /router/i);
  });

  it('records privileged profile changes in the audit log', async () => {
    const agent = await adminAgent();

    const activated = await agent.get('/api/admin/audit-logs?eventType=INFRA_NETWORK_PROFILE_ACTIVATED');
    assert.equal(activated.status, 200);
    assert.ok(activated.body.total >= 1);

    const created = await agent.get('/api/admin/audit-logs?eventType=INFRA_NETWORK_PROFILE_CREATED');
    assert.ok(created.body.total >= 2);

    const rolledBack = await agent.get('/api/admin/audit-logs?eventType=INFRA_NETWORK_PROFILE_ROLLED_BACK');
    assert.ok(rolledBack.body.total >= 1);
  });

  it('still refuses production startup without LAB_SUBNET_CIDRS', () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'production',
          JWT_SECRET: 'a'.repeat(40),
          ALLOWED_ORIGINS: 'https://proctify.example.edu',
        }),
      /LAB_SUBNET_CIDRS/
    );
  });
});
