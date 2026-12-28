import './setup';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { io as ioClient, Socket } from 'socket.io-client';
import { randomUUID as uuid } from 'node:crypto';
import { createServer } from '../src/app';
import { SOCKET_EVENTS } from '../src/lib/socketEvents';
import {
  buildSebSettings,
  computeSebConfigKey,
  generateSebConfig,
  renderSebPlist,
  rotateSebQuitPassword,
  sebGateForExam,
  sha256Hex,
  verifySebProof,
} from '../src/services/seb';
import { cookieHeader, db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';

const { app, server, io } = createServer();
const openSockets: Socket[] = [];
let port = 0;
const ORIGIN = 'http://192.168.1.10:5000';
const HOST = '192.168.1.10:5000';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  for (const socket of openSockets) socket.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

function sebHeaderProof(url: string, configKey: string) {
  return {
    Host: HOST,
    'x-safeexambrowser-configkeyhash': sha256Hex(url + configKey),
  };
}

async function fixture(lockMode: 'browser' | 'seb', sebFallbackAllowed = 0) {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  db.prepare(
    'UPDATE exams SET assignedTeacherId = ?, lockMode = ?, sebFallbackAllowed = ?, violationThreshold = 100 WHERE id = ?'
  ).run(teacher.id, lockMode, sebFallbackAllowed, examId);
  for (const level of ['easy', 'medium', 'hard'] as const) seedQuestion(examId, level);
  const student = await seedUser();
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, student.id, teacher.id);
  const studentLogin = await loginAgent(app, student.rollNo, student.password);
  const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
  return {
    teacher,
    student,
    examId,
    studentAgent: studentLogin.agent,
    studentCookie: cookieHeader(studentLogin.res),
    teacherAgent: teacherLogin.agent,
  };
}

describe('SEB config generation + Config Key maths', () => {
  it('config has lockdown settings, hashed quit password, no plaintext secret', () => {
    rotateSebQuitPassword('teacher-quit-secret');
    const generated = generateSebConfig({ origin: ORIGIN, examId: 'exam-x' });
    assert.match(generated.plist, /<key>startURL<\/key>\s*<string>http:\/\/192\.168\.1\.10:5000\/student\?examId=exam-x<\/string>/);
    assert.match(generated.plist, /<key>sendBrowserExamKey<\/key>\s*<true\/>/);
    assert.match(generated.plist, /<key>enableBrowserWindowToolbar<\/key>\s*<false\/>/);
    assert.match(generated.plist, /<key>browserWindowAllowReload<\/key>\s*<false\/>/);
    assert.match(generated.plist, /<key>URLFilterEnable<\/key>\s*<true\/>/);
    assert.ok(generated.plist.includes(sha256Hex('teacher-quit-secret')), 'quit password stored hashed');
    assert.ok(!generated.plist.includes('teacher-quit-secret'), 'plaintext quit password never in config');
    assert.match(generated.configKey, /^[a-f0-9]{64}$/);
  });

  it('config key is deterministic and changes with settings', () => {
    const a = buildSebSettings({ origin: ORIGIN, startUrl: `${ORIGIN}/student`, quitPasswordHash: 'a'.repeat(64) });
    const b = buildSebSettings({ origin: ORIGIN, startUrl: `${ORIGIN}/student`, quitPasswordHash: 'a'.repeat(64) });
    const c = buildSebSettings({ origin: ORIGIN, startUrl: `${ORIGIN}/student?examId=2`, quitPasswordHash: 'a'.repeat(64) });
    assert.equal(computeSebConfigKey(a), computeSebConfigKey(b));
    assert.notEqual(computeSebConfigKey(a), computeSebConfigKey(c));
    assert.match(renderSebPlist(a), /<plist version="1\.0">/);
  });

  it('verifySebProof: valid header + JS-API proof pass; invalid/missing/wrong-URL fail', () => {
    const key = 'b'.repeat(64);
    const url = `${ORIGIN}/api/exam/abc/session/start`;
    assert.equal(
      verifySebProof({ requestUrl: url, configKeyHashHeader: sha256Hex(url + key) }, [key]),
      true
    );
    assert.equal(
      verifySebProof(
        { pageUrl: `${ORIGIN}/student?examId=abc`, pageConfigKeyHash: sha256Hex(`${ORIGIN}/student?examId=abc` + key) },
        [key]
      ),
      true
    );
    assert.equal(verifySebProof({ requestUrl: url, configKeyHashHeader: 'c'.repeat(64) }, [key]), false);
    assert.equal(verifySebProof({ requestUrl: url }, [key]), false, 'missing header = Chrome = refused');
    assert.equal(
      verifySebProof(
        { requestUrl: `${ORIGIN}/api/other`, configKeyHashHeader: sha256Hex(url + key) },
        [key]
      ),
      false,
      'hash for a different URL must not replay'
    );
    assert.equal(verifySebProof({ requestUrl: url, configKeyHashHeader: sha256Hex(url + key) }, []), false);
    // Fragment is stripped before hashing (SEB spec).
    assert.equal(
      verifySebProof(
        { pageUrl: `${ORIGIN}/student#agent-handoff=xyz`, pageConfigKeyHash: sha256Hex(`${ORIGIN}/student` + key) },
        [key]
      ),
      true
    );
  });

  it('gate: browser mode open, SEB strict, fallback explicit', () => {
    assert.equal(sebGateForExam({ id: 'e1', lockMode: 'browser' }, {}).allowed, true);
    assert.equal(sebGateForExam({ id: 'e1', lockMode: 'seb' }, {}).allowed, false);
    const fb = sebGateForExam({ id: 'e1', lockMode: 'seb', sebFallbackAllowed: 1 }, {});
    assert.equal(fb.allowed, true);
    assert.equal(fb.sebVerified, false, 'fallback is allowed but never claimed verified');
  });
});

