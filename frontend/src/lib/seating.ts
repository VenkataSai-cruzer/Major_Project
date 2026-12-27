/**
 * Anti-proxy (NPTEL-style) seating: students are pre-loaded by registered
 * number, the system assigns each student a seat + specific lab PC (shuffled
 * or roll-number order), and the invigilator verifies photo + registered
 * number before the exam can start on that PC.
 */

export type SeatingMode = 'shuffle' | 'roll';

export interface SeatAssignment {
  studentId: string;
  rollNo: string;
  name: string;
  photoUrl?: string | null;
  seatNo: number;
  deviceId: string;
  deviceName: string;
  identityApproved: boolean;
  sessionStatus?: string | null;
}

export interface MySeat {
  assigned: boolean;
  seatNo?: number;
  deviceId?: string;
  deviceName?: string;
  name?: string;
  rollNo?: string;
  photoUrl?: string | null;
  identityApproved?: boolean;
  onAssignedPc?: boolean;
  code?: string;
}

export interface CsvImportResult {
  summary: { totalRows: number; created: number; reused: number; rejected: number };
  rejected: unknown[];
  students: Array<{ studentId: string; rollNo: string; name: string; photoUrl?: string | null }>;
}

/** Initials for the photo fallback (invigilator still checks the ID card). */
export function studentInitials(name: string | undefined | null): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function sortAssignments(assignments: SeatAssignment[]): SeatAssignment[] {
  return [...assignments].sort((a, b) => a.seatNo - b.seatNo);
}

/** Plain-text seating list for copying/printing and pinning in the lab. */
export function formatSeatingList(
  assignments: SeatAssignment[],
  examTitle?: string,
  mode?: SeatingMode | string | null
): string {
  const header = [
    examTitle ? `Seating list — ${examTitle}` : 'Seating list',
    mode ? `Order: ${mode === 'shuffle' ? 'Shuffled (anti-proxy)' : 'Roll-number order'}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const lines = sortAssignments(assignments).map(
    (a) =>
      `Seat ${a.seatNo} — ${a.deviceName || a.deviceId} — ${a.rollNo} — ${a.name} — ${
        a.identityApproved ? 'Identity approved' : 'Identity NOT approved'
      }`
  );
  return [header, ...lines].join('\n');
}

/** Teacher-facing explanation for seating assignment failures. */
export function describeSeatingAssignError(
  code: string | undefined | null,
  serverMessage?: string
): string {
  switch (code) {
    case 'SEATING_NOT_ENOUGH_PCS':
      return 'Not enough enrolled lab PCs for every student. Enroll more PCs (Admin → Infrastructure) or choose the correct lab room, then assign again.';
    case 'SEATING_NO_STUDENTS':
      return 'No students to seat yet. Import the candidate CSV (or assign candidates) first, then assign seats.';
    case 'SEATING_NO_DEVICES':
      return 'No enrolled lab PCs found. An admin must create the lab computers and enroll each PC first (Admin → Infrastructure), then assign seats.';
    default:
      return serverMessage || 'Could not assign seats. Please try again.';
  }
}

/** One rejected CSV row, whatever shape the server sent, as readable text. */
export function formatRejectedRow(row: unknown): string {
  if (typeof row === 'string') return row;
  if (row && typeof row === 'object') {
    const r = row as Record<string, unknown>;
    const reason =
      (typeof r.reason === 'string' && r.reason) ||
      (typeof r.error === 'string' && r.error) ||
      (typeof r.message === 'string' && r.message) ||
      'Rejected';
    const where = [
      typeof r.row === 'number' || typeof r.row === 'string' ? `Row ${r.row}` : '',
      typeof r.rollNo === 'string' ? r.rollNo : '',
      typeof r.registeredNumber === 'string' ? r.registeredNumber : '',
      typeof r.name === 'string' ? r.name : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return where ? `${where}: ${reason}` : reason;
  }
  return 'Rejected row';
}

/** Master student registry (imported once at setup, reused every exam). */
export interface RegistryStudent {
  id: string;
  rollNo: string;
  name: string;
  department?: string;
  classYear?: string;
  section?: string;
  photoUrl?: string | null;
  status: string;
}

export interface SectionSummary {
  classYear: string;
  section: string;
  count: number;
}

export function sectionKey(section: { classYear: string; section: string }): string {
  return `${section.classYear}::${section.section}`;
}

export function sectionLabel(section: { classYear?: string; section?: string }): string {
  const parts = [section.classYear, section.section].filter(Boolean);
  return parts.length > 0 ? parts.join(' · Section ') : 'No class/section';
}
