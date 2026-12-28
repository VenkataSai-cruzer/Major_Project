import './setup';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { io as ioClient, Socket } from 'socket.io-client';
import { randomUUID as uuid } from 'node:crypto';
import { createServer } from '../src/app';
import { SOCKET_EVENTS } from '../src/lib/socketEvents';
import { cookieHeader, db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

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

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  for (const socket of openSockets) socket.disconnect();
  await new Promise<void>((resolve) => io.close(() => resolve()));
});

/** Active exam, assigned teacher, eligible signed-in student, 2 questions per level. */
async function fixture() {
  const teacher = await seedUser({ role: 'teacher' });
  const student = await seedUser();
  const examId = seedExam(teacher.id, 'active');
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
  const questions = {
    easy: [seedQuestion(examId, 'easy'), seedQuestion(examId, 'easy')],
    medium: [seedQuestion(examId, 'medium'), seedQuestion(examId, 'medium')],
    hard: [seedQuestion(examId, 'hard'), seedQuestion(examId, 'hard')],
  };
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, student.id, teacher.id);
  const studentLogin = await loginAgent(app, student.rollNo, student.password);
  const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
  return {
    teacher,
    student,
    examId,
    questions,
    agent: studentLogin.agent,
    studentCookie: cookieHeader(studentLogin.res),
    teacherAgent: teacherLogin.agent,
    teacherCookie: cookieHeader(teacherLogin.res),
  };
}

describe('Phase 1.1 — only the served question can be answered', () => {
  it('rejects an unserved hard question over REST and accepts the served one', async () => {
    const { examId, questions, agent } = await fixture();

    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const sessionId = started.body.id;
    const served = started.body.currentQuestion;
    assert.ok(served?.id, 'start must serve the first question');
    assert.equal(served.difficulty, 'easy');
    assert.equal(served.correctOption, undefined);

    // The exploit: answer a hard question that was never served.
    const exploit = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: questions.hard[0], selectedOption: 1 });
    assert.equal(exploit.status, 403);
    assert.equal(exploit.body.code, 'QUESTION_NOT_SERVED');

    const row = db
      .prepare('SELECT score, answeredQuestions, currentQuestionId FROM exam_sessions WHERE id = ?')
      .get(sessionId) as { score: number; answeredQuestions: string; currentQuestionId: string };
    assert.equal(row.score, 0);
    assert.deepEqual(JSON.parse(row.answeredQuestions), []);
    assert.equal(row.currentQuestionId, served.id);

    // Normal flow still works, and the next served question is the only answerable one.
    const answer = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: served.id, selectedOption: 1 });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.isCorrect, true);
    assert.ok(answer.body.nextQuestion?.id);
    assert.equal(answer.body.nextQuestion.difficulty, 'medium');

    const stale = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: questions.easy[0] === served.id ? questions.easy[1] : questions.easy[0], selectedOption: 1 });
    assert.equal(stale.status, 403);
    assert.equal(stale.body.code, 'QUESTION_NOT_SERVED');
  });

  it('serves the same question on refresh and rejects unserved answers over socket', async () => {
    const { examId, student, questions, agent, studentCookie } = await fixture();
    const sessionId = seedSession(student.id, examId, 'active');

    const first = await agent.get(`/api/questions/next/${sessionId}`);
    assert.equal(first.status, 200);
    const second = await agent.get(`/api/questions/next/${sessionId}`);
    assert.equal(second.body.question.id, first.body.question.id, 'refresh must not swap the question');

    const socket = await connectAuthenticated(studentCookie);
    const questionPromise = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    const joined = await questionPromise;
    assert.equal(joined.question.id, first.body.question.id);

    const errorPromise = waitFor(socket, 'answer:error');
    socket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId,
      questionId: questions.hard[0],
      selectedOption: 1,
      timeTaken: 1,
    });
    const error = await errorPromise;
    assert.equal(error.code, 'QUESTION_NOT_SERVED');

    const resultPromise = waitFor(socket, 'exam:answer_result');
    socket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId,
      questionId: first.body.question.id,
      selectedOption: 1,
      timeTaken: 1,
    });
    const result = await resultPromise;
    assert.equal(result.isCorrect, true);
    socket.disconnect();
  });
});

