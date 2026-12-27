import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app';
import { isMobileOrTabletUserAgent } from '../src/middleware/labWorkstation';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

const INSIDE = '10.20.5.7';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

function via(req: any, ip: string) {
  return req.set('X-Forwarded-For', ip);
}

async function fixture() {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  seedQuestion(examId);
  const student = await seedUser();
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(crypto.randomUUID(), examId, student.id, teacher.id);
  const sessionId = seedSession(student.id, examId);
  const { agent } = await loginAgent(app, student.rollNo, student.password);
  return { teacher, examId, sessionId, student, agent };
}

describe('Laboratory workstation enforcement', () => {
  it('detects mobile and tablet user agents only', () => {
    assert.equal(isMobileOrTabletUserAgent(IPHONE_UA), true);
    assert.equal(isMobileOrTabletUserAgent(IPAD_UA), true);
    assert.equal(isMobileOrTabletUserAgent(ANDROID_UA), true);
    assert.equal(isMobileOrTabletUserAgent(DESKTOP_UA), false);
    assert.equal(isMobileOrTabletUserAgent('node-superagent/8.0.0'), false);
    assert.equal(isMobileOrTabletUserAgent(undefined), false);
  });

  it('denies a phone inside the laboratory network', async () => {
    const { examId, agent } = await fixture();

    const denied = await via(agent.get(`/api/exam/${examId}`).set('User-Agent', IPHONE_UA), INSIDE);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'EXAM_WORKSTATION_REQUIRED');
    assert.equal(JSON.stringify(denied.body).includes('iPhone'), false);
  });

  it('denies a tablet and honours the mobile client hint', async () => {
    const { examId, sessionId, agent } = await fixture();

    const tablet = await via(agent.get(`/api/exam/${examId}`).set('User-Agent', IPAD_UA), INSIDE);
    assert.equal(tablet.status, 403);
    assert.equal(tablet.body.code, 'EXAM_WORKSTATION_REQUIRED');

    const hinted = await via(
      agent.get(`/api/exam/session/${sessionId}`).set('User-Agent', DESKTOP_UA).set('Sec-CH-UA-Mobile', '?1'),
      INSIDE
    );
    assert.equal(hinted.status, 403);
    assert.equal(hinted.body.code, 'EXAM_WORKSTATION_REQUIRED');
  });

  it('allows a desktop browser inside the laboratory network', async () => {
    const { examId, sessionId, agent } = await fixture();

    assert.equal((await via(agent.get(`/api/exam/${examId}`).set('User-Agent', DESKTOP_UA), INSIDE)).status, 200);
    assert.equal(
      (await via(agent.get(`/api/exam/session/${sessionId}`).set('User-Agent', DESKTOP_UA), INSIDE)).status,
      200
    );
  });

  it('does not restrict teacher supervision from a mobile browser', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const examId = seedExam(teacher.id, 'active');
    const login = await loginAgent(app, teacher.rollNo, teacher.password);

    const res = await via(login.agent.get(`/api/exam/${examId}/sessions`).set('User-Agent', IPHONE_UA), INSIDE);
    assert.equal(res.status, 200);
  });

  it('records the denial in the audit log', async () => {
    const { examId, student, agent } = await fixture();
    await via(agent.get(`/api/exam/${examId}`).set('User-Agent', ANDROID_UA), INSIDE);

    const row = db
      .prepare("SELECT actorRole, metadata FROM audit_logs WHERE eventType = 'EXAM_WORKSTATION_DENIED' AND actorId = ?")
      .get(student.id) as { actorRole: string; metadata: string } | undefined;

    assert.ok(row);
    assert.equal(row!.actorRole, 'student');
    const metadata = JSON.parse(row!.metadata);
    assert.equal(metadata.channel, 'rest');
    assert.equal(metadata.reason, 'MOBILE_OR_TABLET');
  });
});
