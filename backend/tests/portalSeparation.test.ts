import './setup';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { resetAllRateLimits } from '../src/middleware/rateLimit';
import { DEFAULT_PASSWORD, loginAgent, seedUser } from './helpers';

const app = createApp();

beforeEach(() => {
  resetAllRateLimits();
});

describe('Portal separation', () => {
  it('rejects cross-portal login with a generic authentication error', async () => {
    const admin = await seedUser({ role: 'admin', password: DEFAULT_PASSWORD });
    const teacher = await seedUser({ role: 'teacher', password: DEFAULT_PASSWORD });
    const student = await seedUser({ role: 'student', password: DEFAULT_PASSWORD });

    // Admin credentials must not authenticate through staff or student portals.
    for (const portal of ['staff', 'student']) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ identifier: admin.rollNo, password: DEFAULT_PASSWORD, portal });
      assert.equal(res.status, 401, `admin should be rejected on ${portal} portal`);
      assert.equal(res.body.code, 'INVALID_CREDENTIALS');
      assert.equal(res.body.error, 'Invalid credentials.');
    }

    // Staff credentials must not authenticate through admin or student portals.
    for (const portal of ['admin', 'student']) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ identifier: teacher.rollNo, password: DEFAULT_PASSWORD, portal });
      assert.equal(res.status, 401, `teacher should be rejected on ${portal} portal`);
      assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    }

    // Student credentials must not authenticate through admin or staff portals.
    for (const portal of ['admin', 'staff']) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ identifier: student.rollNo, password: DEFAULT_PASSWORD, portal });
      assert.equal(res.status, 401, `student should be rejected on ${portal} portal`);
      assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    }
  });

  it('allows each role to authenticate only through its own portal', async () => {
    const admin = await seedUser({ role: 'admin', password: DEFAULT_PASSWORD });
    const teacher = await seedUser({ role: 'teacher', password: DEFAULT_PASSWORD });
    const student = await seedUser({ role: 'student', password: DEFAULT_PASSWORD });

    const adminRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: admin.rollNo, password: DEFAULT_PASSWORD, portal: 'admin' });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.body.user.role, 'admin');

    const staffRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: teacher.rollNo, password: DEFAULT_PASSWORD, portal: 'staff' });
    assert.equal(staffRes.status, 200);
    assert.equal(staffRes.body.user.role, 'teacher');

    const studentRes = await request(app)
      .post('/api/auth/login')
      .send({ identifier: student.rollNo, password: DEFAULT_PASSWORD, portal: 'student' });
    assert.equal(studentRes.status, 200);
    assert.equal(studentRes.body.user.role, 'student');
  });

  it('enforces admin-only infrastructure APIs regardless of portal context', async () => {
    const teacher = await seedUser({ role: 'teacher', password: DEFAULT_PASSWORD });
    const student = await seedUser({ role: 'student', password: DEFAULT_PASSWORD });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    const studentLogin = await loginAgent(app, student.rollNo, student.password);

    for (const path of [
      '/api/infrastructure/network',
      '/api/infrastructure/equipment',
      '/api/infrastructure/cctv',
      '/api/infrastructure/devices',
    ]) {
      assert.equal((await teacherLogin.agent.get(path)).status, 403, `teacher must not access ${path}`);
      assert.equal((await studentLogin.agent.get(path)).status, 403, `student must not access ${path}`);
    }

    assert.equal((await request(app).get('/api/infrastructure/equipment')).status, 401);
  });
});
