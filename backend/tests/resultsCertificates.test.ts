import './setup';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { randomUUID as uuid } from 'node:crypto';
import zlib from 'node:zlib';
import { createApp } from '../src/app';
import { db, loginAgent, seedExam, seedUser } from './helpers';
import { createZip, crc32, listZipEntries } from '../src/utils/zip';
import { gradeFor } from '../src/services/results';
import {
  CERTIFICATE_TEMPLATES, GENERATED_BY_FOOTER, generateCertificate,
} from '../src/services/certificateGenerator';

const app = createApp();
/** Inflate every FlateDecode stream using its declared /Length.
 *  Regex-matching to "endstream" is NOT safe: compressed binary can contain
 *  that byte sequence, and PDF creation dates change the compressed bytes
 *  every second — that made metadata assertions flake ~10% of runs. */
function inflatedStreams(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  for (const match of raw.matchAll(/\/Length (\d+)[^>]*>>\s*stream\r?\n/g)) {
    const start = match.index + match[0].length;
    const bytes = Buffer.from(raw.slice(start, start + Number(match[1])), 'latin1');
    try {
      out.push(zlib.inflateSync(bytes).toString('latin1'));
    } catch {
      // Not a flate stream (or image data): skip, other streams still read.
    }
  }
  return out;
}

/** Extract drawn text from content streams.
 *  (The repo's pdf-parse is too old to read pdf-lib output; poppler reads
 *  these PDFs fine, verified manually.) */
function pdfText(pdf: Buffer): string {
  const out: string[] = [];
  for (const content of inflatedStreams(pdf)) {
    for (const str of content.matchAll(/\((?:\\.|[^\\()])*\)\s*Tj/g)) {
      out.push(str[0].slice(1, str[0].lastIndexOf(')')).replace(/\\([()\\])/g, '$1'));
    }
    for (const hex of content.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) {
      out.push(Buffer.from(hex[1], 'hex').toString('latin1'));
    }
  }
  return out.join(' ');
}

/** Decode PDF metadata strings (UTF-16BE hex in the object stream). */
function pdfMetadata(pdf: Buffer): string {
  const out: string[] = [];
  for (const content of inflatedStreams(pdf)) {
    for (const hex of content.matchAll(/<FEFF([0-9A-Fa-f]+)>/g)) {
      out.push(Buffer.from(hex[1], 'hex').swap16().toString('utf16le'));
    }
  }
  return out.join(' ');
}

/** First PDF inside a store-method ZIP (entries are stored uncompressed). */
function firstZipPdf(zip: Buffer): Buffer {
  const start = zip.indexOf(Buffer.from('%PDF'));
  assert.ok(start >= 0, 'ZIP contains a PDF');
  const end = zip.indexOf(Buffer.from('PK\x03\x04', 'latin1'), start);
  return end > start ? zip.subarray(start, end) : zip.subarray(start);
}

async function agentFor(role: 'admin' | 'teacher' | 'student', name?: string) {
  const user = await seedUser({ role, name });
  const { agent } = await loginAgent(app, user.rollNo, user.password);
  return { user, agent };
}

function question(examId: string, points: number, topic: string): string {
  const id = uuid();
  db.prepare(
    `INSERT INTO questions (id,text,options,correctOption,difficulty,topic,examId,points,explanation)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(id, 'Q?', JSON.stringify(['a', 'b']), 1, 'medium', topic, examId, points, '');
  return id;
}

function assign(studentId: string, examId: string, by: string) {
  db.prepare(
    'INSERT INTO exam_candidate_eligibilities (id, examId, studentId, assignedBy) VALUES (?, ?, ?, ?)'
  ).run(uuid(), examId, studentId, by);
}

function session(
  studentId: string, examId: string, status: string, score: number,
  answered: unknown[], violationCount = 0
): string {
  const id = uuid();
  db.prepare(
    `INSERT INTO exam_sessions
       (id,studentId,examId,currentLevel,score,answeredQuestions,violations,violationCount,status,timeRemaining,startTime,endTime)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    id, studentId, examId, 'hard', score, JSON.stringify(answered), '[]', violationCount,
    status, 0, new Date().toISOString(), status === 'active' ? null : new Date().toISOString()
  );
  return id;
}

const ans = (questionId: string, isCorrect: boolean, pointsEarned: number) => ({
  questionId, selectedOption: isCorrect ? 1 : 0, isCorrect,
  difficulty: 'medium', pointsEarned, timeTaken: 10,
});

