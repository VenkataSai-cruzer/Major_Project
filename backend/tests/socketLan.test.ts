import './setup';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io as ioClient, Socket } from 'socket.io-client';
import { createServer } from '../src/app';
import { SOCKET_EVENTS } from '../src/lib/socketEvents';
import { cookieHeader, db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';
import { approveDevice, createDevice, revokeDevice } from '../src/infrastructure/services/devices';

const { app, server, io } = createServer();
const openSockets: Socket[] = [];
let port = 0;

function connect(cookie?: string, headers: Record<string, string> = {}): Socket {
  const socket = ioClient(`http://127.0.0.1:${port}`, {
    autoConnect: false,
    transports: ['websocket'],
    reconnection: false,
    extraHeaders: cookie ? { Cookie: cookie, ...headers } : headers,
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

/** Temporarily run the process as production so the localhost development bypass is off. */
async function withProduction<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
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

describe('Socket.IO student LAN enforcement', () => {
  it('rejects unauthenticated socket connections', async () => {
    const socket = connect();
    const errorPromise = waitFor<Error>(socket, 'connect_error');
    socket.connect();
    const error = await errorPromise;
    assert.equal(error.message, 'UNAUTHENTICATED');
    socket.disconnect();
  });

  it('denies a student handshake from outside the laboratory network', async () => {
    const student = await seedUser();
    const login = await loginAgent(app, student.rollNo, student.password);

    const socket = connect(cookieHeader(login.res));
    const error = await withProduction(async () => {
      const errorPromise = waitFor<Error>(socket, 'connect_error');
      socket.connect();
      return errorPromise;
    });

    assert.equal(error.message, 'NETWORK_UNAUTHORIZED');
    assert.equal(socket.connected, false);

    const audit = db
      .prepare("SELECT metadata FROM audit_logs WHERE eventType = 'EXAM_NETWORK_DENIED' AND actorId = ?")
      .get(student.id) as { metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(JSON.parse(audit!.metadata).channel, 'socket');
    assert.equal(JSON.parse(audit!.metadata).event, 'handshake');

    socket.disconnect();
  });

  it('allows teacher supervision from the laboratory server', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const login = await loginAgent(app, teacher.rollNo, teacher.password);

    // Loopback stands in for the laboratory server itself.
    const socket = connect(cookieHeader(login.res));
    const connected = waitFor(socket, 'connect');
    socket.connect();
    await connected;

    assert.equal(socket.connected, true);

    const list = waitFor(socket, 'teacher:current_students');
    socket.emit(SOCKET_EVENTS.TEACHER_JOIN);
    const payload = await list;
    assert.ok(Array.isArray(payload));

    socket.disconnect();
  });

  it('denies a teacher handshake from outside the laboratory network', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const login = await loginAgent(app, teacher.rollNo, teacher.password);

    const socket = connect(cookieHeader(login.res));
    const error = await withProduction(async () => {
      const errorPromise = waitFor<Error>(socket, 'connect_error');
      socket.connect();
      return errorPromise;
    });

    assert.equal(error.message, 'NETWORK_UNAUTHORIZED');
    assert.equal(socket.connected, false);

    const audit = db
      .prepare("SELECT actorRole, metadata FROM audit_logs WHERE eventType = 'EXAM_NETWORK_DENIED' AND actorId = ?")
      .get(teacher.id) as { actorRole: string; metadata: string } | undefined;
    assert.ok(audit);
    assert.equal(audit!.actorRole, 'teacher');
    assert.equal(JSON.parse(audit!.metadata).channel, 'socket');

    socket.disconnect();
  });

  it('allows a student inside the laboratory network to join and receive questions', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);
    const sessionId = seedSession(student.id, examId);

    const login = await loginAgent(app, student.rollNo, student.password);
    const socket = await connectAuthenticated(cookieHeader(login.res));

    const questionPromise = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    const payload = await questionPromise;
    assert.ok(payload.question);
    assert.equal(payload.question.correctOption, undefined);

    socket.disconnect();
  });

  it('re-evaluates policy on student examination events after connection', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);
    const sessionId = seedSession(student.id, examId);

    const login = await loginAgent(app, student.rollNo, student.password);
    const socket = await connectAuthenticated(cookieHeader(login.res));

    const error = await withProduction(async () => {
      const errorPromise = waitFor<{ code: string }>(socket, 'auth:error');
      socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
      return errorPromise;
    });
    assert.equal(error.code, 'EXAM_UNAUTHORIZED_NETWORK');

    const row = db.prepare('SELECT socketId FROM exam_sessions WHERE id = ?').get(sessionId) as {
      socketId: string | null;
    };
    assert.equal(row.socketId, null);

    socket.disconnect();
  });

  it('requires an approved device credential when the inventory is active', async () => {
    const admin = await seedUser({ role: 'admin' });
    const secret = 'socket-device-credential-0123456789abcdef';
    const device = await createDevice(
      {
        deviceId: 'LAB-SOCKET-01',
        name: 'Socket Lab PC',
        labRoom: 'Lab A',
        assignedIp: '10.20.5.31',
        credential: secret,
      },
      admin.id
    );
    await approveDevice(device.id, admin.id);

    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id, 'active');
    seedQuestion(examId);
    const sessionId = seedSession(student.id, examId);
    const login = await loginAgent(app, student.rollNo, student.password);

    const withoutDevice = connect(cookieHeader(login.res));
    const denied = waitFor<Error>(withoutDevice, 'connect_error');
    withoutDevice.connect();
    assert.equal((await denied).message, 'DEVICE_UNAUTHORIZED');
    withoutDevice.disconnect();

    const socket = connect(cookieHeader(login.res), {
      'x-device-id': device.deviceId,
      'x-device-credential': secret,
    });
    const connected = waitFor(socket, 'connect');
    socket.connect();
    await connected;

    const question = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    assert.ok((await question).question);

    // Revocation applies to an already-open socket on the next exam event.
    revokeDevice(device.id, admin.id);
    const error = waitFor<{ code: string }>(socket, 'auth:error');
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    assert.equal((await error).code, 'EXAM_DEVICE_UNAUTHORIZED');

    socket.disconnect();
  });
});
