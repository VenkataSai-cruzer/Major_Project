import db from '../db/database';
import { examMaxMarks, examQuestionCount, isEligibleStudent } from './examGuard';
import { getSeatAssignment, listSeatAssignments } from './seating';
import { agentLaunchStates, isAgentOnline } from './agent';
import { normalizeLockMode, sebGateForExam, type SebProof } from './seb';

/**
 * Teacher launch command (NPTEL-style room launch).
 *
 * Teacher presses "Launch exam" on the console -> every student PC that has
 * the exam waiting/listener page open receives `exam:launch`, goes
 * full-window and shows student identity + exam details. There is NO Start
 * button and the server creates NO session and serves NO question until the
 * teacher presses Start (startedAt). Identity approval still gates start.
 *
 * Honest browser limit: a server cannot launch a closed browser. PCs whose
 * waiting page is not open are reported to the teacher as
 * "waiting page not open / offline" (never silently assumed launched);
 * retry re-sends the command. The Phase 5 lab agent is the path that can
 * launch a browser on a closed/idle PC.
 */

// ─── Presence: which student sockets currently have a page open ─────────────
export interface WaitingPresence {
  socketId: string;
  userId: string;
  deviceDbId: string | null;
  examId: string | null;
  connectedAt: number;
}

const presence = new Map<string, WaitingPresence>();

export function registerPresence(entry: WaitingPresence): void {
  presence.set(entry.socketId, entry);
}

export function updatePresenceExam(socketId: string, examId: string | null): void {
  const entry = presence.get(socketId);
  if (entry) entry.examId = examId;
}

export function unregisterPresence(socketId: string): void {
  presence.delete(socketId);
}

export function presenceForStudent(userId: string): WaitingPresence[] {
  return [...presence.values()].filter((entry) => entry.userId === userId);
}

export function allPresence(): WaitingPresence[] {
  return [...presence.values()];
}

// ─── Launch state payload for one student (never contains questions) ───────
export interface LaunchState {
  examId: string;
  launched: boolean;
  launchedAt: string | null;
  started: boolean;
  startedAt: string | null;
  /** Start button may be shown only when true; server still re-checks. */
  canStart: boolean;
  identityApproved: boolean;
  seatAssigned: boolean;
  onAssignedPc: boolean | null;
  /** Phase 5 strong lock: 'seb' exams need Safe Exam Browser proof. */
  lockMode: 'browser' | 'seb';
  sebRequired: boolean;
  sebVerified: boolean;
  sebFallbackAllowed: boolean;
  student: {
    name: string;
    rollNo: string;
    photoUrl: string | null;
    seatNo: number | null;
    deviceName: string | null;
    labRoom: string | null;
  };
  exam: {
    title: string;
    subject: string;
    description: string;
    durationSeconds: number;
    totalMarks: number;
    questionCount: number;
    instructions: string;
    violationThreshold: number;
    timetableSlot: string | null;
  };
}

