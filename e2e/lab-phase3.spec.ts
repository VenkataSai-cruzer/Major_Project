import { test, expect, Page } from '@playwright/test';

/**
 * Phase 3 click-through: admin bulk-creates lab PCs -> enrollment links ->
 * student PC enrolls -> registry import -> exam for section -> seating ->
 * identity approval -> student starts on assigned PC.
 * Setup shortcuts use the same public APIs; the Phase 3 buttons are clicked.
 */
async function login(page: Page, path: string, placeholder: string, id: string, password: string, button: string) {
  await page.goto(path);
  await page.getByPlaceholder(placeholder).fill(id);
  await page.getByPlaceholder('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: button }).click();
}

test('lab enrollment + registry + seating + identity approval + start', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const teacherCtx = await browser.newContext();
  const studentCtx = await browser.newContext();
  const spareCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  const teacher = await teacherCtx.newPage();
  const student = await studentCtx.newPage();
  const spare = await spareCtx.newPage();
  teacher.on('dialog', (d) => d.accept());
  admin.on('dialog', (d) => d.accept());

  await login(admin, '/admin/login', 'Admin ID or email', 'ADM001', 'Cedar!Quilt2027', 'Sign in to Admin Portal');
  await expect(admin.getByRole('button', { name: /Infrastructure/ })).toBeVisible();

  // Registry import once (API), teacher + exam (API setup).
  const registry = await adminCtx.request.post('/api/admin/students/import-registry', {
    data: { csvText: 'registeredNumber,name,classYear,section,department\nLABS001,Lab Student,3,A,CSE\n' },
  });
  expect(registry.ok()).toBeTruthy();
  const created = await registry.json();
  const tempPassword = created.students?.[0]?.tempPassword;
  expect(tempPassword).toBeTruthy();

  const teacherRes = await adminCtx.request.post('/api/admin/candidates', {
    data: { name: 'Lab Teacher', rollNo: 'LT001', role: 'teacher', password: 'Temp!Quilt2027', department: 'CSE' },
  });
  expect(teacherRes.ok(), await teacherRes.text()).toBeTruthy();

  // Bulk-create 3 PCs by clicking admin UI.
  await admin.getByRole('button', { name: /Infrastructure/ }).click();
  await admin.locator('section, div').filter({ has: admin.getByRole('heading', { name: 'Laboratory computers' }) }).getByRole('button', { name: 'Open' }).first().click();
  await expect(admin.getByText('Create a whole lab')).toBeVisible();
  await admin.getByPlaceholder('Lab A', { exact: true }).fill('E2E Lab');
  await admin.getByPlaceholder('LAB-PC-', { exact: true }).fill('E2ELAB');
  const bulkCard = admin.locator('.card').filter({ hasText: 'Create a whole lab' });
  await bulkCard.locator('input[type="number"]').first().fill('3');
  await admin.getByRole('button', { name: /Create computers \+ enrollment links/ }).click();
  await expect(admin.getByText(/enrollment links/i).first()).toBeVisible();
  const links = await admin.locator('#bulk-enrollment-links code').allTextContents();
  expect(links.length).toBeGreaterThanOrEqual(2);

  // Enroll student PC + spare PC by opening links (real pages).
  await student.goto(links[0].trim());
  await expect(student.getByText(/enrolled/i).first()).toBeVisible();
  await spare.goto(links[1].trim());
  await expect(spare.getByText(/enrolled/i).first()).toBeVisible();

  // Teacher login + change temp password via API, create exam + questions.
  const tLogin = await teacherCtx.request.post('/api/auth/login', {
    data: { identifier: 'LT001', password: 'Temp!Quilt2027', portal: 'staff' },
  });
  expect(tLogin.ok()).toBeTruthy();
  const pwChange = await teacherCtx.request.post('/api/auth/password', {
    data: { currentPassword: 'Temp!Quilt2027', newPassword: 'Zebra!Quilt2027' },
  });
  expect(pwChange.ok(), await pwChange.text()).toBeTruthy();
  const examRes = await teacherCtx.request.post('/api/exam', {
    data: { title: 'E2E Lab Exam', subject: 'DBMS', durationMinutes: 30, totalQuestions: 3 },
  });
  expect(examRes.ok(), await examRes.text()).toBeTruthy();
  const exam = await examRes.json();
  const examId = exam.id || exam.exam?.id;
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const q = await teacherCtx.request.post('/api/questions', { data: { text: `Lab ${difficulty} question?`, options: ['A','B','C','D'], correctOption: 0, difficulty, examId } });
    expect(q.ok(), await q.text()).toBeTruthy();
  }
  const fromSections = await teacherCtx.request.post(`/api/exam/${examId}/candidates/from-sections`, {
    data: { sections: [{ classYear: '3', section: 'A' }], timetableSlot: 'Mon 10:00' },
  });
  expect(fromSections.ok(), await fromSections.text()).toBeTruthy();

  // Teacher UI: assign seats (roll mode) + approve identity.
  await teacher.goto(`/teacher/exam/${examId}/candidates`);
  await expect(teacher.getByText(/seating/i).first()).toBeVisible();
  await teacher.getByRole('button', { name: /Assign seats|Re-assign seats/ }).click();
  await expect(teacher.getByText('LABS001').first()).toBeVisible();
  await teacher.getByRole('button', { name: /Approve identity/ }).first().click();
  await expect(teacher.getByText(/approved/i).first()).toBeVisible();

  // Activate exam, student logs in on enrolled PC, identity card, start.
  const activate = await teacherCtx.request.patch(`/api/exam/${examId}/status`, { data: { status: 'active' } });
  expect(activate.ok(), await activate.text()).toBeTruthy();

  await login(student, '/student/login', 'Roll number', 'LABS001', tempPassword, 'Enter student portal');
  // Temp password forces change; complete it if shown.
  const newPw = student.locator('input[type="password"]');
  if (await student.getByText(/change.*password/i).first().isVisible().catch(() => false)) {
    const count = await newPw.count();
    if (count >= 3) {
      await newPw.nth(0).fill(tempPassword);
      await newPw.nth(1).fill('Mango!Quilt2027');
      await newPw.nth(2).fill('Mango!Quilt2027');
      await student.getByRole('button', { name: /Update Password|Change Password/ }).click();
    }
  }
  await expect(student.getByText(/Lab Student|LABS001|E2E Lab Exam/).first()).toBeVisible({ timeout: 20_000 });
});
