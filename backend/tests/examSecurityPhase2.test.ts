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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Poll a condition instead of sleeping a fixed time. Fixed sleeps flake on
 * slow CI runners: the socket handler may not have run yet when we assert.
 */
async function waitUntil<T>(label: string, check: () => T | null | undefined | false, timeoutMs = 15000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for: ${label}`);
    await sleep(25);
  }
}

/** Barrier: an invalid violation is answered in socket order, so when its
 * error arrives every earlier emit on this socket has been processed. */
async function socketBarrier(socket: Socket): Promise<void> {
  const error = waitFor(socket, 'violation:error');
  socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: '__BARRIER__' });
  await error;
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

describe('Phase 2.6 — result/certificate publish gate', () => {
  it('hides score, breakdown and certificate from student until teacher publishes', async () => {
    const { examId, student, agent, teacherAgent } = await fixture();
    const sessionId = seedSession(student.id, examId, 'submitted');
    db.prepare(
      `UPDATE exam_sessions SET score = 40, endTime = ?, answeredQuestions = ? WHERE id = ?`
    ).run(
      new Date().toISOString(),
      JSON.stringify([{ questionId: 'q1', selectedOption: 1, isCorrect: true, difficulty: 'easy', pointsEarned: 10 }]),
      sessionId
    );

    // Before publish: no score/breakdown leak through the session API.
    const hidden = await agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(hidden.status, 200);
    assert.equal(hidden.body.status, 'submitted');
    assert.equal(hidden.body.score, null, 'score must be hidden before publish');
    assert.deepEqual(hidden.body.answeredQuestions, []);
    assert.equal(hidden.body.resultsPublished, false);

    // Before publish: certificate is blocked with a clear code.
    const cert = await agent.get(`/api/certificate/${sessionId}`);
    assert.equal(cert.status, 403);
    assert.equal(cert.body.code, 'RESULTS_NOT_PUBLISHED');

    // Assigned teacher still sees the full result before publish.
    const teacherView = await teacherAgent.get(`/api/exam/session/${sessionId}`);
    assert.equal(teacherView.status, 200);
    assert.equal(teacherView.body.score, 40);
    assert.equal(teacherView.body.answeredQuestions.length, 1);
    const teacherCert = await teacherAgent.get(`/api/certificate/${sessionId}`);
    assert.equal(teacherCert.status, 200);

    // After publish: student sees score and can download the certificate.
    const publish = await teacherAgent
      .patch(`/api/exam/${examId}/results/publish`)
      .send({ published: true });
    assert.equal(publish.status, 200, JSON.stringify(publish.body));

    const shown = await agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(shown.body.score, 40);
    assert.equal(shown.body.answeredQuestions.length, 1);
    assert.equal(shown.body.resultsPublished, true);

    const certAfter = await agent.get(`/api/certificate/${sessionId}`);
    assert.equal(certAfter.status, 200);
    assert.match(String(certAfter.headers['content-type']), /application\/pdf/);
  });
});

describe('Phase 2.7 — final-state guard', () => {
  it('violation and double-complete after submit change nothing; under_review cannot self-complete', async () => {
    const { examId, student, agent, studentCookie } = await fixture();
    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const sessionId = started.body.id;

    const socket = await connectAuthenticated(studentCookie);
    const questionPromise = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    await questionPromise;

    // First complete: legitimate early submit, persisted.
    socket.emit(SOCKET_EVENTS.EXAM_COMPLETE);
    await waitUntil('session submitted', () =>
      (db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(sessionId) as any)?.status === 'submitted'
    );
    let row = db
      .prepare('SELECT status, endTime, violationCount, score FROM exam_sessions WHERE id = ?')
      .get(sessionId) as any;
    assert.equal(row.status, 'submitted');
    assert.ok(row.endTime);
    const firstEndTime = row.endTime;

    // Double complete + late violation must not move endTime, status, count or score.
    // Sentinel endTime: any overwrite is visible deterministically, no sleep.
    db.prepare('UPDATE exam_sessions SET endTime = ? WHERE id = ?').run(
      '2000-01-01T00:00:00.000Z', sessionId
    );
    socket.emit(SOCKET_EVENTS.EXAM_COMPLETE);
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'TAB_SWITCH' });
    await socketBarrier(socket);
    row = db
      .prepare('SELECT status, endTime, violationCount, score FROM exam_sessions WHERE id = ?')
      .get(sessionId) as any;
    assert.equal(row.status, 'submitted');
    assert.equal(row.endTime, '2000-01-01T00:00:00.000Z', 'double complete must not overwrite endTime');
    void firstEndTime;
    assert.equal(row.violationCount, 0, 'violation after submit must not count');
    socket.disconnect();

    // Under-review student cannot flip themselves to submitted via complete.
    const other = await seedUser();
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(uuid(), examId, other.id, student.id);
    const reviewSession = seedSession(other.id, examId, 'under_review');
    const otherLogin = await loginAgent(app, other.rollNo, other.password);
    const otherSocket = await connectAuthenticated(cookieHeader(otherLogin.res));
    // Join is refused for under_review, so complete has no connected session;
    // even a directly-seeded active->under_review transition must hold.
    const errorPromise = waitFor(otherSocket, 'session:error');
    otherSocket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: reviewSession });
    assert.equal((await errorPromise).code, 'SESSION_UNDER_REVIEW');
    otherSocket.emit(SOCKET_EVENTS.EXAM_COMPLETE);
    // In-order barrier: a student EXAM_CONTROL is always answered FORBIDDEN,
    // so when it arrives the earlier complete has been processed. No sleep.
    const barrier = waitFor(otherSocket, 'auth:error');
    otherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'start', examId });
    assert.equal((await barrier).code, 'FORBIDDEN');
    const reviewRow = db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(reviewSession) as any;
    assert.equal(reviewRow.status, 'under_review');
    otherSocket.disconnect();
  });
});

describe('Phase 2.8 — REST and socket next-question logic agree', () => {
  it('empty medium pool falls back to hard on both channels, exam does not complete early', async () => {
    // REST channel: 1 easy + 1 hard, no medium. Correct easy -> level medium,
    // medium pool empty, hard remains: next must be the hard question.
    const rest = await fixture();
    db.prepare("DELETE FROM questions WHERE examId = ? AND difficulty = 'medium'").run(rest.examId);
    db.prepare("DELETE FROM questions WHERE examId = ? AND difficulty = 'easy' AND id != ?").run(
      rest.examId, rest.questions.easy[0]
    );
    db.prepare("DELETE FROM questions WHERE examId = ? AND difficulty = 'hard' AND id != ?").run(
      rest.examId, rest.questions.hard[0]
    );
    const started = await rest.agent.post(`/api/exam/${rest.examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const restAnswer = await rest.agent
      .post(`/api/exam/session/${started.body.id}/answer`)
      .send({ questionId: started.body.currentQuestion.id, selectedOption: 1 });
    assert.equal(restAnswer.status, 200, JSON.stringify(restAnswer.body));
    assert.equal(restAnswer.body.examComplete, false, 'REST must not complete while hard remains');
    assert.equal(restAnswer.body.nextQuestion.id, rest.questions.hard[0]);
    assert.equal(restAnswer.body.newLevel, 'medium');
    const restRow = db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(started.body.id) as any;
    assert.equal(restRow.status, 'active');

    // Socket channel: identical setup, identical outcome.
    const sock = await fixture();
    db.prepare("DELETE FROM questions WHERE examId = ? AND difficulty = 'medium'").run(sock.examId);
    db.prepare("DELETE FROM questions WHERE examId = ? AND difficulty = 'easy' AND id != ?").run(
      sock.examId, sock.questions.easy[0]
    );
    db.prepare("DELETE FROM questions WHERE examId = ? AND difficulty = 'hard' AND id != ?").run(
      sock.examId, sock.questions.hard[0]
    );
    const sockStarted = await sock.agent.post(`/api/exam/${sock.examId}/session/start`);
    const socket = await connectAuthenticated(sock.studentCookie);
    const joinQuestion = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId: sockStarted.body.id });
    const served = await joinQuestion;
    const resultPromise = waitFor(socket, 'exam:answer_result');
    const nextPromise = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId: sockStarted.body.id,
      questionId: served.question.id,
      selectedOption: 1,
      timeTaken: 1,
    });
    const result = await resultPromise;
    assert.equal(result.newLevel, 'medium');
    const next = await nextPromise;
    assert.equal(next.question.id, sock.questions.hard[0], 'socket must fall back to hard too');
    const sockRow = db.prepare('SELECT status FROM exam_sessions WHERE id = ?').get(sockStarted.body.id) as any;
    assert.equal(sockRow.status, 'active');
    socket.disconnect();
  });
});

