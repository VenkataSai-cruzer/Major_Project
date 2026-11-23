import './setup';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import { config, loadConfig } from '../src/config/env';
import { createSession } from '../src/services/tokens';
import { resetAllRateLimits } from '../src/middleware/rateLimit';
import { DEFAULT_PASSWORD, getCookie, loginAgent, seedUser, setCookies } from './helpers';

const app = createApp();

beforeEach(() => {
  resetAllRateLimits();
});

describe('Authentication', () => {
  it('authenticates valid credentials and sets HttpOnly session cookies', async () => {
    const student = await seedUser();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.user.role, 'student');
    assert.equal(res.body.user.id, student.id);
    // No credential material is returned in the JSON body.
    assert.equal(res.body.token, undefined);
    assert.equal(res.body.user.passwordHash, undefined);
    assert.equal(res.body.user.tokenVersion, undefined);

    const cookies = setCookies(res);
    const access = cookies.find((cookie) => cookie.startsWith('proctify_at='));
    const refresh = cookies.find((cookie) => cookie.startsWith('proctify_rt='));
    assert.ok(access, 'access cookie issued');
    assert.ok(refresh, 'refresh cookie issued');
    assert.match(access!, /HttpOnly/i);
    assert.match(access!, /SameSite=Lax/i);
    assert.match(refresh!, /HttpOnly/i);
    assert.match(refresh!, /Path=\/api\/auth/i);
  });

  it('rejects invalid credentials without revealing which factor failed', async () => {
    const student = await seedUser();

    const wrongPassword = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: 'WrongPassword123' });
    const unknownUser = await request(app)
      .post('/api/auth/login')
      .send({ identifier: 'NO-SUCH-USER', password: student.password });

    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownUser.status, 401);
    assert.equal(wrongPassword.body.error, unknownUser.body.error);
    assert.equal(wrongPassword.body.code, 'INVALID_CREDENTIALS');
  });

  it('blocks suspended and pending accounts from authenticating', async () => {
    const password = DEFAULT_PASSWORD;
    const suspended = await seedUser({ status: 'suspended', password });
    const pending = await seedUser({ status: 'pending', password });

    const suspendedRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: suspended.rollNo, password });
    const pendingRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: pending.rollNo, password });

    assert.equal(suspendedRes.status, 403);
    assert.equal(suspendedRes.body.status, 'suspended');
    assert.equal(pendingRes.status, 403);
    assert.equal(pendingRes.body.status, 'pending');
  });

  it('rejects expired access tokens', async () => {
    const student = await seedUser();
    const { sessionId } = createSession(student.id);
    const expired = jwt.sign(
      { role: 'student', tv: 0, sid: sessionId },
      config.jwtSecret,
      {
        subject: student.id,
        expiresIn: -30,
        issuer: config.jwtIssuer,
        audience: config.jwtAudience,
        algorithm: 'HS256',
      }
    );

    const res = await request(app).get('/api/auth/me').set('Cookie', `proctify_at=${expired}`);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'TOKEN_INVALID');
  });

  it('rejects tokens with an invalid signature, issuer or audience', async () => {
    const student = await seedUser();
    const { sessionId } = createSession(student.id);

    const sign = (key: string, issuer: string, audience: string) =>
      jwt.sign({ role: 'student', tv: 0, sid: sessionId }, key, {
        subject: student.id,
        expiresIn: 600,
        issuer,
        audience,
        algorithm: 'HS256',
      });

    const badSignature = sign(`${config.jwtSecret}-tampered`, config.jwtIssuer, config.jwtAudience);
    const badIssuer = sign(config.jwtSecret, 'someone-else', config.jwtAudience);
    const badAudience = sign(config.jwtSecret, config.jwtIssuer, 'another-app');

    for (const token of [badSignature, badIssuer, badAudience]) {
      const res = await request(app).get('/api/auth/me').set('Cookie', `proctify_at=${token}`);
      assert.equal(res.status, 401);
    }
  });

  it('revokes the server-side session on logout', async () => {
    const student = await seedUser();
    const { res: loginRes } = await loginAgent(app, student.rollNo, student.password);
    const serverCookie = setCookies(loginRes)
      .map((cookie) => cookie.split(';')[0])
      .join('; ');

    const before = await request(app).get('/api/auth/me').set('Cookie', serverCookie);
    assert.equal(before.status, 200);

    await request(app).post('/api/auth/logout').set('Cookie', serverCookie).expect(200);

    const after = await request(app).get('/api/auth/me').set('Cookie', serverCookie);
    assert.equal(after.status, 401);
    assert.equal(after.body.code, 'SESSION_INVALIDATED');
  });

  it('rotates refresh tokens and refuses reuse of the old one', async () => {
    const student = await seedUser();
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password });
    const firstRefresh = getCookie(loginRes, 'proctify_rt');
    assert.ok(firstRefresh);

    const refreshed = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `proctify_rt=${firstRefresh}`);
    assert.equal(refreshed.status, 200);
    const secondRefresh = getCookie(refreshed, 'proctify_rt');
    assert.ok(secondRefresh);
    assert.notEqual(secondRefresh, firstRefresh);

    const reuse = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', `proctify_rt=${firstRefresh}`);
    assert.equal(reuse.status, 401);
  });

  it('throttles repeated failed login attempts', async () => {
    const student = await seedUser();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ identifier: student.rollNo, password: 'WrongPassword123' });
      assert.equal(res.status, 401);
    }

    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: student.password });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'RATE_LIMITED');
    assert.ok(Number(blocked.headers['retry-after']) > 0);
  });

  it('enforces the password policy at registration', async () => {
    const rollNo = 'CS21B001';

    const containsRoll = await request(app).post('/api/auth/register').send({
      name: 'Policy Tester',
      rollNo,
      email: 'policy@test.edu',
      password: `xx${rollNo}xx1`,
    });
    assert.equal(containsRoll.status, 400);
    assert.equal(containsRoll.body.code, 'WEAK_PASSWORD');

    const common = await request(app).post('/api/auth/register').send({
      name: 'Policy Tester',
      rollNo,
      email: 'policy@test.edu',
      password: 'password123',
    });
    assert.equal(common.status, 400);

    const tooShort = await request(app).post('/api/auth/register').send({
      name: 'Policy Tester',
      rollNo,
      email: 'policy@test.edu',
      password: 'Ab1!',
    });
    assert.equal(tooShort.status, 400);
  });

  it('invalidates other sessions when a password changes', async () => {
    const student = await seedUser();
    const deviceA = request.agent(app);
    const deviceB = request.agent(app);

    await deviceA.post('/api/auth/login').send({ identifier: student.rollNo, password: student.password }).expect(200);
    await deviceB.post('/api/auth/login').send({ identifier: student.rollNo, password: student.password }).expect(200);

    const newPassword = 'BrandNewPassw0rd!';
    const changed = await deviceA
      .post('/api/auth/password')
      .send({ currentPassword: student.password, newPassword });
    assert.equal(changed.status, 200);

    assert.equal((await deviceB.get('/api/auth/me')).status, 401);
    assert.equal((await deviceA.get('/api/auth/me')).status, 200);
  });

  it('refuses unsafe production startup when secrets or allowed origins are missing', () => {
    // In production, JWT_SECRET is required
    assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /JWT_SECRET/);
    // In production, ALLOWED_ORIGINS is required when JWT_SECRET is provided
    assert.throws(
      () => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(40) }),
      /ALLOWED_ORIGINS/
    );
    // In production, LAB_SUBNET_CIDRS is required when JWT_SECRET and ALLOWED_ORIGINS are provided
    const safe = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(40),
      ALLOWED_ORIGINS: 'https://proctify.example.edu',
      LAB_SUBNET_CIDRS: '10.0.0.0/16',
    });
    assert.equal(safe.isProduction, true);
    assert.equal(safe.cookieSecure, true);
  });

  it('refuses unsafe production startup when LAB_SUBNET_CIDRS is missing in production', () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(40), ALLOWED_ORIGINS: 'https://proctify.example.edu' }),
      /LAB_SUBNET_CIDRS/
    );
  });
});