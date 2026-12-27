import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';
import {
  defaultServerHealthProbes,
  readServerHealth,
  resetServerHealthCache,
  type ServerHealthProbes,
} from '../src/infrastructure/services/serverHealth';

const app = createApp();

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

const STATUSES = ['healthy', 'warning', 'critical', 'unavailable'];

/** Deterministic probes so thresholds and unavailable states are testable off-host. */
function testProbes(overrides: Partial<ServerHealthProbes> = {}): ServerHealthProbes {
  return {
    now: () => Date.now(),
    osUptimeSeconds: () => 3600,
    cpu: async () => ({ systemPercent: 20, processPercent: 2, sampleWindowMs: 150 }),
    memory: () => ({ totalBytes: 8_000, freeBytes: 4_000, usedBytes: 4_000, processRssBytes: 512 }),
    disk: async () => ({ totalBytes: 100_000, freeBytes: 60_000 }),
    database: async () => ({ latencyMs: 2, sizeBytes: 4096, journalMode: 'wal', migrationsApplied: 11 }),
    process: () => ({ uptimeSeconds: 120, startedAt: new Date().toISOString(), nodeVersion: process.version }),
    system: () => ({ platform: 'test', release: '1', arch: 'x64', cpuModel: 'Test CPU', cpuCores: 4 }),
    ...overrides,
  };
}