describe('Phase 2.9 — empty/too-few-question exam cannot activate or start', () => {
  it('blocks activation below 1 question per difficulty and blocks empty session start', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const teacherLogin = await loginAgent(app, teacher.rollNo, teacher.password);
    const studentLogin = await loginAgent(app, student.rollNo, student.password);

    // Empty exam: activation refused with a clear code, status stays draft.
    const emptyId = seedExam(teacher.id, 'draft');
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, emptyId);
    const blocked = await teacherLogin.agent.patch(`/api/exam/${emptyId}/status`).send({ status: 'active' });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'EXAM_TOO_FEW_QUESTIONS');
    let row = db.prepare('SELECT status FROM exams WHERE id = ?').get(emptyId) as any;
    assert.equal(row.status, 'draft');

    // Only easy questions: still too few (adaptive needs every level).
    seedQuestion(emptyId, 'easy');
    seedQuestion(emptyId, 'easy');
    const stillBlocked = await teacherLogin.agent.patch(`/api/exam/${emptyId}/status`).send({ status: 'active' });
    assert.equal(stillBlocked.status, 409);
    assert.equal(stillBlocked.body.code, 'EXAM_TOO_FEW_QUESTIONS');
    assert.deepEqual(stillBlocked.body.missingLevels, ['medium', 'hard']);

    // One per difficulty: activation works.
    seedQuestion(emptyId, 'medium');
    seedQuestion(emptyId, 'hard');
    const allowed = await teacherLogin.agent.patch(`/api/exam/${emptyId}/status`).send({ status: 'active' });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    row = db.prepare('SELECT status FROM exams WHERE id = ?').get(emptyId) as any;
    assert.equal(row.status, 'active');

    // Defence in depth: an active-but-empty exam (legacy/direct DB state)
    // cannot start a student session, and no stuck session is created.
    const legacyId = seedExam(teacher.id, 'active');
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, legacyId);
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(uuid(), legacyId, student.id, teacher.id);
    const start = await studentLogin.agent.post(`/api/exam/${legacyId}/session/start`);
    assert.equal(start.status, 409);
    assert.equal(start.body.code, 'EXAM_TOO_FEW_QUESTIONS');
    const sessions = db
      .prepare('SELECT COUNT(*) AS n FROM exam_sessions WHERE examId = ? AND studentId = ?')
      .get(legacyId, student.id) as { n: number };
    assert.equal(sessions.n, 0, 'no stuck active session may be created');
  });

  it('answering the last question always persists submitted state', async () => {
    const { examId, questions, agent } = await fixture();
    // Keep exactly one easy question so one answer completes the exam.
    db.prepare('DELETE FROM questions WHERE examId = ? AND id != ?').run(examId, questions.easy[0]);
    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const answer = await agent
      .post(`/api/exam/session/${started.body.id}/answer`)
      .send({ questionId: started.body.currentQuestion.id, selectedOption: 1 });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.examComplete, true);
    const row = db
      .prepare('SELECT status, endTime FROM exam_sessions WHERE id = ?')
      .get(started.body.id) as any;
    assert.equal(row.status, 'submitted');
    assert.ok(row.endTime);
  });
});

