#!/usr/bin/env node
/**
 * Load test: N students (default 70, then 120) write an exam at once.
 *
 * Starts the built server on a throwaway database, seeds students + enrolled
 * PCs + seats directly (fast), then every student concurrently:
 * lobby -> start (no password) -> session start -> answers -> submit.
 * Measures answer-save latency p50/p95/max, errors, wall time, server RSS.
 *
 * Usage: npm run test:load            (70 then 120, 10 answers each)
 *        node scripts/load-test.mjs 70 10
 * Not part of CI: run before a real graded exam / after load-related changes.
 */
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'backend', 'package.json'));
const Database = require('better-sqlite3');

const sizes = process.argv[2] ? [Number(process.argv[2])] : [70, 120];
const ANSWERS = Number(process.argv[3]) || 10;
const PORT = 4199;
const BASE = `http://127.0.0.1:${PORT}`;

const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const sha256 = (v) => 'sha256:' + crypto.createHash('sha256').update(v).digest('hex');

async function waitHealth() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('server did not start');
}

function seed(dbFile, count) {
  const db = new Database(dbFile);
  const now = new Date().toISOString();
  const teacherId = crypto.randomUUID();
  const examId = crypto.randomUUID();
  db.prepare(`INSERT INTO users (id,name,rollNo,email,department,systemNo,role,status,passwordHash)
    VALUES (?,?,?,?,?,0,'teacher','active','x')`).run(teacherId, 'Load Teacher', 'LOAD-T', 'lt@test.edu', 'CSE');
  db.prepare(`INSERT INTO exams (id,title,description,duration,createdBy,assignedTeacherId,status,violationThreshold,pointDeductionPerViolation,launchedAt,startedAt,controlState)
    VALUES (?,?,?,3600,?,?,'active',3,5,?,?,'running')`)
    .run(examId, 'Load Test Exam', 'Load', teacherId, teacherId, now, now);
  const q = db.prepare(`INSERT INTO questions (id,text,options,correctOption,difficulty,topic,examId,points,explanation)
    VALUES (?,?,?,1,?,'Load',?,10,'')`);
  for (const level of ['easy', 'medium', 'hard']) {
    for (let i = 0; i < ANSWERS + 5; i++) {
      q.run(crypto.randomUUID(), `${level} question ${i}?`, JSON.stringify(['a', 'b', 'c', 'd']), level, examId);
    }
  }
  const credential = 'load-device-credential-0123456789abcdef0123456789';
  const students = [];
  const tx = db.transaction(() => {
    for (let i = 0; i < count; i++) {
      const studentId = crypto.randomUUID();
      const deviceDbId = crypto.randomUUID();
      const deviceId = `LOAD-${String(i + 1).padStart(3, '0')}`;
      db.prepare(`INSERT INTO users (id,name,rollNo,email,department,systemNo,role,status,passwordHash)
        VALUES (?,?,?,?,?,?,'student','active','x')`)
        .run(studentId, `Load Student ${i + 1}`, `LOAD${i + 1}`, `load${i + 1}@test.edu`, 'CSE', i + 1);
      db.prepare(`INSERT INTO lab_devices (id,deviceId,name,labRoom,status,credentialHash,deviceRole,approvedAt,enrolledAt)
        VALUES (?,?,?,'Load Lab','approved',?,'student',?,?)`)
        .run(deviceDbId, deviceId, `PC ${i + 1}`, sha256(credential), now, now);
      db.prepare(`INSERT INTO exam_candidate_eligibilities (id,examId,studentId,assignedBy) VALUES (?,?,?,?)`)
        .run(crypto.randomUUID(), examId, studentId, teacherId);
      db.prepare(`INSERT INTO exam_seat_assignments (id,examId,studentId,deviceDbId,seatNo,mode,identityApprovedAt,identityApprovedBy)
        VALUES (?,?,?,?,?,'roll',?,?)`)
        .run(crypto.randomUUID(), examId, studentId, deviceDbId, i + 1, now, teacherId);
      students.push({ deviceId, credential });
    }
  });
  tx();
  db.close();
  return { examId, students };
}

