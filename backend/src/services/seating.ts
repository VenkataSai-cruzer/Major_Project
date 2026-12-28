import crypto from 'crypto';
import { randomUUID as uuid } from 'node:crypto';
import db from '../db/database';

/**
 * Anti-proxy seating (NPTEL style). Before the exam, every registered student
 * is assigned one seat + one enrolled lab PC, either shuffled (friends not
 * together) or roll-number order — teacher chooses. On exam day the student
 * sits at the assigned PC, the invigilator checks name/photo/registered
 * number on screen and approves identity; only then can the exam start.
 * Server is the boss: wrong PC / no approval / no assignment = no start.
 */

export type SeatingMode = 'shuffle' | 'roll';

export class SeatingError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) {
    super(message);
    this.name = 'SeatingError';
  }
}

export interface SeatAssignment {
  studentId: string;
  rollNo: string;
  name: string;
  photoUrl: string | null;
  seatNo: number;
  deviceDbId: string;
  deviceId: string;
  deviceName: string;
  labRoom: string;
  mode: SeatingMode;
  identityApproved: boolean;
  identityApprovedAt: string | null;
}

const SELECT_ASSIGNMENTS = `
  SELECT a.studentId, u.rollNo, u.name, u.photoUrl, a.seatNo, a.deviceDbId,
         d.deviceId, d.name AS deviceName, d.labRoom, a.mode,
         a.identityApprovedAt
    FROM exam_seat_assignments a
    JOIN users u ON u.id = a.studentId
    JOIN lab_devices d ON d.id = a.deviceDbId`;

function toAssignment(row: any): SeatAssignment {
  return {
    studentId: row.studentId,
    rollNo: row.rollNo,
    name: row.name,
    photoUrl: row.photoUrl ?? null,
    seatNo: Number(row.seatNo),
    deviceDbId: row.deviceDbId,
    deviceId: row.deviceId,
    deviceName: row.deviceName,
    labRoom: row.labRoom,
    mode: row.mode,
    identityApproved: !!row.identityApprovedAt,
    identityApprovedAt: row.identityApprovedAt ?? null,
  };
}

export function listSeatAssignments(examId: string): SeatAssignment[] {
  const rows = db.prepare(`${SELECT_ASSIGNMENTS} WHERE a.examId = ? ORDER BY a.seatNo ASC`).all(examId) as any[];
  return rows.map(toAssignment);
}

export function getSeatAssignment(examId: string, studentId: string): SeatAssignment | null {
  const row = db.prepare(`${SELECT_ASSIGNMENTS} WHERE a.examId = ? AND a.studentId = ?`).get(examId, studentId) as any;
  return row ? toAssignment(row) : null;
}