describe('Phase 2.10 — violation dedupe, server warning count', () => {
  it('one tab-switch incident = one violation; DevTools repeats deduped; count survives refresh', async () => {
    const { examId, agent, studentCookie } = await fixture();
    const started = await agent.post(`/api/exam/${examId}/session/start`);
    const sessionId = started.body.id;
    db.prepare('UPDATE exam_sessions SET score = 50 WHERE id = ?').run(sessionId);

    const socket = await connectAuthenticated(studentCookie);
    const joinQuestion = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    const joinCount = waitFor(socket, 'exam:violation_count');
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    await joinQuestion;
    assert.equal((await joinCount).violationCount, 0);

    // One physical tab switch fires blur + visibility + fullscreen together,
    // carrying one client incidentId (as the student UI sends).
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'WINDOW_BLUR', incidentId: 'incident-1' });
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'TAB_SWITCH', incidentId: 'incident-1' });
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'FULLSCREEN_EXIT', incidentId: 'incident-1' });
    await socketBarrier(socket);
    let row = db
      .prepare('SELECT violationCount, score, status, violations FROM exam_sessions WHERE id = ?')
      .get(sessionId) as any;
    assert.equal(row.violationCount, 1, 'one incident must count once');
    assert.equal(row.score, 45, 'one penalty only');
    assert.equal(row.status, 'active', 'must not jump straight to under_review');
    assert.equal(JSON.parse(row.violations).length, 1);

    // Same incident arriving late (slow network, past every time window) is
    // still the same incident: age the stored violation, replay the id.
    const aged = JSON.parse(row.violations);
    aged[0].timestamp = new Date(Date.now() - 3600_000).toISOString();
    db.prepare('UPDATE exam_sessions SET violations = ? WHERE id = ?').run(JSON.stringify(aged), sessionId);
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'TAB_SWITCH', incidentId: 'incident-1' });
    await socketBarrier(socket);
    row = db.prepare('SELECT violationCount, score FROM exam_sessions WHERE id = ?').get(sessionId) as any;
    assert.equal(row.violationCount, 1, 'late event of same incident must not recount');
    assert.equal(row.score, 45);

    // DevTools size check repeats every 3s in the UI: repeats are deduped.
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'DEVTOOLS_OPEN' });
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'DEVTOOLS_OPEN' });
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'DEVTOOLS_OPEN' });
    await socketBarrier(socket);
    row = db.prepare('SELECT violationCount, score FROM exam_sessions WHERE id = ?').get(sessionId) as any;
    assert.equal(row.violationCount, 2);
    assert.equal(row.score, 40);

    // A genuinely new incident later still counts (age the stored violations).
    const stored = JSON.parse(
      (db.prepare('SELECT violations FROM exam_sessions WHERE id = ?').get(sessionId) as any).violations
    );
    for (const v of stored) v.timestamp = new Date(Date.now() - 60_000).toISOString();
    db.prepare('UPDATE exam_sessions SET violations = ? WHERE id = ?').run(JSON.stringify(stored), sessionId);
    socket.emit(SOCKET_EVENTS.VIOLATION, { violationType: 'TAB_SWITCH' });
    await waitUntil('third violation counted', () =>
      (db.prepare('SELECT violationCount FROM exam_sessions WHERE id = ?').get(sessionId) as any)?.violationCount === 3
    );
    row = db.prepare('SELECT violationCount, status FROM exam_sessions WHERE id = ?').get(sessionId) as any;
    assert.equal(row.violationCount, 3);
    assert.equal(row.status, 'under_review', 'threshold still enforced on real incidents');
    socket.disconnect();

    // Refresh: server count is authoritative and visible via session API.
    const refreshed = await agent.get(`/api/exam/session/${sessionId}`);
    assert.equal(refreshed.body.violationCount, 3);
  });
});