describe('SEB-required exam gate (REST)', () => {
  it('Chrome/direct API blocked at start, question, answer; valid SEB proof passes', async () => {
    rotateSebQuitPassword('teacher-quit-secret');
    const { examId, studentAgent } = await fixture('seb');
    const generated = generateSebConfig({ origin: ORIGIN, examId });
    const startUrl = `${ORIGIN}/api/exam/${examId}/session/start`;

    // No proof (Chrome): clear refusal, no session created.
    const blocked = await studentAgent.post(`/api/exam/${examId}/session/start`).set('Host', HOST);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'SEB_REQUIRED');
    assert.match(blocked.body.error, /Safe Exam Browser/);
    const sessions = db.prepare('SELECT COUNT(*) AS n FROM exam_sessions WHERE examId = ?').get(examId) as { n: number };
    assert.equal(sessions.n, 0, 'no session/timer outside SEB');

    // Wrong key proof also refused.
    const wrong = await studentAgent
      .post(`/api/exam/${examId}/session/start`)
      .set(sebHeaderProof(startUrl, 'd'.repeat(64)));
    assert.equal(wrong.status, 403);
    assert.equal(wrong.body.code, 'SEB_REQUIRED');

    // Valid SEB header proof: start succeeds with a served question.
    const started = await studentAgent
      .post(`/api/exam/${examId}/session/start`)
      .set(sebHeaderProof(startUrl, generated.configKey));
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const sessionId = started.body.id || started.body._id;
    const question = started.body.currentQuestion;
    assert.ok(question?.id, 'question served inside SEB');

    // Question fetch + session read blocked without proof.
    const nextBlocked = await studentAgent.get(`/api/questions/next/${sessionId}`).set('Host', HOST);
    assert.equal(nextBlocked.status, 403);
    assert.equal(nextBlocked.body.code, 'SEB_REQUIRED');
    const sessionBlocked = await studentAgent.get(`/api/exam/session/${sessionId}`).set('Host', HOST);
    assert.equal(sessionBlocked.status, 403);
    assert.equal(sessionBlocked.body.code, 'SEB_REQUIRED');

    // Answer blocked without proof, accepted with JS-API proof headers.
    const answerBlocked = await studentAgent
      .post(`/api/exam/session/${sessionId}/answer`)
      .set('Host', HOST)
      .send({ questionId: question.id, selectedOption: 1 });
    assert.equal(answerBlocked.status, 403);
    assert.equal(answerBlocked.body.code, 'SEB_REQUIRED');

    const pageUrl = `${ORIGIN}/student?examId=${examId}`;
    const answered = await studentAgent
      .post(`/api/exam/session/${sessionId}/answer`)
      .set('Host', HOST)
      .set('x-seb-page-url', pageUrl)
      .set('x-seb-config-key-hash', sha256Hex(pageUrl + generated.configKey))
      .send({ questionId: question.id, selectedOption: 1 });
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
  });

  it('browser mode unaffected; SEB + teacher fallback allows Chrome explicitly', async () => {
    const browser = await fixture('browser');
    const ok = await browser.studentAgent.post(`/api/exam/${browser.examId}/session/start`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));

    const fallback = await fixture('seb', 1);
    const fb = await fallback.studentAgent.post(`/api/exam/${fallback.examId}/session/start`);
    assert.equal(fb.status, 200, 'explicit teacher fallback allows browser');
  });

  it('launch-state reports SEB requirement to the student screen', async () => {
    rotateSebQuitPassword('teacher-quit-secret');
    const { examId, studentAgent } = await fixture('seb');
    db.prepare("UPDATE exams SET launchedAt = datetime('now') WHERE id = ?").run(examId);
    const res = await studentAgent.get(`/api/exam/${examId}/launch-state`);
    assert.equal(res.status, 200);
    assert.equal(res.body.lockMode, 'seb');
    assert.equal(res.body.sebRequired, true);
    assert.equal(res.body.sebVerified, false);
    assert.equal(res.body.canStart, false);
  });
});

