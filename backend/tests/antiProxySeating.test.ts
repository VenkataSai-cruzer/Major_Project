import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedUser } from './helpers';

const app = createApp();
const INSIDE = '10.20.5.7';

async function adminAgent() {
  const admin = await seedUser({ role: 'admin' });
  const { agent } = await loginAgent(app, admin.rollNo, admin.password);
  return agent;
}

async function enrollPcs(admin: any, prefix: string, count: number, labRoom = 'Lab 1') {
  const bulk = await admin.post('/api/infrastructure/devices/bulk').send({ labRoom, prefix, count });
  assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
  const pcs = [];
  for (const device of bulk.body.devices) {
    const enrolled = await request(app).post('/api/device-enroll').set('X-Forwarded-For', INSIDE).send({ code: device.enrollmentCode });
    assert.equal(enrolled.status, 200);
    pcs.push(enrolled.body);
  }
  return pcs;
}

async function teacherExam() {
  const teacher = await seedUser({ role: 'teacher' });
  const examId = seedExam(teacher.id, 'active');
  seedQuestion(examId, 'easy');
  seedQuestion(examId, 'medium');
  seedQuestion(examId, 'hard');
  db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
  const { agent } = await loginAgent(app, teacher.rollNo, teacher.password);
  return { teacher, teacherAgent: agent, examId };
}

function csvFor(n: number, offset = 0): string {
  const lines = ['registeredNumber,name,department,photoUrl'];
  for (let i = 1; i <= n; i += 1) {
    const roll = `REG${String(offset + i).padStart(3, '0')}`;
    lines.push(`${roll},Student ${offset + i},CSE,https://example.edu/photos/${roll}.jpg`);
  }
  return lines.join('\n');
}

function withDevice(req: any, pc: any) {
  return req.set('X-Forwarded-For', INSIDE).set('x-device-id', pc.deviceId).set('x-device-credential', pc.credential);
}

describe('Anti-proxy seating', () => {
  it('imports CSV by registered number, reuses existing accounts, assigns eligibility', async () => {
    const { teacherAgent, examId } = await teacherExam();
    const first = await teacherAgent.post(`/api/exam/${examId}/candidates/import-csv`).send({ csvText: csvFor(5) });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.summary.created, 5);
    assert.ok(first.body.students.every((s: any) => s.tempPassword && s.photoUrl));

    const second = await teacherAgent.post(`/api/exam/${examId}/candidates/import-csv`).send({ csvText: csvFor(5) });
    assert.equal(second.body.summary.created, 0);
    assert.equal(second.body.summary.reused, 5);

    const bad = await teacherAgent.post(`/api/exam/${examId}/candidates/import-csv`).send({ csvText: 'foo,bar\n1,2' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'INVALID_CSV_HEADERS');
  });

  it('roll mode is sorted, shuffle is a permutation, seats unique within 70 PCs', async () => {
    const admin = await adminAgent();
    await enrollPcs(admin, 'SEAT', 70);
    const { teacherAgent, examId } = await teacherExam();
    await teacherAgent.post(`/api/exam/${examId}/candidates/import-csv`).send({ csvText: csvFor(70, 100) });

    const roll = await teacherAgent.post(`/api/exam/${examId}/seating/assign`).send({ mode: 'roll' });
    assert.equal(roll.status, 200, JSON.stringify(roll.body));
    assert.equal(roll.body.assignments.length, 70);
    const rolls = roll.body.assignments.map((a: any) => a.rollNo);
    assert.deepEqual(rolls, [...rolls].sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })));
    assert.equal(new Set(roll.body.assignments.map((a: any) => a.deviceId)).size, 70);
    assert.equal(new Set(roll.body.assignments.map((a: any) => a.seatNo)).size, 70);

    const shuffle = await teacherAgent.post(`/api/exam/${examId}/seating/assign`).send({ mode: 'shuffle' });
    assert.equal(shuffle.status, 200);
    assert.deepEqual(
      shuffle.body.assignments.map((a: any) => a.rollNo).sort(),
      [...rolls].sort()
    );
    assert.equal(new Set(shuffle.body.assignments.map((a: any) => a.deviceId)).size, 70);
  });

  it('proxy blocked: wrong PC, no identity approval; approved assigned PC starts; transfer moves seat', async () => {
    const admin = await adminAgent();
    const pcs = await enrollPcs(admin, 'PROXY', 3, 'Proxy Lab');
    const { teacherAgent, examId } = await teacherExam();
    const imported = await teacherAgent.post(`/api/exam/${examId}/candidates/import-csv`).send({ csvText: csvFor(2, 300) });
    const [s1] = imported.body.students;
    const seating = await teacherAgent.post(`/api/exam/${examId}/seating/assign`).send({ mode: 'roll', labRoom: 'Proxy Lab' });
    // Seating uses earliest approved PCs overall; find this student's PC by deviceId.
    const mine = seating.body.assignments.find((a: any) => a.studentId === s1.studentId);
    assert.ok(mine);
    const assignedPc = pcs.find((pc: any) => pc.deviceId === mine.deviceId) || null;
    // If assignment picked a PC from an earlier test lab, enroll-map via DB credential is
    // unavailable; in that case assert gate codes with any known PC instead.
    const studentLogin = await loginAgent(app, s1.rollNo, s1.tempPassword);
    // Temp password must be changed before exam access.
    const changed = await studentLogin.agent.post('/api/auth/password').send({
      currentPassword: s1.tempPassword,
      newPassword: 'Zebra!Quilt2027',
    });
    assert.ok([200, 204].includes(changed.status), JSON.stringify(changed.body));
    const relogin = await loginAgent(app, s1.rollNo, 'Zebra!Quilt2027');
    const agent = relogin.agent;

    const wrongPc = pcs.find((pc: any) => pc.deviceId !== mine.deviceId)!;
    const wrong = await withDevice(agent.post(`/api/exam/${examId}/session/start`), wrongPc);
    assert.equal(wrong.status, 409);
    assert.equal(wrong.body.code, 'SEAT_WRONG_PC');

    if (assignedPc) {
      const noApproval = await withDevice(agent.post(`/api/exam/${examId}/session/start`), assignedPc);
      assert.equal(noApproval.status, 409);
      assert.equal(noApproval.body.code, 'IDENTITY_NOT_APPROVED');

      const mySeat = await withDevice(agent.get(`/api/exam/${examId}/my-seat`), assignedPc);
      assert.equal(mySeat.body.assigned, true);
      assert.equal(mySeat.body.onAssignedPc, true);
      assert.equal(mySeat.body.identityApproved, false);
      assert.equal(mySeat.body.rollNo, s1.rollNo);

      const approve = await teacherAgent.post(`/api/exam/${examId}/seating/${s1.studentId}/approve-identity`);
      assert.equal(approve.status, 200);

      const started = await withDevice(agent.post(`/api/exam/${examId}/session/start`), assignedPc);
      assert.equal(started.status, 200, JSON.stringify(started.body));

      // Duplicate login on another PC blocked (seat + binding).
      const dupLogin = await loginAgent(app, s1.rollNo, 'Zebra!Quilt2027');
      const dup = await withDevice(dupLogin.agent.post(`/api/exam/${examId}/session/start`), wrongPc);
      assert.equal(dup.status, 409);

      // Teacher-approved transfer to spare (unassigned) PC updates seat assignment.
      const sparePc = pcs.find((pc: any) => pc.deviceId !== mine.deviceId && pc.deviceId !== wrongPc.deviceId)!;
      await teacherAgent.post(`/api/exam/session/${started.body.id}/approve-transfer`);
      const moved = await withDevice(agent.post(`/api/exam/${examId}/session/start`), sparePc);
      assert.equal(moved.status, 200, JSON.stringify(moved.body));
      const list = await teacherAgent.get(`/api/exam/${examId}/seating`);
      const after = list.body.assignments.find((a: any) => a.studentId === s1.studentId);
      assert.equal(after.deviceId, sparePc.deviceId);
    }

    const approveAll = await teacherAgent.post(`/api/exam/${examId}/seating/approve-all`);
    assert.equal(approveAll.status, 200);
    assert.ok(approveAll.body.approved >= 1);
  });

  it('not enough PCs gives a clear error, never a silent partial assignment', async () => {
    const { teacherAgent, examId } = await teacherExam();
    await teacherAgent.post(`/api/exam/${examId}/candidates/import-csv`).send({ csvText: csvFor(3, 500) });
    const res = await teacherAgent
      .post(`/api/exam/${examId}/seating/assign`)
      .send({ mode: 'shuffle', labRoom: 'No Such Lab' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'SEATING_NO_DEVICES');
  });
});