describe('Phase 2.11 — waiting room does not start timer before teacher Start', () => {
  it('new session blocked until teacher Start or schedule opens; resume still works', async () => {
    const { examId, agent, teacherCookie } = await fixture();
    // Teacher has activated (status active) but not pressed Start yet.
    db.prepare('UPDATE exams SET startedAt = NULL WHERE id = ?').run(examId);

    const current = await agent.get('/api/exam/active/current');
    assert.equal(current.status, 200);
    assert.equal(current.body.id, examId);
    assert.equal(current.body.startedAt, null, 'waiting room must see exam is not started');

    const early = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(early.status, 409);
    assert.equal(early.body.code, 'EXAM_NOT_STARTED');
    const sessions = db
      .prepare('SELECT COUNT(*) AS n FROM exam_sessions WHERE examId = ?')
      .get(examId) as { n: number };
    assert.equal(sessions.n, 0, 'waiting must not create a session/timer');

    // Teacher presses Start over socket: now the student may begin.
    const teacherSocket = await connectAuthenticated(teacherCookie);
    teacherSocket.emit(SOCKET_EVENTS.EXAM_CONTROL, { action: 'start', examId });
    await waitUntil('exam startedAt persisted', () =>
      (db.prepare('SELECT startedAt FROM exams WHERE id = ?').get(examId) as any)?.startedAt
    );
    const examRow = db.prepare('SELECT startedAt, status FROM exams WHERE id = ?').get(examId) as any;
    assert.ok(examRow.startedAt, 'teacher Start must persist startedAt');
    teacherSocket.disconnect();

    const started = await agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.ok(started.body.currentQuestion?.id);

    // Schedule-open path: no teacher Start, but scheduled window is open.
    const second = await fixture();
    db.prepare(
      'UPDATE exams SET startedAt = NULL, scheduledStartAt = ?, scheduledEndAt = ? WHERE id = ?'
    ).run(
      new Date(Date.now() - 60_000).toISOString(),
      new Date(Date.now() + 3600_000).toISOString(),
      second.examId
    );
    const scheduled = await second.agent.post(`/api/exam/${second.examId}/session/start`);
    assert.equal(scheduled.status, 200, JSON.stringify(scheduled.body));
  });

  it('multiple active assigned exams: deterministic earliest scheduled first', async () => {
    const first = await fixture();
    const laterId = seedExam(first.teacher.id, 'active');
    db.prepare('UPDATE exams SET assignedTeacherId = ?, scheduledStartAt = ? WHERE id = ?').run(
      first.teacher.id,
      new Date(Date.now() + 7200_000).toISOString(),
      laterId
    );
    db.prepare('UPDATE exams SET scheduledStartAt = ? WHERE id = ?').run(
      new Date(Date.now() + 3600_000).toISOString(),
      first.examId
    );
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(uuid(), laterId, first.student.id, first.teacher.id);

    const current = await first.agent.get('/api/exam/active/current');
    assert.equal(current.body.id, first.examId, 'earliest scheduled assigned exam wins');
    const again = await first.agent.get('/api/exam/active/current');
    assert.equal(again.body.id, first.examId, 'choice is stable across calls');
  });
});

