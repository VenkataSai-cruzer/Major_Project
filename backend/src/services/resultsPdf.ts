import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import type { ComputedResult, ResultsSummary } from './results';
import { GENERATED_BY_FOOTER } from './certificateGenerator';

const NAVY = rgb(0.07, 0.13, 0.32);
const GOLD = rgb(0.72, 0.53, 0.13);
const INK = rgb(0.16, 0.16, 0.2);
const MUTED = rgb(0.42, 0.42, 0.46);
const ROW_ALT = rgb(0.955, 0.965, 0.985);
const GREEN = rgb(0.05, 0.45, 0.25);
const RED = rgb(0.72, 0.12, 0.12);

function clean(text: string): string {
  return (text || '')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
    .split('').filter((ch) => ch.charCodeAt(0) <= 255).join('').trim();
}

function truncate(font: PDFFont, text: string, size: number, maxWidth: number): string {
  let t = clean(text);
  while (t.length > 1 && font.widthOfTextAtSize(t, size) > maxWidth) t = t.slice(0, -1);
  return t === clean(text) ? t : `${t.slice(0, -1)}...`;
}

export interface ClassResultsPdfInput {
  institutionName: string;
  examTitle: string;
  examDate: string | null;
  sectionLabel: string;
  passPercentage: number;
  maxMarks: number;
  rows: ComputedResult[];
  summary: ResultsSummary;
  generatedAt: string;
}

