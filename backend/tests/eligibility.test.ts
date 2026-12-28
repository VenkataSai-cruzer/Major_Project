import './setup';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedQuestion, seedSession, seedUser } from './helpers';

const app = createApp();

describe('Exam candidate eligibility', () => {
  beforeEach(() => {
    // Clean eligibility table before each test for isolation
    db.prepare('DELETE FROM exam_candidate_eligibilities').run();
  });

  it('student cannot start exam without explicit assignment when assignedTeacherId is NULL', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id);
    seedQuestion(examId);

    // assignedTeacherId is NULL, but no eligibility record exists.
    // Phase 1.2: students may not start without explicit assignment.
    const { agent: studentAgent } = await loginAgent(app, student.rollNo);
    const startRes = await studentAgent.post(`/api/exam/${examId}/session/start`);
    // Should be rejected - no assigned teacher and no eligibility.
    assert.equal(startRes.status, 403, `Expected 403, got ${startRes.status}: ${JSON.stringify(startRes.body)}`);
  });

  it('admin can assign a student to an examination', async () => {
    const admin = await seedUser({ role: 'admin' });
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser();
    const examId = seedExam(teacher.id);
    seedQuestion(examId);

    // Link the teacher to the exam via assignedTeacherId
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);

    // Admin assigns the student to the exam.
    const eligId = uuid();
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(eligId, examId, student.id, admin.id);

    const { agent: studentAgent } = await loginAgent(app, student.rollNo);
    const startRes = await studentAgent.post(`/api/exam/${examId}/session/start`);
    // With eligibility record + assigned teacher, student should now be allowed to start.
    assert.equal(startRes.status, 200, `Expected 200, got ${startRes.status}: ${JSON.stringify(startRes.body)}`);
    assert.equal(startRes.body.studentId, student.id);
  });

  it('rejects a student from starting an exam with assignedTeacherId when not eligible', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser({ name: 'NonEligible' });
    const examId = seedExam(teacher.id);
    seedQuestion(examId);

    // Set assignedTeacherId but no eligibility record for this student
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);

    const { agent: studentAgent } = await loginAgent(app, student.rollNo);
    const startRes = await studentAgent.post(`/api/exam/${examId}/session/start`);
    // When assignedTeacherId is set and no eligibility exists, code returns 403 EXAM_UNASSIGNED
    assert.equal(startRes.status, 403, `Expected 403, got ${startRes.status}`);
  });

  it('allows a student to start an exam with assignedTeacherId when eligible record exists', async () => {
    const teacher = await seedUser({ role: 'teacher' });
    const student = await seedUser({ name: 'EligibleStudent' });
    const examId = seedExam(teacher.id);
    seedQuestion(examId);

    // Set assignedTeacherId and create eligibility record linking student to exam
    db.prepare('UPDATE exams SET assignedTeacherId = ? WHERE id = ?').run(teacher.id, examId);
    const eligId = uuid();
    db.prepare(
      'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
    ).run(eligId, examId, student.id, teacher.id);

    const { agent: studentAgent } = await loginAgent(app, student.rollNo);
    const startRes = await studentAgent.post(`/api/exam/${examId}/session/start`);
    // With eligibility record present and assignedTeacherId set, student should be allowed
    assert.equal(startRes.status, 200, `Expected 200, got ${startRes.status}`);
    assert.equal(startRes.body.studentId, student.id);
  });
});