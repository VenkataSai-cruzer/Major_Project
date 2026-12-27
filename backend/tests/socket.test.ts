import './setup';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io as ioClient, Socket } from 'socket.io-client';
import { createServer } from '../src/app';
import { SOCKET_EVENTS } from '../src/lib/socketEvents';
import { cookieHeader, db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const { app, server, io } = createServer();
const openSockets: Socket[] = [];
let port = 0;

function connect(cookie?: string): Socket {
  const socket = ioClient(`http://127.0.0.1:${port}`, {
    autoConnect: false,
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: cookie ? { Cookie: cookie } : {},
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

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  for (const socket of openSockets) socket.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

describe('Socket.IO authentication and authorization', () => {
  it('rejects unauthenticated socket connections', async () => {
    const socket = connect();
    const errorPromise = waitFor<Error>(socket, 'connect_error');
    socket.connect();
    const error = await errorPromise;
    assert.equal(error.message, 'UNAUTHENTICATED');
    assert.equal(socket.connected, false);
  });

  it('binds the server-side identity and ignores spoofed client identity', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser({ name: 'Real Student' });
    const examId = seedExam(teacher.id);
    seedQuestion(examId);
    const sessionId = seedSession(student.id, examId);

    const teacherLogin = await loginAgent(app, teacher.rollNo);
    const studentLogin = await loginAgent(app, student.rollNo);

    const teacherSocket = await connectAuthenticated(cookieHeader(teacherLogin.res));
    const studentSocket = await connectAuthenticated(cookieHeader(studentLogin.res));

    const joined = waitFor(teacherSocket, SOCKET_EVENTS.STUDENT_JOINED);
    const questionPromise = waitFor(studentSocket, SOCKET_EVENTS.NEXT_QUESTION);
    studentSocket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    const joinedPayload = await joined;
    assert.equal(joinedPayload.userId, student.id);
    assert.equal(joinedPayload.name, student.name);

    const questionPayload = await questionPromise;
    assert.ok(Array.isArray(questionPayload.question.options));
    assert.equal(questionPayload.question.correctOption, undefined);
    assert.equal(questionPayload.question.explanation, undefined);

    const alertPromise = waitFor(teacherSocket, SOCKET_EVENTS.VIOLATION_ALERT);
    studentSocket.emit(SOCKET_EVENTS.VIOLATION, {
      violationType: 'TAB_SWITCH',
      // All of these must be ignored in favour of the authenticated socket identity.
      studentId: 'spoofed-id',
      studentName: 'Spoofed Name',
      rollNo: 'SPOOFED',
      systemNo: 999,
      sessionId: 'spoofed-session',
    });

    const alert = await alertPromise;
    assert.equal(alert.studentId, student.id);
    assert.equal(alert.studentName, student.name);
    assert.equal(alert.rollNo, student.rollNo);
    assert.equal(alert.systemNo, 1);
    assert.equal(alert.sessionId, sessionId);

    const session = db.prepare('SELECT violations FROM exam_sessions WHERE id = ?').get(sessionId) as {
      violations: string;
    };
    const violations = JSON.parse(session.violations);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].studentName, student.name);
    assert.equal(violations[0].rollNo, student.rollNo);

    teacherSocket.disconnect();
    studentSocket.disconnect();
  });

  it('rejects teacher-only events from a student socket', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id, 'draft');

    const studentLogin = await loginAgent(app, student.rollNo);
    const studentSocket = await connectAuthenticated(cookieHeader(studentLogin.res));

    const errorPromise = waitFor<{ code: string }>(studentSocket, 'auth:error');
    studentSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'start', examId });
    const error = await errorPromise;
    assert.equal(error.code, 'FORBIDDEN');

    const row = db.prepare('SELECT status FROM exams WHERE id = ?').get(examId) as { status: string };
    assert.equal(row.status, 'draft');

    studentSocket.disconnect();
  });

  it("refuses to join another student's session", async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const other = await seedUser();
    const examId = seedExam(teacher.id);
    const otherSession = seedSession(other.id, examId);

    const studentLogin = await loginAgent(app, student.rollNo);
    const studentSocket = await connectAuthenticated(cookieHeader(studentLogin.res));

    const errorPromise = waitFor<{ code: string }>(studentSocket, 'auth:error');
    studentSocket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: otherSession });
    const error = await errorPromise;
    assert.equal(error.code, 'FORBIDDEN');

    const row = db.prepare('SELECT socketId FROM exam_sessions WHERE id = ?').get(otherSession) as {
      socketId: string | null;
    };
    assert.equal(row.socketId, null);

    studentSocket.disconnect();
  });
});
