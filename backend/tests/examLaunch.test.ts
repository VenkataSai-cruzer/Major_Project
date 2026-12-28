import './setup';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io as ioClient, Socket } from 'socket.io-client';
import { randomUUID as uuid } from 'node:crypto';
import { createServer } from '../src/app';
import { SOCKET_EVENTS } from '../src/lib/socketEvents';
import { cookieHeader, db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';

const { app, server, io } = createServer();
const openSockets: Socket[] = [];
let port = 0;

function connect(cookie: string): Socket {
  const socket = ioClient(`http://127.0.0.1:${port}`, {
    autoConnect: false,
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: { Cookie: cookie },
  });
  openSockets.push(socket);
  return socket;
}

function waitFor<T = any>(socket: Socket, event: string, timeoutMs = 15000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    const handler = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.once(event, handler);
  });
}

async function connectAuthenticated(cookie: string): Promise<Socket> {
  const socket = connect(cookie);
  const connected = waitFor(socket, 'connect');
  socket.connect();
  await connected;
  return socket;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil<T>(label: string, check: () => T | null | undefined | false, timeoutMs = 15000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(25);
  }
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  for (const socket of openSockets) socket.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

/** Active but NOT started exam (launched state is set by teacher action). */
async function fixture(studentCount = 1) {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  db.prepare(
    `UPDATE exams SET assignedTeacherId = ?, startedAt = NULL, description = 'DBMS',
       instructions = 'Read every question carefully.', violationThreshold = 100 WHERE id = ?`
  ).run(teacher.id, examId);
  for (const level of ['easy', 'medium', 'hard'] as const) {
    seedQuestion(examId, level);
    seedQuestion(examId, level);
  }
  const students = [];
  for (let i = 0; i < studentCount; i += 1) {
    const student = await seedUser();
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(uuid(), examId, student.id, teacher.id);
    const login = await loginAgent(app, student.rollNo, student.password);
    students.push({ ...student, agent: login.agent, cookie: cookieHeader(login.res) });
  }
  const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
  return {
    teacher,
    examId,
    students,
    teacherAgent: teacherLogin.agent,
    teacherCookie: cookieHeader(teacherLogin.res),
  };
}

describe('Teacher launch command', () => {
  it('launch opens identity screen on open PCs, reports offline PCs, gates start/questions until Start', async () => {
    const { examId, students, teacherAgent, teacherCookie } = await fixture(2);
    const [present, absent] = students;
    const teacherSocket = await connectAuthenticated(teacherCookie);
    const studentSocket = await connectAuthenticated(present.cookie);
    studentSocket.emit(SOCKET_EVENTS.WAITING_JOIN, { examId });

    // Launch: present student gets identity + exam details, no start allowed.
    const launched = waitFor(studentSocket, SOCKET_EVENTS.EXAM_LAUNCH);
    const ack = waitFor(teacherSocket, 'teacher:control_ack');
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'launch', examId });
    const payload = await launched;
    await ack;
    assert.equal(payload.launched, true);
    assert.equal(payload.started, false);
    assert.equal(payload.canStart, false, 'no start before teacher Start');
    assert.equal(payload.student.rollNo, present.rollNo);
    assert.equal(payload.exam.subject, 'DBMS');
    assert.equal(payload.exam.durationSeconds, 3600);
    assert.ok(payload.exam.totalMarks > 0);
    assert.match(payload.exam.instructions, /Read every question/);
    assert.equal(payload.question, undefined, 'launch payload must not contain a question');

    // Ack -> teacher status: 1 launched, 1 not-open/offline (absent student).
    studentSocket.emit(SOCKET_EVENTS.LAUNCH_ACK, { examId, fullscreen: true });
    await waitFor(studentSocket, 'exam:launch_ack_ok');
    const status = await teacherAgent.get(`/api/exam/${examId}/launch-status`);
    assert.equal(status.status, 200);
    assert.equal(status.body.total, 2);
    assert.equal(status.body.launchedCount, 1);
    assert.equal(status.body.offlineCount, 1);
    const absentRow = status.body.rows.find((row: any) => row.studentId === absent.id);
    assert.equal(absentRow.status, 'not_open_offline');

    // Server gate: session start refused before teacher Start, even direct API.
    const early = await present.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'EXAM_NOT_STARTED');
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM exam_sessions WHERE examId = ?').get(examId).n,
      0,
      'no session may exist before Start'
    );

    // Launch-state endpoint: details only, canStart false.
    const state = await present.agent.get(`/api/exam/${examId}/launch-state`);
    assert.equal(state.status, 200);
    assert.equal(state.body.canStart, false);
    assert.equal(state.body.question, undefined);

    // Teacher Start -> canStart true, session starts, question served.
    const started = waitFor(studentSocket, SOCKET_EVENTS.EXAM_START);
    const startAck = waitFor(teacherSocket, 'teacher:control_ack');
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'start', examId });
    await started;
    await startAck;
    const stateAfter = await present.agent.get(`/api/exam/${examId}/launch-state`);
    assert.equal(stateAfter.body.canStart, true);
    const session = await present.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(session.status, 200, JSON.stringify(session.body));
    assert.ok(session.body.currentQuestion, 'question served after Start');
  });

  it('launched-not-started blocks question fetch for a pre-existing session; other teacher cannot launch', async () => {
    const { examId, students, teacherCookie } = await fixture(1);
    const [student] = students;
    const otherTeacher = await seedUser({ role: 'teacher' });
    const otherLogin = await loginAgent(app, otherTeacher.rollNo, otherTeacher.password);
    const otherSocket = await connectAuthenticated(cookieHeader(otherLogin.res));
    const blocked = waitFor(otherSocket, 'control:error');
    otherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'launch', examId });
    assert.equal((await blocked).code, 'TEACHER_NOT_ASSIGNED');

    const teacherSocket = await connectAuthenticated(teacherCookie);
    const ack = waitFor(teacherSocket, 'teacher:control_ack');
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'launch', examId });
    await ack;

    // Even with a session row present, no question leaks before Start.
    const sessionId = uuid();
    db.prepare(
      `INSERT INTO exam_sessions (id,studentId,examId,status,timeRemaining,startTime)
       VALUES (?, ?, ?, 'active', 3600, ?)`
    ).run(sessionId, student.id, examId, new Date().toISOString());
    const next = await student.agent.get(`/api/questions/next/${sessionId}`);
    assert.equal(next.status, 409);
    assert.equal(next.body.code, 'EXAM_NOT_STARTED');
    const start = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(start.status, 409);
    assert.equal(start.body.code, 'EXAM_NOT_STARTED');
  });
});