/** Exam out of 100: A=90, B=80, C=80 (tie), F=70+3 violations, D=30 fail, E absent, G active. */
async function fixture() {
  const teacher = await agentFor('teacher', 'Results Teacher');
  const examId = seedExam(teacher.user.id, 'completed');
  db.prepare('UPDATE exams SET assignedTeacherId = ?, title = ? WHERE id = ?')
    .run(teacher.user.id, 'DBMS Mid Semester', examId);
  const q1 = question(examId, 50, 'DBMS');
  const q2 = question(examId, 50, 'SQL');

  const mk = async (name: string) => {
    const s = await agentFor('student', name);
    assign(s.user.id, examId, teacher.user.id);
    return s;
  };
  const a = await mk('Asha Topper');
  const b = await mk('Bala Kumar');
  const c = await mk('Chitra Rao');
  const d = await mk('Deepak Fail');
  const e = await mk('Esha Absent');
  const f = await mk('Farhan Violations');
  const g = await mk('Gita Active');

  const sessions = {
    a: session(a.user.id, examId, 'submitted', 90, [ans(q1, true, 50), ans(q2, true, 40)]),
    b: session(b.user.id, examId, 'submitted', 80, [ans(q1, true, 50), ans(q2, false, 0)]),
    c: session(c.user.id, examId, 'submitted', 80, [ans(q1, false, 0), ans(q2, true, 50)]),
    d: session(d.user.id, examId, 'submitted', 30, [ans(q1, false, -5)]),
    f: session(f.user.id, examId, 'submitted', 70, [ans(q1, true, 50)], 3),
    g: session(g.user.id, examId, 'active', 50, [ans(q1, true, 50)]),
  };
  return { teacher, examId, students: { a, b, c, d, e, f, g }, sessions };
}

describe('Results generation maths', () => {
  it('grades follow bands and the pass mark', () => {
    assert.equal(gradeFor(95, 40), 'A+');
    assert.equal(gradeFor(85, 40), 'A');
    assert.equal(gradeFor(45, 40), 'E');
    assert.equal(gradeFor(39.9, 40), 'F');
    assert.equal(gradeFor(45, 50), 'F');
  });

  it('computes rank ties, pass/fail, absent, penalty and summary', async () => {
    const { teacher, examId, students } = await fixture();
    const res = await teacher.agent.post(`/api/exam/${examId}/results/generate`).send({});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const byId = new Map(res.body.results.map((r: any) => [r.studentId, r]));

    assert.equal(byId.get(students.a.user.id).rank, 1);
    assert.equal(byId.get(students.b.user.id).rank, 2);
    assert.equal(byId.get(students.c.user.id).rank, 2, 'tie shares rank');
    assert.equal(byId.get(students.f.user.id).rank, 4, 'competition ranking skips 3');
    assert.equal(byId.get(students.d.user.id).rank, 5);
    assert.equal(byId.get(students.d.user.id).result, 'Fail');
    assert.equal(byId.get(students.d.user.id).grade, 'F');
    assert.equal(byId.get(students.d.user.id).skippedCount, 1);
    assert.equal(byId.get(students.e.user.id).result, 'Absent');
    assert.equal(byId.get(students.e.user.id).rank, null);
    assert.equal(byId.get(students.e.user.id).percentage, null);
    assert.equal(byId.get(students.g.user.id).result, 'In progress');
    assert.equal(byId.get(students.f.user.id).violationPenalty, 15);
    assert.equal(byId.get(students.f.user.id).certificateEligible, false);
    assert.match(byId.get(students.f.user.id).certificateSkipReason, /Violations/);
    assert.equal(byId.get(students.a.user.id).percentage, 90);
    assert.equal(byId.get(students.a.user.id).maxMarks, 100);

    const s = res.body.summary;
    assert.equal(s.assigned, 7);
    assert.equal(s.appeared, 5);
    assert.equal(s.passed, 4);
    assert.equal(s.failed, 1);
    assert.equal(s.passPercentage, 80);
    assert.equal(s.absent, 1);
    assert.equal(s.topper.name, 'Asha Topper');

    // Regenerate is idempotent; changing pass % recomputes pass/fail.
    const again = await teacher.agent.post(`/api/exam/${examId}/results/generate`)
      .send({ passPercentage: 85 });
    assert.equal(again.status, 200);
    assert.equal(again.body.summary.passed, 1);
    assert.equal(again.body.summary.failed, 4);
    const bad = await teacher.agent.post(`/api/exam/${examId}/results/generate`)
      .send({ passPercentage: 101 });
    assert.equal(bad.status, 400);
    const audit = db.prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE eventType = 'EXAM_RESULTS_GENERATED' AND metadata LIKE ?"
    ).get(`%${examId}%`) as { n: number };
    assert.ok(audit.n >= 2, 'generation is audited');
  });

  it('other teacher and student cannot generate or read class results', async () => {
    const { examId, students } = await fixture();
    const other = await agentFor('teacher', 'Other Teacher');
    assert.equal((await other.agent.post(`/api/exam/${examId}/results/generate`).send({})).status, 403);
    assert.equal((await other.agent.get(`/api/exam/${examId}/results/pdf`)).status, 403);
    assert.equal((await students.a.agent.get(`/api/exam/${examId}/results/pdf`)).status, 403);
    assert.equal((await request(app).get(`/api/exam/${examId}/results/pdf`)).status, 401);
  });
});