async function runStudent(examId, s, latencies, errors) {
  const headers = { 'x-device-id': s.deviceId, 'x-device-credential': s.credential, 'content-type': 'application/json' };
  try {
    let r = await fetch(`${BASE}/api/lobby`, { headers });
    if (!r.ok) throw new Error(`lobby ${r.status}`);
    r = await fetch(`${BASE}/api/lobby/start`, { method: 'POST', headers, body: '{}' });
    if (!r.ok) throw new Error(`lobby/start ${r.status} ${await r.text()}`);
    const cookie = (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
    const auth = { ...headers, cookie };
    r = await fetch(`${BASE}/api/exam/${examId}/session/start`, { method: 'POST', headers: auth, body: '{}' });
    if (!r.ok) throw new Error(`session/start ${r.status} ${await r.text()}`);
    let session = await r.json();
    let question = session.currentQuestion;
    for (let a = 0; a < ANSWERS && question; a++) {
      const t0 = performance.now();
      r = await fetch(`${BASE}/api/exam/session/${session.id}/answer`, {
        method: 'POST', headers: auth,
        body: JSON.stringify({ questionId: question.id, selectedOption: 1, timeTaken: 5 }),
      });
      latencies.push(performance.now() - t0);
      if (!r.ok) throw new Error(`answer ${r.status} ${await r.text()}`);
      const body = await r.json();
      question = body.nextQuestion;
      if (body.examComplete) break;
    }
  } catch (e) {
    errors.push(String(e.message || e));
  }
}

async function runSize(count) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secureassess-load-'));
  const dbFile = path.join(dir, 'load.db');
  const env = {
    ...process.env, NODE_ENV: 'test', PORT: String(PORT), DATABASE_FILE: dbFile,
    JWT_SECRET: 'load-test-secret-load-test-secret-0123456789',
    BCRYPT_ROUNDS: '12', COOKIE_SECURE: 'false', LAB_SUBNET_CIDRS: '127.0.0.0/8',
    EQUIPMENT_MONITOR_ADAPTER: 'mock', CCTV_MONITOR_ADAPTER: 'mock',
  };
  const server = spawn('node', [path.join(root, 'backend/dist/index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    await waitHealth();
    const { examId, students } = seed(dbFile, count);
    const latencies = [];
    const errors = [];
    const t0 = performance.now();
    await Promise.all(students.map((s) => runStudent(examId, s, latencies, errors)));
    const wallMs = performance.now() - t0;
    latencies.sort((a, b) => a - b);
    // Verify no lost answers in DB.
    const db = new Database(dbFile, { readonly: true });
    const rows = db.prepare('SELECT answeredQuestions FROM exam_sessions WHERE examId = ?').all(examId);
    const totalAnswers = rows.reduce((n, r) => n + JSON.parse(r.answeredQuestions || '[]').length, 0);
    db.close();
    let rssMb = null;
    try {
      const status = fs.readFileSync(`/proc/${server.pid}/status`, 'utf8');
      rssMb = Math.round(Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1] || 0) / 1024);
    } catch { /* not Linux */ }
    const result = {
      students: count, answersEach: ANSWERS, totalAnswers,
      expectedAnswers: count * ANSWERS, errors: errors.length,
      errorSample: errors.slice(0, 3),
      wallSeconds: +(wallMs / 1000).toFixed(1),
      answerMs: latencies.length ? {
        p50: +pct(latencies, 0.5).toFixed(1),
        p95: +pct(latencies, 0.95).toFixed(1),
        max: +latencies[latencies.length - 1].toFixed(1),
      } : null,
      serverRssMb: rssMb,
    };
    console.log(JSON.stringify(result, null, 2));
    if (errors.length || totalAnswers !== count * ANSWERS) {
      console.error('LOAD TEST FAILED', serverLog.slice(-2000));
      process.exitCode = 1;
    }
    return result;
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

for (const size of sizes) await runSize(size);