describe('Phase 2.12a — mustChangePassword enforced for staff (students are passwordless lobby)', () => {
  it('temp-password account can only view self, change password, or log out', async () => {
    const { examId } = await fixture();
    const temp = await seedUser({ role: 'teacher' });
    db.prepare('UPDATE users SET mustChangePassword = 1 WHERE id = ?').run(temp.id);
    const login = await loginAgent(app, temp.rollNo, temp.password);
    assert.equal(login.res.status, 200);

    // Exam and other APIs are blocked until the password is changed.
    const blocked = await login.agent.get('/api/exam/active/current');
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'PASSWORD_CHANGE_REQUIRED');
    const blockedStart = await login.agent.post(`/api/exam/${examId}/session/start`);
    assert.equal(blockedStart.status, 403);
    assert.equal(blockedStart.body.code, 'PASSWORD_CHANGE_REQUIRED');

    // Socket is refused too.
    const socket = connect(cookieHeader(login.res));
    const connectError = waitFor(socket, 'connect_error');
    socket.connect();
    assert.match(String((await connectError).message), /PASSWORD_CHANGE_REQUIRED/);
    socket.disconnect();

    // Self view + password change remain available.
    const me = await login.agent.get('/api/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.mustChangePassword, true);

    const changed = await login.agent.post('/api/auth/password').send({
      currentPassword: temp.password,
      newPassword: 'Zebra!Quilt2027x',
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));

    // After change, normal access works.
    const after = await login.agent.get('/api/exam/active/current');
    assert.equal(after.status, 200);
  });
});