/** Class results sheet: A4 portrait, repeating header, page numbers. */
export async function generateClassResultsPdf(input: ClassResultsPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Results - ${clean(input.examTitle)}`);
  const serifBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const sansBold = await doc.embedFont(StandardFonts.HelveticaBold);

  const W = 595.28;
  const H = 841.89;
  const margin = 42;
  const cols = [
    { label: 'Rank', x: margin, w: 36, align: 'center' as const },
    { label: 'Registered No', x: margin + 36, w: 92, align: 'left' as const },
    { label: 'Student Name', x: margin + 128, w: 158, align: 'left' as const },
    { label: 'Score', x: margin + 286, w: 62, align: 'center' as const },
    { label: '%', x: margin + 348, w: 44, align: 'center' as const },
    { label: 'Grade', x: margin + 392, w: 42, align: 'center' as const },
    { label: 'Result', x: margin + 434, w: 77, align: 'center' as const },
  ];
  const tableW = W - margin * 2;

  // Rank order first (absent last, by roll number) — a results sheet reads
  // topper-first, unlike the roster.
  const rows = [...input.rows].sort((a, b) => {
    if (a.rank && b.rank) return a.rank - b.rank || a.rollNo.localeCompare(b.rollNo);
    if (a.rank) return -1;
    if (b.rank) return 1;
    return a.rollNo.localeCompare(b.rollNo);
  });

  let page!: PDFPage;
  let y = 0;
  let pageNo = 0;
  const pages: PDFPage[] = [];

  const header = (first: boolean) => {
    page = doc.addPage([W, H]);
    pages.push(page);
    pageNo += 1;
    page.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: NAVY });
    page.drawRectangle({ x: 0, y: H - 11, width: W, height: 3, color: GOLD });
    let top = H - 52;
    if (first) {
      const inst = clean(input.institutionName).toUpperCase();
      page.drawText(inst, {
        x: W / 2 - sansBold.widthOfTextAtSize(inst, 13) / 2, y: top, size: 13, font: sansBold, color: NAVY,
      });
      top -= 30;
      const title = truncate(serifBold, input.examTitle, 19, tableW);
      page.drawText(title, {
        x: W / 2 - serifBold.widthOfTextAtSize(title, 19) / 2, y: top, size: 19, font: serifBold, color: NAVY,
      });
      top -= 20;
      const sub = [
        'Examination Results',
        input.sectionLabel,
        input.examDate ? new Date(input.examDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }) : '',
        `Max marks: ${input.maxMarks}`,
        `Pass: ${input.passPercentage}%`,
      ].filter(Boolean).join('   |   ');
      page.drawText(sub, {
        x: W / 2 - sans.widthOfTextAtSize(sub, 10) / 2, y: top, size: 10, font: sans, color: MUTED,
      });
      top -= 26;
      const s = input.summary;
      const stats: Array<[string, string]> = [
        ['Appeared', `${s.appeared} / ${s.assigned}`],
        ['Passed', `${s.passed}`],
        ['Pass %', `${s.passPercentage}%`],
        ['Class average', `${s.averagePercentage}%`],
        ['Topper', s.topper ? `${s.topper.name} (${s.topper.score})` : '-'],
      ];
      const boxW = tableW / stats.length;
      stats.forEach(([label, value], i) => {
        const x = margin + i * boxW;
        page.drawRectangle({ x: x + 2, y: top - 34, width: boxW - 4, height: 40, color: ROW_ALT, borderColor: GOLD, borderWidth: 0.6 });
        let vSize = 11;
        while (vSize > 7.5 && sansBold.widthOfTextAtSize(clean(value), vSize) > boxW - 12) vSize -= 0.5;
        const v = truncate(sansBold, value, vSize, boxW - 12);
        page.drawText(v, { x: x + boxW / 2 - sansBold.widthOfTextAtSize(v, vSize) / 2, y: top - 14, size: vSize, font: sansBold, color: NAVY });
        page.drawText(label, { x: x + boxW / 2 - sans.widthOfTextAtSize(label, 8) / 2, y: top - 27, size: 8, font: sans, color: MUTED });
      });
      top -= 58;
    } else {
      const title = truncate(sansBold, `${input.examTitle} - Results (continued)`, 11, tableW);
      page.drawText(title, { x: margin, y: top, size: 11, font: sansBold, color: NAVY });
      top -= 24;
    }
    // Column header
    page.drawRectangle({ x: margin, y: top - 6, width: tableW, height: 22, color: NAVY });
    for (const col of cols) {
      const w = sansBold.widthOfTextAtSize(col.label, 9);
      const x = col.align === 'center' ? col.x + (col.w - w) / 2 : col.x + 6;
      page.drawText(col.label, { x, y: top + 1, size: 9, font: sansBold, color: rgb(1, 1, 1) });
    }
    y = top - 6;
  };

  header(true);
  rows.forEach((row, index) => {
    if (y < 86) header(false);
    const rowH = 20;
    y -= rowH;
    if (index % 2 === 1) page.drawRectangle({ x: margin, y, width: tableW, height: rowH, color: ROW_ALT });
    page.drawLine({ start: { x: margin, y }, end: { x: margin + tableW, y }, thickness: 0.4, color: rgb(0.85, 0.87, 0.92) });
    const cells = [
      row.rank ? `${row.rank}` : '-',
      row.rollNo,
      row.name,
      row.percentage === null ? '-' : `${row.score} / ${row.maxMarks}`,
      row.percentage === null ? '-' : `${row.percentage}`,
      row.grade ?? '-',
      row.result,
    ];
    cells.forEach((cell, i) => {
      const col = cols[i];
      const isResult = i === 6;
      const font = isResult ? sansBold : sans;
      const text = truncate(font, cell, 9.5, col.w - 10);
      const w = font.widthOfTextAtSize(text, 9.5);
      const x = col.align === 'center' ? col.x + (col.w - w) / 2 : col.x + 6;
      const color = isResult
        ? row.result === 'Pass' ? GREEN : row.result === 'Fail' || row.result === 'Disqualified' ? RED : MUTED
        : INK;
      page.drawText(text, { x, y: y + 6.5, size: 9.5, font, color });
    });
  });

  if (rows.length === 0) {
    page.drawText('No students were assigned to this examination.', {
      x: margin, y: y - 28, size: 11, font: sans, color: MUTED,
    });
  }

  const generated = new Date(input.generatedAt).toLocaleString('en-IN');
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: margin, y: 52 }, end: { x: W - margin, y: 52 }, thickness: 0.6, color: GOLD });
    p.drawText(`${GENERATED_BY_FOOTER} on ${generated}`, { x: margin, y: 40, size: 8, font: sans, color: MUTED });
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(label, { x: W - margin - sans.widthOfTextAtSize(label, 8), y: 40, size: 8, font: sans, color: MUTED });
  });

  return doc.save();
}

export interface StudentResultPdfInput {
  institutionName: string;
  examTitle: string;
  examDate: string | null;
  passPercentage: number;
  row: ComputedResult;
  generatedAt: string;
}

/** Individual marksheet-style result PDF. */
export async function generateStudentResultPdf(input: StudentResultPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(`Result - ${clean(input.row.name)}`);
  const page = doc.addPage([595.28, 841.89]);
  const { width: W, height: H } = page.getSize();
  const margin = 48;
  const serifBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const serif = await doc.embedFont(StandardFonts.TimesRoman);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const sansBold = await doc.embedFont(StandardFonts.HelveticaBold);
  const row = input.row;

  page.drawRectangle({ x: 0, y: H - 10, width: W, height: 10, color: NAVY });
  page.drawRectangle({ x: 0, y: H - 14, width: W, height: 4, color: GOLD });
  page.drawRectangle({ x: 26, y: 26, width: W - 52, height: H - 52, borderColor: NAVY, borderWidth: 1.6 });
  page.drawRectangle({ x: 32, y: 32, width: W - 64, height: H - 64, borderColor: GOLD, borderWidth: 0.8 });

  const centered = (text: string, y: number, size: number, font: PDFFont, color = NAVY) => {
    const t = truncate(font, text, size, W - margin * 2);
    page.drawText(t, { x: W / 2 - font.widthOfTextAtSize(t, size) / 2, y, size, font, color });
  };

  let y = H - 78;
  centered(clean(input.institutionName).toUpperCase(), y, 14, sansBold);
  y -= 34;
  centered('Statement of Marks', y, 26, serifBold);
  y -= 26;
  centered(input.examTitle, y, 14, serif, INK);
  if (input.examDate) {
    y -= 18;
    centered(
      new Date(input.examDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }),
      y, 10, sans, MUTED
    );
  }
  y -= 22;
  page.drawLine({ start: { x: margin + 60, y }, end: { x: W - margin - 60, y }, thickness: 1.1, color: GOLD });

  // Student details
  y -= 30;
  const details: Array<[string, string]> = [
    ['Student Name', row.name],
    ['Registered No', row.rollNo],
    ['Class / Section', [row.classYear, row.section].filter(Boolean).join(' - ') || '-'],
    ['Department', row.department || '-'],
  ];
  for (const [label, value] of details) {
    page.drawText(label, { x: margin + 24, y, size: 11, font: sans, color: MUTED });
    page.drawText(truncate(sansBold, value, 11.5, 280), { x: margin + 190, y, size: 11.5, font: sansBold, color: INK });
    y -= 22;
  }

  // Headline result boxes
  y -= 12;
  const boxes: Array<[string, string]> = [
    ['SCORE', row.percentage === null ? '-' : `${row.score} / ${row.maxMarks}`],
    ['PERCENTAGE', row.percentage === null ? '-' : `${row.percentage}%`],
    ['GRADE', row.grade ?? '-'],
    ['RANK', row.rank ? `#${row.rank}` : '-'],
    ['RESULT', row.result.toUpperCase()],
  ];
  const boxW = (W - margin * 2 - 32) / boxes.length;
  boxes.forEach(([label, value], i) => {
    const x = margin + 16 + i * boxW;
    const isResult = label === 'RESULT';
    page.drawRectangle({
      x: x + 3, y: y - 52, width: boxW - 6, height: 60,
      color: isResult ? (row.result === 'Pass' ? rgb(0.9, 0.97, 0.92) : rgb(0.98, 0.92, 0.92)) : ROW_ALT,
      borderColor: GOLD, borderWidth: 0.7,
    });
    const v = truncate(sansBold, value, 14, boxW - 14);
    page.drawText(v, {
      x: x + boxW / 2 - sansBold.widthOfTextAtSize(v, 14) / 2, y: y - 28, size: 14, font: sansBold,
      color: isResult ? (row.result === 'Pass' ? GREEN : RED) : NAVY,
    });
    page.drawText(label, {
      x: x + boxW / 2 - sans.widthOfTextAtSize(label, 7.5) / 2, y: y - 44, size: 7.5, font: sans, color: MUTED,
    });
  });
  y -= 88;

  const sectionTitle = (title: string) => {
    page.drawText(title, { x: margin + 16, y, size: 12.5, font: sansBold, color: NAVY });
    y -= 8;
    page.drawLine({ start: { x: margin + 16, y }, end: { x: W - margin - 16, y }, thickness: 0.7, color: GOLD });
    y -= 22;
  };
  const line = (label: string, value: string) => {
    page.drawText(label, { x: margin + 24, y, size: 11, font: sans, color: INK });
    const v = clean(value);
    page.drawText(v, { x: W - margin - 24 - sansBold.widthOfTextAtSize(v, 11), y, size: 11, font: sansBold, color: NAVY });
    y -= 19;
  };

  sectionTitle('Answer Summary');
  line('Questions answered', `${row.answeredCount}`);
  line('Correct', `${row.correctCount}`);
  line('Wrong', `${row.wrongCount}`);
  line('Skipped / not reached', row.skippedCount === null ? '-' : `${row.skippedCount}`);
  line('Accuracy', row.answeredCount ? `${row.accuracy}%` : '-');
  if (row.violationCount > 0) {
    line(`Violation penalty (${row.violationCount} x deduction)`, `-${row.violationPenalty} marks`);
  }
  line('Pass mark', `${input.passPercentage}%`);
  y -= 8;

  if (row.difficultyBreakdown.length) {
    sectionTitle('Performance by Difficulty');
    for (const b of row.difficultyBreakdown) {
      line(b.label, `${b.correct} / ${b.total} correct   (${b.marks} marks)`);
    }
    y -= 8;
  }
  if (row.topicBreakdown.length) {
    sectionTitle('Performance by Topic');
    for (const b of row.topicBreakdown.slice(0, 10)) {
      if (y < 108) break;
      line(truncate(sans, b.label, 11, 300), `${b.correct} / ${b.total} correct   (${b.marks} marks)`);
    }
  }

  const generated = new Date(input.generatedAt).toLocaleString('en-IN');
  page.drawLine({ start: { x: margin + 16, y: 84 }, end: { x: W - margin - 16, y: 84 }, thickness: 0.6, color: GOLD });
  page.drawText(`${GENERATED_BY_FOOTER} on ${generated}`, { x: margin + 16, y: 68, size: 8.5, font: sans, color: MUTED });
  const note = 'This is a computer-generated statement of marks.';
  page.drawText(note, { x: W - margin - 16 - sans.widthOfTextAtSize(note, 8.5), y: 68, size: 8.5, font: sans, color: MUTED });
  if (row.certificateCode) {
    page.drawText(`Certificate ID: ${row.certificateCode}`, { x: margin + 16, y: 54, size: 8.5, font: sans, color: MUTED });
  }

  return doc.save();
}
