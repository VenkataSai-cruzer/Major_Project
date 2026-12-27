import { describe, expect, it } from 'vitest';
import {
  describeSeatingAssignError,
  formatRejectedRow,
  formatSeatingList,
  sectionKey,
  sectionLabel,
  sortAssignments,
  studentInitials,
  type SeatAssignment,
} from './seating';

const assignments: SeatAssignment[] = [
  {
    studentId: 's2',
    rollNo: '2026CS002',
    name: 'Bala Kumar',
    seatNo: 2,
    deviceId: 'LAB-PC-02',
    deviceName: 'LAB-PC-02',
    identityApproved: false,
  },
  {
    studentId: 's1',
    rollNo: '2026CS001',
    name: 'Asha Rao',
    seatNo: 1,
    deviceId: 'LAB-PC-01',
    deviceName: 'LAB-PC-01',
    identityApproved: true,
  },
];

describe('seating helpers', () => {
  it('builds initials for the photo fallback', () => {
    expect(studentInitials('Asha Rao')).toBe('AR');
    expect(studentInitials('Asha')).toBe('AS');
    expect(studentInitials('  Bala   Kumar  Singh ')).toBe('BS');
    expect(studentInitials('')).toBe('?');
    expect(studentInitials(null)).toBe('?');
  });

  it('sorts assignments by seat without mutating the input', () => {
    expect(sortAssignments(assignments).map((a) => a.seatNo)).toEqual([1, 2]);
    expect(assignments[0].seatNo).toBe(2);
  });

  it('formats a printable seating list in seat order', () => {
    const list = formatSeatingList(assignments, 'Midterm', 'shuffle');
    expect(list).toContain('Seating list — Midterm');
    expect(list).toContain('Shuffled (anti-proxy)');
    expect(list.indexOf('Seat 1')).toBeLessThan(list.indexOf('Seat 2'));
    expect(list).toContain('Seat 1 — LAB-PC-01 — 2026CS001 — Asha Rao — Identity approved');
    expect(list).toContain('Identity NOT approved');
  });

  it.each([
    ['SEATING_NOT_ENOUGH_PCS', /not enough enrolled lab pcs/i],
    ['SEATING_NO_STUDENTS', /import the candidate csv/i],
    ['SEATING_NO_DEVICES', /no enrolled lab pcs/i],
  ])('explains %s for the teacher', (code, pattern) => {
    expect(describeSeatingAssignError(code)).toMatch(pattern);
  });

  it('falls back to the server message for unknown seating errors', () => {
    expect(describeSeatingAssignError('OTHER', 'Server said no')).toBe('Server said no');
  });

  it('labels and keys registry sections', () => {
    expect(sectionLabel({ classYear: '3rd Year', section: 'A' })).toBe('3rd Year · Section A');
    expect(sectionLabel({})).toBe('No class/section');
    expect(sectionKey({ classYear: '3rd Year', section: 'A' })).toBe('3rd Year::A');
  });

  it('formats rejected CSV rows in any server shape', () => {
    expect(formatRejectedRow('Row 3: bad roll number')).toBe('Row 3: bad roll number');
    expect(formatRejectedRow({ row: 4, rollNo: '2026CS009', reason: 'Duplicate' })).toBe(
      'Row 4 · 2026CS009: Duplicate'
    );
    expect(formatRejectedRow({ registeredNumber: '2026CS010', error: 'Missing name' })).toBe(
      '2026CS010: Missing name'
    );
    expect(formatRejectedRow({})).toBe('Rejected');
    expect(formatRejectedRow(null)).toBe('Rejected row');
  });
});