describe('Central server health monitoring', () => {
  it('restricts server health to administrators', async () => {
    assert.equal((await request(app).get('/api/infrastructure/server')).status, 401);

    const student = await seedUser();
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentLogin.agent.get('/api/infrastructure/server')).status, 403);

    const teacher = await seedUser({ role: 'teacher' });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    assert.equal((await teacherLogin.agent.get('/api/infrastructure/server')).status, 403);
  });

  it('reports uptime, CPU, memory, disk and database health with valid statuses', async () => {
    const admin = await adminAgent();
    const res = await admin.get('/api/infrastructure/server');

    assert.equal(res.status, 200);
    const health = res.body.health;

    assert.ok(STATUSES.includes(health.overall.status));
    assert.equal(
      health.overall.counts.healthy +
        health.overall.counts.warning +
        health.overall.counts.critical +
        health.overall.counts.unavailable,
      health.checks.length
    );

    assert.equal(health.backend.status, 'healthy');
    assert.ok(health.backend.uptimeSeconds >= 0);
    assert.ok(health.backend.startedAt);
    assert.equal(health.system.cpuCores >= 1, true);

    assert.ok(STATUSES.includes(health.cpu.status));
    assert.ok(health.cpu.systemPercent === null || (health.cpu.systemPercent >= 0 && health.cpu.systemPercent <= 100));

    assert.ok(health.memory.totalBytes > 0);
    assert.ok(health.memory.usedBytes > 0);
    assert.ok(health.memory.usedPercent !== null && health.memory.usedPercent >= 0 && health.memory.usedPercent <= 100);
    assert.ok(health.memory.processRssBytes > 0);

    assert.ok(health.disk.totalBytes !== null && health.disk.totalBytes > 0);
    assert.ok(health.disk.usedPercent !== null && health.disk.usedPercent >= 0 && health.disk.usedPercent <= 100);

    assert.equal(health.database.connected, true);
    assert.equal(health.database.engine, 'sqlite');
    assert.ok(health.database.latencyMs !== null && health.database.latencyMs >= 0);
    assert.ok(health.database.sizeBytes !== null && health.database.sizeBytes > 0);
    assert.ok(health.database.migrationsApplied !== null && health.database.migrationsApplied > 0);
    assert.equal(health.database.journalMode, 'wal');
    assert.ok(STATUSES.includes(health.database.status));

    assert.ok(health.generatedAt);
  });

  it('classifies CPU, memory, disk and database thresholds as warning and critical', async () => {
    const critical = await readServerHealth(
      testProbes({
        cpu: async () => ({ systemPercent: 96, processPercent: 40, sampleWindowMs: 150 }),
        memory: () => ({ totalBytes: 1000, freeBytes: 60, usedBytes: 940, processRssBytes: 400 }),
        disk: async () => ({ totalBytes: 1000, freeBytes: 20 }),
        database: async () => ({ latencyMs: 400, sizeBytes: 100, journalMode: 'wal', migrationsApplied: 11 }),
      }),
      { fresh: true }
    );

    assert.equal(critical.cpu.status, 'critical');
    assert.equal(critical.memory.status, 'critical');
    assert.equal(critical.disk.status, 'critical');
    assert.equal(critical.database.status, 'critical');
    assert.equal(critical.overall.status, 'critical');
    assert.equal(critical.overall.counts.critical > 0, true);

    const warning = await readServerHealth(
      testProbes({
        cpu: async () => ({ systemPercent: 80, processPercent: 10, sampleWindowMs: 150 }),
        memory: () => ({ totalBytes: 1000, freeBytes: 150, usedBytes: 850, processRssBytes: 400 }),
        disk: async () => ({ totalBytes: 1000, freeBytes: 100 }),
        database: async () => ({ latencyMs: 120, sizeBytes: 100, journalMode: 'wal', migrationsApplied: 11 }),
      }),
      { fresh: true }
    );

    assert.equal(warning.cpu.status, 'warning');
    assert.equal(warning.memory.status, 'warning');
    assert.equal(warning.disk.status, 'warning');
    assert.equal(warning.database.status, 'warning');
    assert.equal(warning.overall.status, 'warning');
  });

  it('reports unavailable metrics separately from healthy ones', async () => {
    const health = await readServerHealth(
      testProbes({
        cpu: async () => null,
        disk: async () => null,
        memory: () => {
          throw new Error('memory probe unavailable');
        },
        database: async () => {
          throw new Error('database probe failed');
        },
        process: () => {
          throw new Error('process probe unavailable');
        },
      }),
      { fresh: true }
    );

    assert.equal(health.cpu.status, 'unavailable');
    assert.equal(health.cpu.systemPercent, null);
    assert.equal(health.memory.status, 'unavailable');
    assert.equal(health.memory.usedPercent, null);
    assert.equal(health.disk.status, 'unavailable');
    assert.equal(health.disk.freeBytes, null);
    assert.equal(health.database.status, 'unavailable');
    assert.equal(health.database.connected, false);
    assert.equal(health.database.latencyMs, null);
    assert.equal(health.backend.status, 'unavailable');
    assert.equal(health.overall.status, 'unavailable');
    assert.equal(health.overall.counts.unavailable > 0, true);

    // Uptime remains readable even when other probes fail.
    assert.equal(health.system.uptimeSeconds, 3600);
    assert.notEqual(health.overall.counts.healthy + health.overall.counts.unavailable, 0);
  });

  it('keeps monitoring read-only and never exposes secrets or database paths', async () => {
    const admin = await adminAgent();
    const res = await admin.get('/api/infrastructure/server');
    const serialized = JSON.stringify(res.body);

    assert.equal(serialized.includes(process.env.DATABASE_FILE as string), false);
    assert.equal(serialized.includes('JWT_SECRET'), false);
    assert.equal(serialized.includes(process.env.JWT_SECRET as string), false);
    assert.equal(serialized.includes('password'), false);
    assert.equal(serialized.includes('credential'), false);
    assert.equal(serialized.includes('process.env'), false);
    assert.equal(serialized.includes('test.db'), false);

    // No write endpoints exist for server monitoring.
    assert.equal((await admin.post('/api/infrastructure/server')).status, 404);
    assert.equal((await admin.patch('/api/infrastructure/server')).status, 404);
    assert.equal((await admin.delete('/api/infrastructure/server')).status, 404);
  });

  it('caches repeated polls and honours an explicit refresh', async () => {
    resetServerHealthCache();

    const first = await readServerHealth();
    const cached = await readServerHealth();
    assert.equal(cached.generatedAt, first.generatedAt);

    const refreshed = await readServerHealth(defaultServerHealthProbes, { fresh: true });
    assert.notEqual(refreshed.generatedAt, first.generatedAt);
  });

  it('does not interfere with examination access while being read', async () => {
    const admin = await adminAgent();
    const health = await admin.get('/api/infrastructure/server');
    assert.equal(health.status, 200);

    // A failed monitoring read must not affect examination requests either.
    const unavailable = await readServerHealth(
      testProbes({
        database: async () => {
          throw new Error('simulated database failure');
        },
      }),
      { fresh: true }
    );
    assert.equal(unavailable.database.status, 'unavailable');

    const teacher = await seedUser({ role: 'teacher' });
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);
    const student = await seedUser();
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(crypto.randomUUID(), examId, student.id, teacher.id);
    seedSession(student.id, examId);
    const studentLogin = await loginAgent(app, student.rollNo, student.password);

    const exam = await studentLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(exam.status, 200);
    assert.deepEqual(exam.body.questions, []);
  });

  it('never exposes monitoring APIs to staff or students even after a failure', async () => {
    const student = await seedUser();
    const studentLogin = await loginAgent(app, student.rollNo, student.password);
    assert.equal((await studentLogin.agent.get('/api/infrastructure/server')).status, 403);

    const teacher = await seedUser({ role: 'teacher' });
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    assert.equal((await teacherLogin.agent.get('/api/infrastructure/overview')).status, 403);
  });
});
