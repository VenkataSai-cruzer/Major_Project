import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import type { Express } from 'express';
import db from '../src/db/database';
import { hashPassword } from '../src/services/passwords';
import { createUserRecord } from '../src/services/accounts';

export { db };

export const DEFAULT_PASSWORD = 'TestPassw0rd!2026';
export type TestRole = 'admin' | 'teacher' | 'student';

let sequence = 0;

export interface SeededUser {
  id: string;
  name: string;
  rollNo: string;
  email: string;
  password: string;
  role: TestRole;
}

export async function seedUser(options: {
  role?: TestRole;
  status?: 'pending' | 'active' | 'rejected' | 'suspended';
  rollNo?: string;
  email?: string;
  password?: string;
  name?: string;
  department?: string;
  systemNo?: number;
} = {}): Promise<SeededUser> {
  sequence += 1;
  const role = options.role ?? 'student';
  const prefix = role === 'student' ? 'S' : role === 'teacher' ? 'T' : 'ADM';
  const rollNo = options.rollNo ?? `${prefix}${String(sequence).padStart(3, '0')}`;
  const email = options.email ?? `${rollNo.toLowerCase()}@test.edu`;
  const password = options.password ?? DEFAULT_PASSWORD;
  const name = options.name ?? `Test ${role} ${sequence}`;

  const user = createUserRecord({
    name,
    rollNo,
    email,
    department: options.department ?? 'CSE',
    systemNo: options.systemNo ?? 1,
    role,
    status: options.status ?? 'active',
    passwordHash: await hashPassword(password),
    createdBy: null,
  });

  return { id: user.id, name: user.name, rollNo: user.rollNo, email: user.email ?? email, password, role };
}

export async function loginAgent(app: Express, identifier: string, password = DEFAULT_PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ identifier, password });
  return { agent, res };
}

export function setCookies(res: request.Response): string[] {
  const raw = res.headers['set-cookie'] as unknown;
  if (Array.isArray(raw)) return raw as string[];
  return [];
}

export function getCookie(res: request.Response, name: string): string | null {
  for (const cookie of setCookies(res)) {
    const [pair] = cookie.split(';');
    const [key, ...value] = pair.split('=');
    if (key === name) return value.join('=');
  }
  return null;
}

/** Raw Cookie header value for socket.io-client handshakes in tests. */
export function cookieHeader(res: request.Response): string {
  return setCookies(res)
    .map((cookie) => cookie.split(';')[0])
    .join('; ');
}

export function seedExam(createdBy: string, status: 'draft' | 'active' | 'completed' = 'active'): string {
  const id = uuid();
  db.prepare(
    "INSERT INTO exams (id,title,description,duration,createdBy,status,violationThreshold,pointDeductionPerViolation,startedAt) VALUES (?,?,?,?,?,?,?,?,?)"
  ).run(
    id, 'Test Examination', '', 3600, createdBy, status, 3, 5,
    status === 'active' ? new Date().toISOString() : null
  );
  return id;
}

export function seedQuestion(examId: string, difficulty: 'easy' | 'medium' | 'hard' = 'easy'): string {
  const id = uuid();
  db.prepare(
    "INSERT INTO questions (id,text,options,correctOption,difficulty,topic,examId,points,explanation) VALUES (?,?,?,?,?,?,?,?,?)"
  ).run(
    id,
    'What is the correct test answer?',
    JSON.stringify(['Wrong', 'Right', 'Also wrong', 'Still wrong']),
    1,
    difficulty,
    'Testing',
    examId,
    difficulty === 'easy' ? 10 : difficulty === 'medium' ? 20 : 30,
    'Because the test says so.'
  );
  return id;
}

export function seedSession(
  studentId: string,
  examId: string,
  status: 'pending' | 'active' | 'submitted' | 'under_review' | 'disqualified' = 'active'
): string {
  const id = uuid();
  db.prepare(
    "INSERT INTO exam_sessions (id,studentId,examId,currentLevel,score,answeredQuestions,violations,violationCount,status,timeRemaining,startTime) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  ).run(id, studentId, examId, 'easy', 0, '[]', '[]', 0, status, 3600, new Date().toISOString());
  return id;
}

export function auditRows(): Array<{
  eventType: string;
  actorId: string | null;
  actorRole: string | null;
  targetUserId: string | null;
  metadata: string;
}> {
  return db.prepare('SELECT eventType, actorId, actorRole, targetUserId, metadata FROM audit_logs').all() as any[];
}