export function hasSeatAssignments(examId: string): boolean {
  return !!db.prepare('SELECT 1 FROM exam_seat_assignments WHERE examId = ? LIMIT 1').get(examId);
}

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Assign every eligible student a unique seat+PC. Fully automatic. */
export function assignSeats(examId: string, mode: SeatingMode, labRoom?: string): SeatAssignment[] {
  const students = db
    .prepare(
      `SELECT u.id, u.rollNo FROM exam_candidate_eligibilities e
         JOIN users u ON u.id = e.studentId
        WHERE e.examId = ? AND u.role = 'student'`
    )
    .all(examId) as Array<{ id: string; rollNo: string }>;
  if (students.length === 0) {
    throw new SeatingError('SEATING_NO_STUDENTS', 'No students are assigned to this exam yet. Import or assign students first.', 409);
  }

  const devices = (labRoom
    ? db.prepare("SELECT id, deviceId FROM lab_devices WHERE status = 'approved' AND deviceRole = 'student' AND labRoom = ? ORDER BY deviceId ASC").all(labRoom)
    : db.prepare("SELECT id, deviceId FROM lab_devices WHERE status = 'approved' AND deviceRole = 'student' ORDER BY deviceId ASC").all()
  ) as Array<{ id: string; deviceId: string }>;
  if (devices.length === 0) {
    throw new SeatingError('SEATING_NO_DEVICES', 'No enrolled lab computers found. Enroll the lab PCs first (Infrastructure page).', 409);
  }
  if (devices.length < students.length) {
    throw new SeatingError(
      'SEATING_NOT_ENOUGH_PCS',
      `Only ${devices.length} enrolled PCs for ${students.length} students. Enroll more PCs or split the batch.`,
      409
    );
  }

  const live = db
    .prepare("SELECT 1 FROM exam_sessions WHERE examId = ? AND status IN ('active','under_review') LIMIT 1")
    .get(examId);
  if (live) {
    throw new SeatingError('SEATING_LOCKED', 'Students have already started. Seating cannot change during the exam; use PC transfer instead.', 409);
  }

  const ordered =
    mode === 'roll'
      ? [...students].sort((a, b) => a.rollNo.localeCompare(b.rollNo, undefined, { numeric: true }))
      : shuffle(students);

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM exam_seat_assignments WHERE examId = ?').run(examId);
    const insert = db.prepare(
      `INSERT INTO exam_seat_assignments (id, examId, studentId, deviceDbId, seatNo, mode)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    ordered.forEach((student, index) => {
      insert.run(uuid(), examId, student.id, devices[index].id, index + 1, mode);
    });
  });
  tx();
  return listSeatAssignments(examId);
}

export function approveIdentity(examId: string, studentId: string, actorId: string): boolean {
  const result = db
    .prepare(
      `UPDATE exam_seat_assignments
          SET identityApprovedAt = datetime('now'), identityApprovedBy = ?
        WHERE examId = ? AND studentId = ?`
    )
    .run(actorId, examId, studentId);
  return result.changes > 0;
}

export function approveAllIdentities(examId: string, actorId: string): number {
  const result = db
    .prepare(
      `UPDATE exam_seat_assignments
          SET identityApprovedAt = datetime('now'), identityApprovedBy = ?
        WHERE examId = ? AND identityApprovedAt IS NULL`
    )
    .run(actorId, examId);
  return result.changes;
}

export type SeatGateResult =
  | { ok: true }
  | { ok: false; code: 'SEAT_NOT_ASSIGNED' | 'SEAT_WRONG_PC' | 'IDENTITY_NOT_APPROVED'; error: string };

/**
 * Exam-start gate when seating exists for this exam. No seating plan = legacy
 * flow (Phase 1-3 device binding still applies). With a plan: assigned PC +
 * invigilator approval are both mandatory.
 */
export function checkSeatGate(examId: string, studentId: string, deviceDbId: string | null | undefined): SeatGateResult {
  if (!hasSeatAssignments(examId)) return { ok: true };
  const assignment = getSeatAssignment(examId, studentId);
  if (!assignment) {
    return { ok: false, code: 'SEAT_NOT_ASSIGNED', error: 'You have no seat assigned for this exam. Ask your invigilator.' };
  }
  if (!deviceDbId || assignment.deviceDbId !== deviceDbId) {
    return {
      ok: false,
      code: 'SEAT_WRONG_PC',
      error: `Wrong computer. Your seat is ${assignment.seatNo} (${assignment.deviceName}). Go to your assigned PC or ask the invigilator.`,
    };
  }
  if (!assignment.identityApproved) {
    return {
      ok: false,
      code: 'IDENTITY_NOT_APPROVED',
      error: 'Waiting for invigilator identity check. Show your ID card; the exam starts after approval.',
    };
  }
  return { ok: true };
}

/** Teacher-approved spare-PC transfer also moves the seat assignment. */
export function moveSeatAssignment(examId: string, studentId: string, newDeviceDbId: string): void {
  try {
    db.prepare('UPDATE exam_seat_assignments SET deviceDbId = ? WHERE examId = ? AND studentId = ?').run(
      newDeviceDbId, examId, studentId
    );
  } catch {
    // Target PC may hold another student's seat assignment; session binding
    // already moved, seating row stays for the invigilator list.
  }
}