describe('Phase 1.2 — no question bank for students, eligibility on exam reads', () => {
  it('blocks ineligible student from exam detail and active/current', async () => {
    const { examId, teacher, agent } = await fixture();
    const outsider = await seedUser();
    const outsiderLogin = await loginAgent(app, outsider.rollNo, outsider.password);

    const detail = await outsiderLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(detail.status, 403);
    assert.equal(detail.body.code, 'EXAM_UNASSIGNED');
    assert.equal(JSON.stringify(detail.body).includes('correct test answer'), false);

    const current = await outsiderLogin.agent.get('/api/exam/active/current');
    assert.equal(current.status, 200);
    assert.equal(current.body, null, 'ineligible student must not learn the active exam');

    // Eligible student: metadata only, empty bank, correct count.
    const own = await agent.get(`/api/exam/${examId}`);
    assert.equal(own.status, 200);
    assert.deepEqual(own.body.questions, []);
    assert.equal(own.body.questionCount, 6);
    const ownCurrent = await agent.get('/api/exam/active/current');
    assert.equal(ownCurrent.body.id, examId);

    // Another teacher gets no answer key either.
    const otherTeacher = await seedUser({ role: 'teacher' });
    const otherLogin = await loginAgent(app, otherTeacher.rollNo, otherTeacher.password);
    const otherView = await otherLogin.agent.get(`/api/exam/${examId}`);
    assert.equal(otherView.status, 403);
    void teacher;
  });
});

describe('Phase 1.3 — single-window lease', () => {
  it('blocks a second login and a second socket, allows recovery after lease expiry', async () => {
    const { examId, student, agent, studentCookie, teacherCookie } = await fixture();

    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200);
    const sessionId = started.body.id;

    // Second login (another browser/system) cannot start/resume the same exam.
    // Pin the lease fresh: on a slow runner the 30s TTL could otherwise expire
    // between start and this assertion and the block would correctly lift.
    db.prepare('UPDATE exam_sessions SET leaseExpiresAt = ? WHERE id = ?').run(Date.now() + 30_000, sessionId);
    const secondLogin = await loginAgent(app, student.rollNo, student.password);
    db.prepare('UPDATE exam_sessions SET leaseExpiresAt = ? WHERE id = ?').run(Date.now() + 30_000, sessionId);
    const blockedStart = await secondLogin.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(blockedStart.status, 409);
    assert.equal(blockedStart.body.code, 'EXAM_SESSION_ACTIVE_ELSEWHERE');

    // First window joins; second socket (same login, second tab) is blocked
    // and the teacher gets a security alert.
    const teacherSocket = await connectAuthenticated(teacherCookie);
    const firstSocket = await connectAuthenticated(studentCookie);
    const questionPromise = waitFor(firstSocket, SOCKET_EVENTS.NEXT_QUESTION);
    firstSocket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    await questionPromise;

    const secondSocket = await connectAuthenticated(studentCookie);
    db.prepare('UPDATE exam_sessions SET leaseExpiresAt = ? WHERE id = ?').run(Date.now() + 30_000, sessionId);
    const alertPromise = waitFor(teacherSocket, 'teacher:security_alert');
    const errorPromise = waitFor(secondSocket, 'session:error');
    secondSocket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    assert.equal((await errorPromise).code, 'EXAM_SESSION_ACTIVE_ELSEWHERE');
    const alert = await alertPromise;
    assert.equal(alert.type, 'DOUBLE_SESSION');
    assert.equal(alert.studentId, student.id);

    // Crash/spare-system recovery: first window drops, lease grace expires,
    // then the second login may resume the same session and question.
    const servedBefore = started.body.currentQuestion.id;
    firstSocket.disconnect();
    secondSocket.disconnect();
    teacherSocket.disconnect();
    db.prepare('UPDATE exam_sessions SET leaseExpiresAt = ? WHERE id = ?').run(Date.now() - 1000, sessionId);

    const recovered = await secondLogin.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
    assert.equal(recovered.body.id, sessionId);
    assert.equal(recovered.body.currentQuestion.id, servedBefore);
  });
});