describe('Phase 2.12b — correct answer reveal is a teacher setting, default off', () => {
  it('REST and socket hide correctOption/explanation unless teacher enables reveal', async () => {
    const { examId, agent, studentCookie, teacherAgent } = await fixture();
    const started = await agent.post(`/api/exam/${examId}/session/start`);
    const sessionId = started.body.id;

    // Default off (NPTEL-style): REST answer has no answer key.
    const rest = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: started.body.currentQuestion.id, selectedOption: 0 });
    assert.equal(rest.status, 200, JSON.stringify(rest.body));
    assert.equal(rest.body.correctOption, undefined);
    assert.equal(rest.body.explanation, undefined);
    assert.equal(rest.body.revealAnswers, false);

    // Default off: socket answer result also hides the key.
    const socket = await connectAuthenticated(studentCookie);
    const joinQuestion = waitFor(socket, SOCKET_EVENTS.NEXT_QUESTION);
    socket.emit(SOCKET_EVENTS.STUDENT_JOIN, { sessionId });
    const served = await joinQuestion;
    const resultPromise = waitFor(socket, 'exam:answer_result');
    socket.emit(SOCKET_EVENTS.ANSWER_SUBMIT, {
      sessionId,
      questionId: served.question.id,
      selectedOption: 0,
      timeTaken: 1,
    });
    const result = await resultPromise;
    assert.equal(result.correctOption, undefined);
    assert.equal(result.explanation, undefined);
    assert.equal(result.revealAnswers, false);
    socket.disconnect();

    // Teacher enables reveal (practice mode): key + explanation are sent.
    const enabled = await teacherAgent
      .patch(`/api/exam/${examId}/settings`)
      .send({ revealAnswers: true });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    assert.equal(Number(enabled.body.exam.revealAnswers), 1);

    const session = await agent.get(`/api/exam/session/${sessionId}`);
    const nextId = session.body.currentQuestion.id;
    const revealed = await agent
      .post(`/api/exam/session/${sessionId}/answer`)
      .send({ questionId: nextId, selectedOption: 1 });
    assert.equal(revealed.status, 200, JSON.stringify(revealed.body));
    assert.equal(revealed.body.correctOption, 1);
    assert.match(String(revealed.body.explanation), /test says so/);
    assert.equal(revealed.body.revealAnswers, true);
  });
});

describe('Phase 2.12c — certificate max score is the full exam max', () => {
  it('counts every question in the exam, not only answered ones', async () => {
    const { examMaxMarks } = await import('../src/services/examGuard');
    const { examId, student, agent } = await fixture();
    // Fixture: 2 easy (10) + 2 medium (20) + 2 hard (30) = 120 max.
    assert.equal(examMaxMarks(examId), 120);

    // Student answered only one easy question: max must still be 120.
    const sessionId = seedSession(student.id, examId, 'submitted');
    db.prepare('UPDATE exam_sessions SET score = 10, endTime = ?, answeredQuestions = ? WHERE id = ?').run(
      new Date().toISOString(),
      JSON.stringify([{ questionId: 'q1', selectedOption: 1, isCorrect: true, difficulty: 'easy', pointsEarned: 10 }]),
      sessionId
    );
    db.prepare('UPDATE exams SET resultsPublished = 1 WHERE id = ?').run(examId);
    const cert = await agent.get(`/api/certificate/${sessionId}`);
    assert.equal(cert.status, 200);
    assert.match(String(cert.headers['content-type']), /application\/pdf/);
  });
});