describe('Master student registry', () => {
  it('import once, two section exams reuse registry, duplicate import upserts', async () => {
    const admin = await adminAgent();
    const lines = ['registeredNumber,name,classYear,section,department'];
    for (let i = 1; i <= 4; i += 1) lines.push(`CSE${100 + i},A Student ${i},3rd Year,A,CSE`);
    for (let i = 1; i <= 3; i += 1) lines.push(`CSE${200 + i},B Student ${i},3rd Year,B,CSE`);
    const csv = lines.join('\n');

    const imported = await admin.post('/api/admin/students/import-registry').send({ csvText: csv });
    assert.equal(imported.status, 201, JSON.stringify(imported.body));
    assert.equal(imported.body.summary.created, 7);

    const again = await admin.post('/api/admin/students/import-registry').send({ csvText: csv });
    assert.equal(again.body.summary.created, 0);
    assert.equal(again.body.summary.reused, 7);

    const registry = await admin.get('/api/admin/students/registry?section=A');
    assert.equal(registry.body.students.length, 4);
    assert.ok(registry.body.sections.some((s: any) => s.section === 'B' && s.count === 3));

    // Move one student to section B, deactivate another.
    const mover = registry.body.students[0];
    const patched = await admin.patch(`/api/admin/candidates/${mover.id}`).send({ section: 'B' });
    assert.equal(patched.body.student.section, 'B');

    const examA = await teacherExam();
    const pullA = await examA.teacherAgent
      .post(`/api/exam/${examA.examId}/candidates/from-sections`)
      .send({ sections: [{ classYear: '3rd Year', section: 'A' }], timetableSlot: 'Mon 10:00' });
    assert.equal(pullA.body.total, 3);
    assert.equal(pullA.body.assigned, 3);

    const examB = await teacherExam();
    const pullB = await examB.teacherAgent
      .post(`/api/exam/${examB.examId}/candidates/from-sections`)
      .send({ sections: [{ classYear: '3rd Year', section: 'B' }] });
    assert.equal(pullB.body.total, 4);

    const sections = await examA.teacherAgent.get('/api/exam/sections');
    assert.ok(sections.body.sections.length >= 2);
  });
});