describe('Phase 1.4 — under-review never self-resumes', () => {
  it('blocks start and socket join until assigned teacher releases', async () => {
    const { examId, agent, studentCookie, teacherAgent } = await fixture();
    const started = await agent.post(`/api/exam/${examId}/session/start`);
    const sessionId = started.body.id;
    db.prepare("UPDATE exam_sessions SET status = 'under_review', violationCount = 3 WHERE id = ?").run(sessionId);

    const resume = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(resume.status, 409);
    assert.equal(resume.body.code, 'SESSION_UNDER_REVIEW');
    let row = db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(sessionId) as { status: string };
    assert.equal(row.status, 'under_review', 'refresh/start must not flip status to active');

    const socket = await connectAuthenticated(studentCookie);
    const errorPromise = waitFor(socket, 'session:error');
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    assert.equal((await errorPromise).code, 'SESSION_UNDER_REVIEW');
    row = db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(sessionId) as { status: string };
    assert.equal(row.status, 'under_review');
    socket.disconnect();

    const otherTeacher = await seedUser({ role: 'teacher' });
    const otherLogin = await loginAgent(app, otherTeacher.rollNo, otherTeacher.password);
    const denied = await otherLogin.agent.post(`/api/exam/session/${sessionId}/release`);
    assert.equal(denied.status, 403);

    const released = await teacherAgent.post(`/api/exam/session/${sessionId}/release`);
    assert.equal(released.status, 200, JSON.stringify(released.body));
    assert.equal(released.body.status, 'active');

    const resumed = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.id, sessionId);
  });
});

describe('Phase 1.5 — teacher pause/stop enforced on the server', () => {
  it('rejects answers while paused, gives pause time back, stop finalizes', async () => {
    const { examId, agent, studentCookie, teacherCookie } = await fixture();
    const started = await agent.post(`/api/exam/${examId}/session/start`);
    const sessionId = started.body.id;
    const servedId = started.body.currentQuestion.id;
    const deadlineBefore = Date.parse(started.body.deadlineAt);

    const studentSocket = await connectAuthenticated(studentCookie);
    const questionPromise = waitFor(studentSocket, SOCKET_EVENTS.NEXT_QUESTION);
    studentSocket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    await questionPromise;

    // Unassigned teacher cannot pause.
    const otherTeacher = await seedUser({ role: 'teacher' });
    const otherLogin = await loginAgent(app, otherTeacher.rollNo, otherTeacher.password);
    const otherSocket = await connectAuthenticated(cookieHeader(otherLogin.res));
    const deniedPromise = waitFor(otherSocket, 'control:error');
    otherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'pause', examId });
    assert.equal((await deniedPromise).code, 'TEACHER_NOT_ASSIGNED');
    otherSocket.disconnect();

    const teacherSocket = await connectAuthenticated(teacherCookie);
    const pausePromise = waitFor(studentSocket, SOCKET_EVENTS.EXAM_PAUSE);
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'pause', examId });
    await pausePromise;

    const restAnswer = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: servedId, selectedOption: 1 });
    assert.equal(restAnswer.status, 409);
    assert.equal(restAnswer.body.code, 'EXAM_PAUSED');

    const socketError = waitFor(studentSocket, 'answer:error');
    studentSocket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId, questionId: servedId, selectedOption: 1, timeTaken: 1,
    });
    assert.equal((await socketError).code, 'EXAM_PAUSED');

    // Simulate a 60-second pause, then resume: deadline moves by the pause.
    // Bound is measured, not assumed: shift = 60s + time until the resume
    // handler ran, however slow the runner is.
    const pausedAtMs = Date.now() - 60_000;
    db.prepare('UPDATE exams SET controlPausedAt = ? WHERE id = ?').run(
      new Date(pausedAtMs).toISOString(), examId
    );
    const resumePromise = waitFor(studentSocket, SOCKET_EVENTS.EXAM_RESUME);
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'resume', examId });
    await resumePromise;
    const resumedByMs = Date.now();
    const row = db.prepare('SELECT deadlineAt, status FROM exam_sessions WHERE id = ?').get(sessionId) as {
      deadlineAt: string; status: string;
    };
    const shift = Date.parse(row.deadlineAt) - deadlineBefore;
    assert.ok(
      shift >= 60_000 && shift <= resumedByMs - pausedAtMs + 1000,
      `pause time given back, shift=${shift}ms`
    );
    assert.equal(row.status, 'active');

    // Answer works again after resume.
    const answer = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: servedId, selectedOption: 1 });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));

    // Stop finalizes the session on the server; later answers are rejected.
    const stopPromise = waitFor(studentSocket, SOCKET_EVENTS.EXAM_FORCE_SUBMIT);
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'stop', examId });
    await stopPromise;
    const stopped = db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(sessionId) as { status: string };
    assert.equal(stopped.status, 'submitted');
    const examRow = db.prepare('SELECT status, controlState FROM exams WHERE id = ?').get(examId) as {
      status: string; controlState: string;
    };
    assert.equal(examRow.status, 'completed');
    assert.equal(examRow.controlState, 'stopped');

    const late = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: answer.body.nextQuestion.id, selectedOption: 1 });
    assert.ok([400, 409].includes(late.status));

    studentSocket.disconnect();
    teacherSocket.disconnect();
  });
});