export function launchStateForStudent(
  exam: any,
  studentId: string,
  deviceDbId: string | null | undefined,
  sebProof?: SebProof
): LaunchState {
  const user = db
    .prepare('SELECT name, rollNo, photoUrl FROM users WHERE id = ?')
    .get(studentId) as { name: string; rollNo: string; photoUrl: string | null } | undefined;
  const seat = getSeatAssignment(exam.id, studentId);
  const started = !!exam.startedAt;
  const identityApproved = seat ? seat.identityApproved : true;
  const onAssignedPc = seat ? !!deviceDbId && seat.deviceDbId === deviceDbId : null;
  const seb = sebGateForExam(exam, sebProof ?? {});
  return {
    examId: exam.id,
    launched: !!exam.launchedAt,
    launchedAt: exam.launchedAt ?? null,
    started,
    startedAt: exam.startedAt ?? null,
    canStart: started && identityApproved && onAssignedPc !== false && seb.allowed,
    identityApproved,
    seatAssigned: !!seat,
    onAssignedPc,
    lockMode: normalizeLockMode(exam.lockMode),
    sebRequired: seb.sebRequired,
    sebVerified: seb.sebVerified,
    sebFallbackAllowed: seb.fallbackAllowed,
    student: {
      name: seat?.name ?? user?.name ?? '',
      rollNo: seat?.rollNo ?? user?.rollNo ?? '',
      photoUrl: seat?.photoUrl ?? user?.photoUrl ?? null,
      seatNo: seat?.seatNo ?? null,
      deviceName: seat?.deviceName ?? null,
      labRoom: seat?.labRoom ?? null,
    },
    exam: {
      title: exam.title,
      // No separate subject column: description carries subject/topic text.
      subject: exam.description || exam.title,
      description: exam.description || '',
      durationSeconds: Number(exam.duration) || 0,
      totalMarks: examMaxMarks(exam.id),
      questionCount: examQuestionCount(exam.id),
      instructions: exam.instructions || '',
      violationThreshold: Number(exam.violationThreshold) || 3,
      timetableSlot: exam.timetableSlot ?? null,
    },
  };
}

/** True when launch was pressed but teacher Start has not happened yet. */
export function isLaunchedNotStarted(exam: { launchedAt?: string | null; startedAt?: string | null }): boolean {
  return !!exam.launchedAt && !exam.startedAt;
}

export function recordLaunchAck(
  examId: string,
  studentId: string,
  deviceDbId: string | null | undefined,
  fullscreen: boolean
): boolean {
  if (!isEligibleStudent(examId, studentId)) return false;
  const exam = db.prepare('SELECT launchedAt FROM exams WHERE id = ?').get(examId) as
    | { launchedAt: string | null }
    | undefined;
  if (!exam?.launchedAt) return false;
  db.prepare(
    `INSERT INTO exam_launch_acks (examId, studentId, deviceDbId, fullscreen, ackAt, updatedAt)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))
     ON CONFLICT(examId, studentId) DO UPDATE SET
       deviceDbId = excluded.deviceDbId,
       fullscreen = excluded.fullscreen,
       updatedAt = datetime('now')`
  ).run(examId, studentId, deviceDbId ?? null, fullscreen ? 1 : 0);
  return true;
}

// ─── Teacher launch status: per-PC launched / waiting / offline ─────────────
export type LaunchPcStatus = 'launched' | 'waiting_page_open' | 'not_open_offline';

export interface LaunchStatusRow {
  studentId: string;
  studentName: string;
  rollNo: string;
  seatNo: number | null;
  deviceName: string | null;
  deviceId: string | null;
  status: LaunchPcStatus;
  fullscreen: boolean;
  ackAt: string | null;
  /** Lab Agent on this PC: installed, online (recent heartbeat), version. */
  agentInstalled: boolean;
  agentOnline: boolean;
  agentVersion: string | null;
  /** Latest agent launch command: pending/sent/acked/failed/expired/null. */
  agentCommandStatus: string | null;
  agentCommandDetail: string | null;
  /** Safe Exam Browser on this PC (agent-reported): ready / missing / unknown. */
  sebInstalled: boolean | null;
  sebVersion: string | null;
}

export interface LaunchStatus {
  examId: string;
  launched: boolean;
  launchedAt: string | null;
  started: boolean;
  total: number;
  launchedCount: number;
  waitingCount: number;
  offlineCount: number;
  lockMode: 'browser' | 'seb';
  sebFallbackAllowed: boolean;
  /** PCs (of seated rows) where the agent reports SEB installed. */
  sebReadyCount: number;
  sebMissingCount: number;
  rows: LaunchStatusRow[];
}

