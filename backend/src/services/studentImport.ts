import crypto from 'crypto';
import db from '../db/database';
import { createUserRecord } from './accounts';
import { hashPassword } from './passwords';

/**
 * Bulk student import for anti-proxy seating. Registered number (rollNo) is
 * the first-class identifier. Existing accounts are REUSED (name/department/
 * photo refreshed), never duplicated. New students get a one-time temporary
 * password returned once to the teacher and must change it at first login.
 * Optional photoUrl is shown to the invigilator; no face recognition.
 */

export interface ImportedStudent {
  studentId: string;
  rollNo: string;
  name: string;
  photoUrl: string | null;
  classYear: string;
  section: string;
  reused: boolean;
  tempPassword?: string;
}

export interface ImportResult {
  summary: { totalRows: number; created: number; reused: number; rejected: number };
  rejected: Array<{ row: number; rollNo: string; reason: string }>;
  students: ImportedStudent[];
}

/** Minimal CSV parser with quoted-cell support. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell.trim() || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.length > 0));
}

function validPhotoUrl(value: string): string | null {
  if (!value) return null;
  if (/^https?:\/\/[^\s]+$/i.test(value) || value.startsWith('/')) return value.slice(0, 500);
  return null;
}

export async function importStudentsCsv(csvText: string, actorId: string): Promise<ImportResult> {
  const rows = parseCsv(csvText);
  if (rows.length < 2) {
    throw Object.assign(new Error('CSV needs a header row and at least one student row.'), { code: 'INVALID_CSV_HEADERS', status: 400 });
  }
  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/[\s_-]/g, ''));
  const privileged = ['role', 'passwordhash', 'tokenversion', 'password'];
  if (headers.some((h) => privileged.includes(h))) {
    throw Object.assign(new Error('CSV contains privileged columns.'), { code: 'INVALID_CSV_HEADERS', status: 400 });
  }
  const idx = (...names: string[]) => {
    for (const n of names) { const i = headers.indexOf(n); if (i >= 0) return i; }
    return -1;
  };
  const iName = idx('name', 'studentname');
  const iRoll = idx('registerednumber', 'rollno', 'rollnumber', 'registrationnumber');
  const iEmail = idx('email');
  const iDept = idx('department', 'dept', 'branch');
  const iPhoto = idx('photourl', 'photo');
  const iClass = idx('classyear', 'class', 'year');
  const iSection = idx('section', 'sec');
  if (iName === -1 || iRoll === -1) {
    throw Object.assign(
      new Error('CSV must include name and registeredNumber (or rollNo) columns.'),
      { code: 'INVALID_CSV_HEADERS', status: 400 }
    );
  }

  const students: ImportedStudent[] = [];
  const rejected: ImportResult['rejected'] = [];
  const seen = new Set<string>();

  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r];
    const cell = (i: number) => (i >= 0 ? (cells[i] || '').trim() : '');
    const name = cell(iName);
    const rollNo = cell(iRoll).toUpperCase();
    const email = cell(iEmail) || null;
    const department = cell(iDept);
    const photoUrl = validPhotoUrl(cell(iPhoto));
    const classYear = cell(iClass).slice(0, 40);
    const section = cell(iSection).toUpperCase().slice(0, 40);
    if (!name || !rollNo) {
      rejected.push({ row: r + 1, rollNo, reason: 'Missing name or registered number.' });
      continue;
    }
    if (seen.has(rollNo)) {
      rejected.push({ row: r + 1, rollNo, reason: 'Duplicate registered number in file.' });
      continue;
    }
    seen.add(rollNo);

    const existing = db
      .prepare("SELECT id, name, photoUrl FROM users WHERE lower(rollNo) = lower(?) AND role = 'student'")
      .get(rollNo) as { id: string; name: string; photoUrl: string | null } | undefined;
    if (existing) {
      db.prepare(
        `UPDATE users SET name = ?, department = CASE WHEN ? != '' THEN ? ELSE department END,
                classYear = CASE WHEN ? != '' THEN ? ELSE classYear END,
                section = CASE WHEN ? != '' THEN ? ELSE section END,
                photoUrl = COALESCE(?, photoUrl) WHERE id = ?`
      ).run(name, department, department, classYear, classYear, section, section, photoUrl, existing.id);
      students.push({ studentId: existing.id, rollNo, name, photoUrl: photoUrl ?? existing.photoUrl ?? null, classYear, section, reused: true });
      continue;
    }

    const tempPassword = `Temp-${crypto.randomBytes(6).toString('hex')}!9`;
    try {
      const user = createUserRecord({
        name,
        rollNo,
        email,
        department,
        systemNo: 0,
        role: 'student',
        status: 'active',
        passwordHash: await hashPassword(tempPassword),
        mustChangePassword: true,
        createdBy: actorId,
      } as any);
      db.prepare('UPDATE users SET photoUrl = ?, classYear = ?, section = ? WHERE id = ?').run(photoUrl, classYear, section, user.id);
      students.push({ studentId: user.id, rollNo, name, photoUrl, classYear, section, reused: false, tempPassword });
    } catch {
      rejected.push({ row: r + 1, rollNo, reason: 'Could not create the student record (email may already exist).' });
    }
  }

  return {
    summary: {
      totalRows: rows.length - 1,
      created: students.filter((s) => !s.reused).length,
      reused: students.filter((s) => s.reused).length,
      rejected: rejected.length,
    },
    rejected,
    students,
  };
}
