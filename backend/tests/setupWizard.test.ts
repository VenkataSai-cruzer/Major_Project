import './setup';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import db from '../src/db/database';
import { suggestedLabSubnet } from '../src/routes/setup';

/**
 * First-run setup wizard (installer): a fresh install has no admin and no
 * default password. Setup creates the first admin exactly once, then locks.
 * Order matters: this file starts from the empty test database, so the
 * "needs setup" assertions run before the admin is created.
 */

const app = createApp();

before(() => {
  db.prepare("DELETE FROM users WHERE role = 'admin'").run();
});

after(() => {
  db.prepare("DELETE FROM users WHERE rollNo = 'ADMIN1'").run();
  db.prepare("DELETE FROM lab_settings WHERE key = 'institutionName'").run();
});

test('fresh install needs setup and suggests the lab network', async () => {
  const res = await request(app).get('/api/setup/status');
  assert.equal(res.status, 200);
  assert.equal(res.body.needsSetup, true);
  assert.ok('suggestedLabSubnet' in res.body);
  assert.equal(
    suggestedLabSubnet({ eth0: [{ family: 'IPv4', internal: false, address: '192.168.10.25' } as never] }),
    '192.168.10.0/24'
  );
  assert.equal(suggestedLabSubnet({ lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' } as never] }), null);
});

test('setup rejects weak input with plain errors, creates nothing', async () => {
  const weak = await request(app).post('/api/setup').send({
    collegeName: 'ABC College', name: 'Head Admin', adminId: 'ADMIN1', password: 'short',
  });
  assert.equal(weak.status, 400);
  assert.match(weak.body.error, /at least 10/);

  const noCollege = await request(app).post('/api/setup').send({
    collegeName: '', name: 'Head Admin', adminId: 'ADMIN1', password: 'StrongPass123',
  });
  assert.equal(noCollege.status, 400);

  const status = await request(app).get('/api/setup/status');
  assert.equal(status.body.needsSetup, true);
});

test('setup creates the first admin + college name, then locks forever', async () => {
  const res = await request(app).post('/api/setup').send({
    collegeName: 'ABC College of Engineering',
    name: 'Head Admin',
    adminId: 'ADMIN1',
    email: 'admin@abc.edu',
    password: 'StrongPass123',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.adminId, 'ADMIN1');

  const setting = db.prepare("SELECT value FROM lab_settings WHERE key = 'institutionName'").get() as { value: string };
  assert.equal(setting.value, 'ABC College of Engineering');

  // The new admin can really sign in (no default password was shipped).
  const login = await request(app).post('/api/auth/login').send({ identifier: 'ADMIN1', password: 'StrongPass123' });
  assert.equal(login.status, 200);

  const status = await request(app).get('/api/setup/status');
  assert.equal(status.body.needsSetup, false);
  assert.equal(status.body.serverAddress, null);

  const again = await request(app).post('/api/setup').send({
    collegeName: 'Other College', name: 'Second Admin', adminId: 'ADMIN2', password: 'StrongPass456',
  });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'SETUP_COMPLETE');
  const count = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get() as { c: number };
  assert.equal(count.c, 1);
});

test('version manifest reports app + agent version for update checks', async () => {
  const res = await request(app).get('/api/version');
  assert.equal(res.status, 200);
  assert.equal(res.body.product, 'SecureAssess');
  assert.ok(res.body.version);
  assert.ok(res.body.agentVersion, 'agent version read from the agent package');
});