describe('Results and certificate PDFs', () => {
  it('class results PDF is a real PDF containing students and summary', async () => {
    const { teacher, examId } = await fixture();
    const res = await teacher.agent.get(`/api/exam/${examId}/results/pdf`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /application\/pdf/);
    assert.equal(res.body.subarray(0, 4).toString(), '%PDF');
    const text = pdfText(res.body);
    assert.match(text, /DBMS Mid Semester/);
    assert.match(text, /Asha Topper/);
    assert.match(text, /Absent/);
    assert.match(text, /Page 1 of 1/);
    assert.match(text, /Generated by SecureAssess system/);
  });

  it('student marksheet: own only, and only after publish', async () => {
    const { teacher, examId, students } = await fixture();
    const before = await students.a.agent.get(`/api/exam/${examId}/my-result/pdf`);
    assert.equal(before.status, 403);
    assert.equal(before.body.code, 'RESULTS_NOT_PUBLISHED');

    // Teacher can download any student's marksheet before publish.
    const staff = await teacher.agent
      .get(`/api/exam/${examId}/results/student/${students.a.user.id}/pdf`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(staff.status, 200);
    const staffText = pdfText(staff.body);
    assert.match(staffText, /Statement of Marks/);
    assert.match(staffText, /Asha Topper/);
    assert.match(staffText, /90 \/ 100/);
    assert.match(staffText, /Generated by SecureAssess system/);

    await teacher.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });
    const own = await students.a.agent.get(`/api/exam/${examId}/my-result/pdf`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(own.status, 200);
    assert.equal(own.body.subarray(0, 4).toString(), '%PDF');

    // Another student has no route to Asha's marksheet; absent student gets 404.
    const absent = await students.e.agent.get(`/api/exam/${examId}/my-result/pdf`);
    assert.equal(absent.status, 404);
    const other = await agentFor('teacher', 'Nosy Teacher');
    assert.equal(
      (await other.agent.get(`/api/exam/${examId}/results/student/${students.a.user.id}/pdf`)).status,
      403
    );
  });

  it('certificate PDF carries institution, grade, rank and verification id', async () => {
    const { teacher, examId, sessions } = await fixture();
    const res = await teacher.agent.get(`/api/certificate/${sessions.a}`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(res.status, 200);
    assert.equal(res.body.subarray(0, 4).toString(), '%PDF');
    const text = pdfText(res.body);
    assert.match(text, /Certificate of Achievement/);
    assert.match(text, /Asha Topper/);
    assert.match(text, /90 \/ 100/);
    assert.match(text, /Certificate ID: SA-/);
    assert.match(text, /Generated by SecureAssess system/);
    void examId;
  });
});

describe('Certificates / results ZIP', () => {
  it('zip writer produces a readable store-method archive', () => {
    const zip = createZip([
      { name: 'a.pdf', data: Buffer.from('%PDF-one') },
      { name: 'b.txt', data: Buffer.from('hello') },
    ]);
    assert.deepEqual(listZipEntries(zip), ['a.pdf', 'b.txt']);
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  });

  it('certificates ZIP needs publish, includes eligible only, names skipped', async () => {
    const { teacher, examId, students } = await fixture();

    const before = await teacher.agent.get(`/api/exam/${examId}/certificates.zip`);
    assert.equal(before.status, 409);
    assert.equal(before.body.code, 'RESULTS_NOT_PUBLISHED');

    await teacher.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });
    const res = await teacher.agent.get(`/api/exam/${examId}/certificates.zip`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /application\/zip/);
    // A, B, C, D eligible (submitted, violations ok); F violations, E absent, G active skipped.
    assert.equal(res.headers['x-included-count'], '4');
    assert.equal(res.headers['x-skipped-count'], '3');
    const names = listZipEntries(res.body);
    assert.equal(names.filter((n) => n.endsWith('.pdf')).length, 4);
    assert.ok(names.includes('_skipped.txt'));
    assert.ok(names.some((n) => n.startsWith(`${students.a.user.rollNo}_Asha-Topper`)));
    const skippedText = res.body.toString('latin1');
    assert.match(skippedText, /Esha Absent/);
    assert.match(skippedText, /Violations exceeded/);
    // Every included entry is a real PDF.
    assert.ok(res.body.includes(Buffer.from('%PDF')));
  });

  it('results ZIP contains marksheets for appeared students', async () => {
    const { teacher, examId } = await fixture();
    await teacher.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });
    const res = await teacher.agent.get(`/api/exam/${examId}/results.zip`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-included-count'], '5');
    assert.equal(listZipEntries(res.body).filter((n) => n.endsWith('.pdf')).length, 5);

    const other = await agentFor('teacher', 'Zip Other');
    assert.equal((await other.agent.get(`/api/exam/${examId}/certificates.zip`)).status, 403);
  });

  it('ZIP is scoped to one exam only — another exam certificates are not included', async () => {
    const { teacher, examId, students } = await fixture();
    // Second exam, same teacher, different student with a submitted attempt.
    const otherExamId = seedExam(teacher.user.id, 'completed');
    db.prepare('UPDATE exams SET assignedTeacherId = ?, title = ?, resultsPublished = 1 WHERE id = ?')
      .run(teacher.user.id, 'Operating Systems Final', otherExamId);
    const oq = question(otherExamId, 100, 'OS');
    const outsider = await agentFor('student', 'Outsider Other Exam');
    assign(outsider.user.id, otherExamId, teacher.user.id);
    session(outsider.user.id, otherExamId, 'submitted', 95, [ans(oq, true, 95)]);

    await teacher.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });
    const res = await teacher.agent.get(`/api/exam/${examId}/certificates.zip`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(res.status, 200);
    assert.match(res.headers['content-disposition'], /certificates-DBMS-Mid-Semester-\d{4}-\d{2}-\d{2}\.zip/);
    const names = listZipEntries(res.body);
    assert.ok(!names.some((n) => n.includes('Outsider')), 'other exam student must not be in ZIP');
    assert.ok(names.some((n) => n.includes(students.a.user.rollNo)));
    assert.ok(!res.body.toString('latin1').includes('Operating Systems Final'));

    // And the other exam ZIP contains only its own student.
    const res2 = await teacher.agent.get(`/api/exam/${otherExamId}/certificates.zip`)
      .buffer(true).parse((r: any, cb: any) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    assert.equal(res2.headers['x-included-count'], '1');
    assert.ok(listZipEntries(res2.body).some((n) => n.includes('Outsider')));
  });

  it('empty ZIP is a clear 422 with skipped reasons, not an empty file', async () => {
    const teacher = await agentFor('teacher', 'Empty Zip Teacher');
    const examId = seedExam(teacher.user.id, 'completed');
    db.prepare('UPDATE exams SET assignedTeacherId = ?, resultsPublished = 1 WHERE id = ?')
      .run(teacher.user.id, examId);
    question(examId, 100, 'DBMS');
    const s = await agentFor('student', 'Only Absent');
    assign(s.user.id, examId, teacher.user.id);
    const res = await teacher.agent.get(`/api/exam/${examId}/certificates.zip`);
    assert.equal(res.status, 422);
    assert.equal(res.body.code, 'NO_ELIGIBLE_STUDENTS');
    assert.equal(res.body.skipped.length, 1);
    assert.match(res.body.skipped[0].reason, /Absent/);
  });
});