export function launchStatus(exam: any): LaunchStatus {
  const acks = new Map(
    (
      db.prepare('SELECT * FROM exam_launch_acks WHERE examId = ?').all(exam.id) as any[]
    ).map((row) => [row.studentId, row])
  );
  const seats = listSeatAssignments(exam.id);

  type Base = Omit<
    LaunchStatusRow,
    'status' | 'fullscreen' | 'ackAt' | 'agentInstalled' | 'agentOnline' | 'agentVersion' | 'agentCommandStatus' | 'agentCommandDetail' | 'sebInstalled' | 'sebVersion'
  > & { deviceDbId: string | null };
  let base: Base[];
  if (seats.length > 0) {
    base = seats.map((seat) => ({
      studentId: seat.studentId,
      studentName: seat.name,
      rollNo: seat.rollNo,
      seatNo: seat.seatNo,
      deviceName: seat.deviceName,
      deviceId: seat.deviceId,
      deviceDbId: seat.deviceDbId,
    }));
  } else {
    const eligible = db
      .prepare(
        `SELECT u.id, u.name, u.rollNo FROM exam_candidate_eligibilities e
           JOIN users u ON u.id = e.studentId
          WHERE e.examId = ? ORDER BY u.rollNo`
      )
      .all(exam.id) as Array<{ id: string; name: string; rollNo: string }>;
    base = eligible.map((student) => ({
      studentId: student.id,
      studentName: student.name,
      rollNo: student.rollNo,
      seatNo: null,
      deviceName: null,
      deviceId: null,
      deviceDbId: null,
    }));
  }

  // Lab Agent state per PC (installed / online / last launch command result).
  const commandStates = agentLaunchStates(exam.id);
  const agentRows = new Map(
    (db
      .prepare('SELECT id, agentCredentialHash, agentVersion, agentLastSeenAt, sebInstalled, sebVersion FROM lab_devices')
      .all() as any[]).map((row) => [row.id, row])
  );

  const rows: LaunchStatusRow[] = base.map(({ deviceDbId, ...row }) => {
    const agentRow = deviceDbId ? agentRows.get(deviceDbId) : undefined;
    const command = deviceDbId ? commandStates.get(deviceDbId) : undefined;
    const agent = {
      agentInstalled: !!agentRow?.agentCredentialHash,
      agentOnline: agentRow ? isAgentOnline(agentRow) : false,
      agentVersion: agentRow?.agentVersion ?? null,
      agentCommandStatus: command?.status ?? null,
      agentCommandDetail: command?.detail ?? null,
      sebInstalled:
        agentRow?.sebInstalled === null || agentRow?.sebInstalled === undefined
          ? null
          : !!agentRow.sebInstalled,
      sebVersion: agentRow?.sebVersion ?? null,
    };
    const ack = acks.get(row.studentId);
    if (ack) {
      return {
        ...row,
        ...agent,
        status: 'launched' as const,
        fullscreen: !!ack.fullscreen,
        ackAt: ack.ackAt ?? null,
      };
    }
    // Agent acked the launch (browser opening) even before the page acks.
    if (command?.status === 'acked') {
      return { ...row, ...agent, status: 'launched' as const, fullscreen: true, ackAt: null };
    }
    const open = presenceForStudent(row.studentId).length > 0;
    return {
      ...row,
      ...agent,
      status: open ? ('waiting_page_open' as const) : ('not_open_offline' as const),
      fullscreen: false,
      ackAt: null,
    };
  });

  return {
    examId: exam.id,
    launched: !!exam.launchedAt,
    launchedAt: exam.launchedAt ?? null,
    started: !!exam.startedAt,
    total: rows.length,
    launchedCount: rows.filter((row) => row.status === 'launched').length,
    waitingCount: rows.filter((row) => row.status === 'waiting_page_open').length,
    offlineCount: rows.filter((row) => row.status === 'not_open_offline').length,
    lockMode: normalizeLockMode(exam.lockMode),
    sebFallbackAllowed: !!exam.sebFallbackAllowed,
    sebReadyCount: rows.filter((row) => row.sebInstalled === true).length,
    sebMissingCount: rows.filter((row) => row.sebInstalled === false).length,
    rows,
  };
}
