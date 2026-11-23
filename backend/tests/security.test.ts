import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { createOriginGuard } from '../src/app';
import { loadConfig } from '../src/config/env';
import { createApp } from '../src/app';
import { sanitizeMetadata } from '../src/services/audit';
import { loginAgent, seedUser, setCookies } from './helpers';

const ALLOWED = 'https://proctify.example.edu';

/** A minimal app that only applies the production Origin guard. */
function guardedApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(createOriginGuard(true, [ALLOWED]));
  app.post('/api/mutate', (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/api/read', (_req, res) => {
    res.json({ ok: true });
  });
  return app;
}

describe('CSRF / Origin protection', () => {
  it('rejects state-changing requests from an unauthorized origin', async () => {
    const app = guardedApp();
    const res = await request(app)
      .post('/api/mutate')
      .set('Origin', 'https://attacker.example.com')
      .send({ value: 1 });

    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'ORIGIN_NOT_ALLOWED');
  });

  it('accepts state-changing requests from an allowed origin', async () => {
    const app = guardedApp();
    const res = await request(app)
      .post('/api/mutate')
      .set('Origin', ALLOWED)
      .send({ value: 1 });

    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
  });

  it('does not block safe methods (GET/HEAD/OPTIONS)', async () => {
    const app = guardedApp();
    const res = await request(app).get('/api/read').set('Origin', 'https://attacker.example.com');
    assert.equal(res.status, 200);

    const preflight = await request(app).options('/api/mutate').set('Origin', 'https://attacker.example.com');
    assert.ok(preflight.status < 400);
  });

  it('permits state-changing requests without an Origin header (same-origin / API clients)', async () => {
    const app = guardedApp();
    const res = await request(app).post('/api/mutate').send({ value: 1 });
    assert.equal(res.status, 200);
  });

  it('rejects DELETE and PATCH from an unauthorized origin', async () => {
    const app = express();
    app.use(express.json());
    app.use(createOriginGuard(true, [ALLOWED]));
    app.delete('/api/mutate', (_req, res) => res.json({ ok: true }));
    app.patch('/api/mutate', (_req, res) => res.json({ ok: true }));

    const del = await request(app).delete('/api/mutate').set('Origin', 'https://attacker.example.com');
    const patch = await request(app).patch('/api/mutate').set('Origin', 'https://attacker.example.com');
    assert.equal(del.status, 403);
    assert.equal(del.body.code, 'ORIGIN_NOT_ALLOWED');
    assert.equal(patch.status, 403);
    assert.equal(patch.body.code, 'ORIGIN_NOT_ALLOWED');
  });

  it('uses SameSite=Lax and HttpOnly cookies so cross-site submissions do not carry credentials', async () => {
    const app = createApp();
    const student = await seedUser();
    const { res } = await loginAgent(app, student.rollNo, student.password);

    const cookies = setCookies(res);
    const access = cookies.find((cookie) => cookie.startsWith('proctify_at='));
    const refresh = cookies.find((cookie) => cookie.startsWith('proctify_rt='));

    assert.ok(access && refresh);
    for (const cookie of [access!, refresh!]) {
      assert.match(cookie, /HttpOnly/i);
      assert.match(cookie, /SameSite=Lax/i);
    }
  });

  it('strips nested credential fields from audit metadata at every depth', () => {
    const cleaned = sanitizeMetadata({
      action: 'login',
      password: 'PlaintextPass1!',
      accessToken: 'jwt-value',
      authorization: 'Bearer abc',
      cookie: 'proctify_at=abc',
      nested: {
        depth: 1,
        refreshToken: 'refresh-value',
        passwordHash: '$2a$12$hash',
        deeper: {
          depth: 2,
          activationToken: 'activate-me',
          reset_token: 'reset-me',
          email: 'user@test.edu',
        },
      },
      list: [{ password: 'x' }, 'safe'],
    });

    const serialized = JSON.stringify(cleaned).toLowerCase();
    for (const forbidden of ['plaintextpass1', 'jwt-value', 'bearer abc', 'proctify_at=abc', 'refresh-value', '$2a$12$hash', 'activate-me', 'reset-me']) {
      assert.equal(serialized.includes(forbidden), false, `metadata leaked ${forbidden}`);
    }
    assert.equal((cleaned.nested as any).deeper.email, 'user@test.edu');
  });

  it('never returns password hashes or token versions from candidate APIs', async () => {
    const app = createApp();
    const admin = await seedUser({ role: 'admin' });
    const { agent } = await loginAgent(app, admin.rollNo);

    await seedUser({ rollNo: 'SAFE01' });

    const list = await agent.get('/api/admin/candidates');
    assert.equal(list.status, 200);
    for (const candidate of list.body.candidates) {
      assert.equal(candidate.passwordHash, undefined);
      assert.equal(candidate.tokenVersion, undefined);
    }

    const created = await agent.post('/api/admin/candidates').send({
      role: 'student',
      name: 'Safe Response',
      rollNo: 'SAFE02',
      email: 'safe@test.edu',
      password: 'SafePassw0rd1!',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.candidate.passwordHash, undefined);
    assert.equal(created.body.candidate.tokenVersion, undefined);
  });

  it('enables Secure cookies and requires allowed origins in production configuration', () => {
    const safe = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      ALLOWED_ORIGINS: ALLOWED,
      LAB_SUBNET_CIDRS: '10.0.0.0/16',
    });
    assert.equal(safe.cookieSecure, true);
    assert.deepEqual(safe.allowedOrigins, [ALLOWED]);
  });
});