describe('Exit/key violation alerts', () => {
  it('each new type is accepted, alerted to teacher with count, and deduped per incident', async () => {
    const { examId, students, teacherCookie } = await fixture(1);
    const [student] = students;
    db.prepare('UPDATE exams SET startedAt = ? WHERE id = ?').run(new Date().toISOString(), examId);
    const sessionRes = await student.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(sessionRes.status, 200, JSON.stringify(sessionRes.body));
    const sessionId = sessionRes.body.id || sessionRes.body._id;

    const teacherSocket = await connectAuthenticated(teacherCookie);
    const alerts: any[] = [];
    teacherSocket.on(SOCKET_EVENTS.VIOLATION_ALERT, (data: any) => alerts.push(data));

    const socket = await connectAuthenticated(student.cookie);
    const joinCount = waitFor(socket, 'exam:violation_count');
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    await joinCount;

    const types = [
      'WINDOWS_KEY',
      'ALT_TAB',
      'CLOSE_ATTEMPT',
      'NEW_TAB_ATTEMPT',
      'PRINT_ATTEMPT',
      'MULTI_MONITOR',
      'SCREENSHOT_ATTEMPT',
      'RIGHT_CLICK',
      'COPY_ATTEMPT',
      'PASTE_ATTEMPT',
      'CUT_ATTEMPT',
      'TEXT_SELECTION',
      'VIEW_SOURCE',
    ];
    for (const [index, violationType] of types.entries()) {
      socket.emit(SOCKET_EVENTS.VIOLATION, {
        violationType,
        details: `test ${violationType}`,
        incidentId: `exit-${index}`,
      });
      await waitUntil(`${violationType} counted`, () =>
        (db.prepare('SELECT violationCount FROM exam_sessions WHERE id = ?').get(sessionId) as any)
          ?.violationCount === index + 1
      );
    }
    await waitUntil('all teacher alerts received', () => alerts.length >= types.length);
    assert.deepEqual(
      alerts.map((alert) => alert.violationType).sort(),
      [...types].sort()
    );
    const last = alerts[alerts.length - 1];
    assert.equal(last.studentName, student.name);
    assert.equal(last.rollNo, student.rollNo);
    assert.equal(last.examId, examId);
    assert.ok(last.timestamp);
    assert.equal(last.newViolationCount, types.length);

    // One physical exit (Alt+Tab + blur + fullscreen, same incident) = 1 warning.
    const before = (db.prepare('SELECT violationCount FROM exam_sessions WHERE id = ?').get(sessionId) as any)
      .violationCount;
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'ALT_TAB', incidentId: 'one-exit' });
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'WINDOW_BLUR', incidentId: 'one-exit' });
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'FULLSCREEN_EXIT', incidentId: 'one-exit' });
    await waitUntil('one exit counted once', () =>
      (db.prepare('SELECT violationCount FROM exam_sessions WHERE id = ?').get(sessionId) as any)
        ?.violationCount === before + 1
    );
    // Barrier: invalid type answered in order; count must still be before+1.
    const barrier = waitFor(socket, 'violation:error');
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: '__BARRIER__' });
    await barrier;
    const row = db.prepare('SELECT violationCount, violations FROM exam_sessions WHERE id = ?').get(sessionId) as any;
    assert.equal(row.violationCount, before + 1);
    assert.equal(JSON.parse(row.violations).filter((v: any) => v.incidentId === 'one-exit').length, 1);

    // Audit trail has one row per counted violation.
    const audit = db
      .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE eventType = 'EXAM_VIOLATION_RECORDED'")
      .get() as any;
    assert.ok(audit.n >= types.length + 1);
  });
});