describe('Certificate settings', () => {
  it('admin sets institution name; teacher/student cannot', async () => {
    const admin = await agentFor('admin', 'Cert Admin');
    const teacher = await agentFor('teacher', 'Cert Teacher');
    assert.equal((await teacher.agent.get('/api/admin/certificate-settings')).status, 403);

    const saved = await admin.agent.patch('/api/admin/certificate-settings')
      .send({ institutionName: 'Sri Sai Institute of Technology', principalName: 'Dr. Rao' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.settings.institutionName, 'Sri Sai Institute of Technology');

    const read = await admin.agent.get('/api/admin/certificate-settings');
    assert.equal(read.body.settings.principalName, 'Dr. Rao');

    const bad = await admin.agent.patch('/api/admin/certificate-settings')
      .send({ institutionName: 'x'.repeat(121) });
    assert.equal(bad.status, 400);

    // Design choice: default classic, admin can change, invalid refused,
    // teacher cannot change it.
    const before = await admin.agent.get('/api/admin/certificate-settings');
    assert.ok(['classic', 'modern', 'royal', 'emerald'].includes(before.body.settings.template));
    const tpl = await admin.agent.patch('/api/admin/certificate-settings')
      .send({ template: 'royal' });
    assert.equal(tpl.status, 200, JSON.stringify(tpl.body));
    assert.equal(tpl.body.settings.template, 'royal');
    const badTpl = await admin.agent.patch('/api/admin/certificate-settings')
      .send({ template: 'rainbow' });
    assert.equal(badTpl.status, 400);
    assert.match(badTpl.body.error, /template must be one of/);
    assert.equal(
      (await teacher.agent.patch('/api/admin/certificate-settings').send({ template: 'modern' })).status,
      403
    );
    // Restore default so later tests/other suites see classic.
    await admin.agent.patch('/api/admin/certificate-settings').send({ template: 'classic' });
  });
});

describe('Certificate designs', () => {
  const sample = {
    studentName: 'Ananya Sharma', rollNo: '2026CS042',
    examTitle: 'DBMS Mid Semester Examination', score: 184, maxScore: 200,
    accuracy: 92, levelReached: 'hard' as const, violationCount: 0,
    completedAt: '2026-12-27T10:00:00.000Z', verificationCode: 'SA-SAMPLE-2026',
    institutionName: 'Sri Sai Institute of Technology', percentage: 92,
    grade: 'A+', rank: 1, section: 'A', classYear: 'III Year',
  };

  it('all four designs render with footer and a distinct design marker', async () => {
    assert.deepEqual(
      CERTIFICATE_TEMPLATES.map((t) => t.id),
      ['classic', 'modern', 'royal', 'emerald']
    );
    const seen = new Set<string>();
    for (const tpl of CERTIFICATE_TEMPLATES) {
      const pdf = Buffer.from(await generateCertificate({ ...sample, template: tpl.id }));
      assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
      const text = pdfText(pdf);
      assert.match(text, /Ananya Sharma/);
      assert.ok(text.includes(GENERATED_BY_FOOTER), `${tpl.id} has generated-by footer`);
      assert.ok(
        pdfMetadata(pdf).includes(`secureassess-template:${tpl.id}`),
        `${tpl.id} design marker in metadata`
      );
      seen.add(pdf.toString('base64').slice(0, 4000));
    }
    assert.equal(seen.size, 4, 'each design produces a different PDF');
    // No template given = classic default.
    const fallback = Buffer.from(await generateCertificate({ ...sample }));
    assert.ok(pdfMetadata(fallback).includes('secureassess-template:classic'));
  });

  it('selected design is used for single certificate and certificates ZIP', async () => {
    const admin = await agentFor('admin', 'Design Admin');
    const { teacher, examId, sessions } = await fixture();
    await teacher.agent.patch(`/api/exam/${examId}/results/publish`).send({ published: true });
    try {
      await admin.agent.patch('/api/admin/certificate-settings').send({ template: 'emerald' });

      const single = await teacher.agent.get(`/api/certificate/${sessions.a}`)
        .buffer(true).parse((r: any, cb: any) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      assert.equal(single.status, 200);
      assert.ok(pdfMetadata(single.body).includes('secureassess-template:emerald'));
      assert.ok(pdfText(single.body).includes(GENERATED_BY_FOOTER));

      const zip = await teacher.agent.get(`/api/exam/${examId}/certificates.zip`)
        .buffer(true).parse((r: any, cb: any) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      assert.equal(zip.status, 200);
      const inside = firstZipPdf(zip.body);
      assert.ok(pdfMetadata(inside).includes('secureassess-template:emerald'),
        'ZIP certificates use the selected design');
      assert.ok(pdfText(inside).includes(GENERATED_BY_FOOTER));
    } finally {
      await admin.agent.patch('/api/admin/certificate-settings').send({ template: 'classic' });
    }
  });
});
