/** Teacher launch command: identity + exam details, no Start until Start. */
export interface LaunchState {
  examId: string;
  launched: boolean;
  launchedAt: string | null;
  started: boolean;
  startedAt: string | null;
  canStart: boolean;
  identityApproved: boolean;
  seatAssigned: boolean;
  onAssignedPc: boolean | null;
  lockMode?: 'browser' | 'seb';
  sebRequired?: boolean;
  sebVerified?: boolean;
  sebFallbackAllowed?: boolean;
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

export interface LaunchStatusRow {
  studentId: string;
  studentName: string;
  rollNo: string;
  seatNo: number | null;
  deviceName: string | null;
  deviceId: string | null;
  status: 'launched' | 'waiting_page_open' | 'not_open_offline';
  fullscreen: boolean;
  ackAt: string | null;
  agentInstalled?: boolean;
  agentOnline?: boolean;
  agentVersion?: string | null;
  agentCommandStatus?: string | null;
  agentCommandDetail?: string | null;
  sebInstalled?: boolean | null;
  sebVersion?: string | null;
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
  lockMode?: 'browser' | 'seb';
  sebFallbackAllowed?: boolean;
  sebReadyCount?: number;
  sebMissingCount?: number;
  rows: LaunchStatusRow[];
}

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.round((Number(seconds) || 0) / 60);
  if (totalMinutes < 60) return `${totalMinutes} minutes`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours} hr ${minutes} min` : `${hours} hour${hours === 1 ? '' : 's'}`;
}

export function launchRowLabel(status: LaunchStatusRow['status']): string {
  if (status === 'launched') return 'Launched';
  if (status === 'waiting_page_open') return 'Waiting page open';
  return 'Not open / offline';
}

/** Lab Agent state for one PC, in teacher words. */
export function agentRowLabel(row: LaunchStatusRow): string {
  if (!row.agentInstalled) return 'No Lab Agent';
  if (row.agentCommandStatus === 'failed') {
    return `Agent error: ${row.agentCommandDetail || 'launch failed'}`;
  }
  if (row.agentOnline) return `Agent online${row.agentVersion ? ` v${row.agentVersion}` : ''}`;
  return 'Agent offline';
}

/** Safe Exam Browser state for one PC, in teacher words. */
export function sebRowLabel(row: LaunchStatusRow): string {
  if (row.sebInstalled === true) {
    return `SEB ready${row.sebVersion ? ` v${row.sebVersion}` : ''}`;
  }
  if (row.sebInstalled === false) return 'SEB missing on this PC';
  return 'SEB status unknown (agent has not reported)';
}