describe('SEB settings + config download + rotation', () => {
  it('teacher sets lock mode, downloads per-exam config; other teacher refused', async () => {
    rotateSebQuitPassword('teacher-quit-secret');
    const { examId, teacherAgent } = await fixture('browser');
    const bad = await teacherAgent.patch(`/api/exam/${examId}/settings`).send({ lockMode: 'kiosk' });
    assert.equal(bad.status, 400);

    const saved = await teacherAgent
      .patch(`/api/exam/${examId}/settings`)
      .send({ lockMode: 'seb', sebFallbackAllowed: true });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.exam.lockMode, 'seb');
    assert.equal(Number(saved.body.exam.sebFallbackAllowed), 1);

    const download = await teacherAgent.get(`/api/exam/${examId}/seb-config`).set('Host', HOST);
    assert.equal(download.status, 200);
    assert.match(download.headers['content-disposition'] || '', /\.seb/);
    assert.match(download.text, /<key>sendBrowserExamKey<\/key>/);
    assert.ok(!download.text.includes('teacher-quit-secret'));

    const other = await seedUser({ role: 'teacher' });
    const otherLogin = await loginAgent(app, other.rollNo, other.password);
    const refused = await otherLogin.agent.get(`/api/exam/${examId}/seb-config`);
    assert.equal(refused.status, 403);
  });

  it('admin status + quit-password rotation invalidates old configs', async () => {
    rotateSebQuitPassword('first-secret');
    const { examId, studentAgent } = await fixture('seb');
    const generated = generateSebConfig({ origin: ORIGIN, examId });
    const startUrl = `${ORIGIN}/api/exam/${examId}/session/start`;

    const admin = await seedUser({ role: 'admin' });
    const adminLogin = await loginAgent(app, admin.rollNo, admin.password);
    const status = await adminLogin.agent.get('/api/infrastructure/devices/seb/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.seb.quitPasswordSet, true);
    assert.ok(status.body.seb.acceptedKeyCount >= 1);

    const rotated = await adminLogin.agent
      .post('/api/infrastructure/devices/seb/quit-password')
      .send({ password: 'second-secret' });
    assert.equal(rotated.status, 200);
    assert.equal(rotated.body.seb.acceptedKeyCount, 0, 'rotation clears accepted keys');

    const blocked = await studentAgent
      .post(`/api/exam/${examId}/session/start`)
      .set(sebHeaderProof(startUrl, generated.configKey));
    assert.equal(blocked.status, 403, 'old config no longer passes after rotation');
    assert.equal(blocked.body.code, 'SEB_REQUIRED');

    // Lab-wide config endpoint is reachable (route-order regression check).
    const labConfig = await adminLogin.agent.get(
      `/api/infrastructure/devices/seb-config?startUrl=${encodeURIComponent(`${ORIGIN}/`)}`
    );
    assert.equal(labConfig.status, 200);
    assert.match(labConfig.text, /<plist/);
  });
});

describe('SEB-required exam gate (socket)', () => {
  function connect(cookie: string, auth: Record<string, string> = {}): Socket {
    const socket = ioClient(`http://127.0.0.1:${port}`, {
      autoConnect: false,
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Cookie: cookie },
      auth,
    });
    openSockets.push(socket);
    return socket;
  }

  function waitFor<T = any>(socket: Socket, event: string, timeoutMs = 15000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for "${event}"`)), timeoutMs);
      socket.once(event, (data: T) => {
        clearTimeout(timer);
        resolve(data);
      });
    });
  }

  it('socket join refused without SEB proof, accepted with JS-API proof', async () => {
    rotateSebQuitPassword('teacher-quit-secret');
    const { examId, studentAgent, studentCookie, student } = await fixture('seb');
    const generated = generateSebConfig({ origin: ORIGIN, examId });
    const startUrl = `${ORIGIN}/api/exam/${examId}/session/start`;
    const started = await studentAgent
      .post(`/api/exam/${examId}/session/start`)
      .set(sebHeaderProof(startUrl, generated.configKey));
    assert.equal(started.status, 200);
    const sessionId = started.body.id || started.body._id;
    assert.ok(student.id);

    // Chrome socket: join refused, no question.
    const chrome = connect(studentCookie);
    const chromeConnected = waitFor(chrome, 'connect');
    chrome.connect();
    await chromeConnected;
    const refused = waitFor(chrome, 'session:error');
    chrome.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    const refusal = await refused;
    assert.equal(refusal.code, 'SEB_REQUIRED');
    chrome.disconnect();
    // Release the REST lease so the SEB socket can take over cleanly.
    db.prepare(
      'UPDATE exam_sessions SET leaseAuthSessionId = NULL, leaseSocketId = NULL, leaseExpiresAt = NULL WHERE id = ?'
    ).run(sessionId);

    // SEB socket (JS-API proof in handshake auth): question served.
    const pageUrl = `${ORIGIN}/student?examId=${examId}`;
    const seb = connect(studentCookie, {
      sebPageUrl: pageUrl,
      sebConfigKeyHash: sha256Hex(pageUrl + generated.configKey),
    });
    const sebConnected = waitFor(seb, 'connect');
    seb.connect();
    await sebConnected;
    const questionPromise = waitFor(seb, SOCKET_EVENTS.NEXT_QUESTION);
    seb.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    const payload = await questionPromise;
    assert.ok(payload.question?.id, 'question served to SEB socket');
    seb.disconnect();
  });
});

// Keep crypto import used even if helpers change.
void crypto;
