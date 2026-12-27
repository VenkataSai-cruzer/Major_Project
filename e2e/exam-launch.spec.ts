import { test, expect, Page } from '@playwright/test';

/**
 * Teacher launch command E2E: teacher clicks Launch exam -> student PC
 * (waiting page open) shows full-window identity + exam details with NO
 * Start button -> teacher clicks Start -> Start appears -> student starts.
 * Setup uses public APIs; Launch/Start/Start-Exam are real button clicks.
 */
async function login(page: Page, path: string, placeholder: string, id: string, password: string, button: string) {
  await page.goto(path);
  await page.getByPlaceholder(placeholder).fill(id);
  await page.getByPlaceholder('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: button }).click();
}

test('teacher launch -> identity screen, no start -> teacher Start -> student starts', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const teacherCtx = await browser.newContext();
  const studentCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  const teacher = await teacherCtx.newPage();
  const student = await studentCtx.newPage();
  teacher.on('dialog', (d) => d.accept());
  admin.on('dialog', (d) => d.accept());

  await login(admin, '/admin/login', 'Admin ID or email', 'ADM001', 'Cedar!Quilt2027', 'Sign in to Admin Portal');
  await expect(admin.getByRole('button', { name: /Infrastructure/ })).toBeVisible();

  const registry = await adminCtx.request.post('/api/admin/students/import-registry', {
    data: { csvText: 'registeredNumber,name,classYear,section,department\nLNCH001,Launch Student,3,B,CSE\n' },
  });
  expect(registry.ok(), await registry.text()).toBeTruthy();
  const tempPassword = (await registry.json()).students?.[0]?.tempPassword;
  expect(tempPassword).toBeTruthy();

  const teacherRes = await adminCtx.request.post('/api/admin/candidates', {
    data: { name: 'Launch Teacher', rollNo: 'LT002', role: 'teacher', password: 'Temp!Quilt2027', department: 'CSE' },
  });
  expect(teacherRes.ok(), await teacherRes.text()).toBeTruthy();

  const bulk = await adminCtx.request.post('/api/infrastructure/devices/bulk', {
    data: { labRoom: 'Launch Lab', prefix: 'LNCHLAB', count: 2 },
  });
  expect(bulk.ok(), await bulk.text()).toBeTruthy();
  const enrollPath = (await bulk.json()).devices?.[0]?.enrollPath;
  expect(enrollPath).toBeTruthy();
  await student.goto(enrollPath);
  await expect(student.getByText(/enrolled/i).first()).toBeVisible();

  const tLogin = await teacherCtx.request.post('/api/auth/login', {
    data: { identifier: 'LT002', password: 'Temp!Quilt2027', portal: 'staff' },
  });
  expect(tLogin.ok()).toBeTruthy();
  const pwChange = await teacherCtx.request.post('/api/auth/password', {
    data: { currentPassword: 'Temp!Quilt2027', newPassword: 'Zebra!Quilt2027' },
  });
  expect(pwChange.ok(), await pwChange.text()).toBeTruthy();
  const examRes = await teacherCtx.request.post('/api/exam', {
    data: { title: 'Launch E2E Exam', description: 'DBMS', duration: 1800 },
  });
  expect(examRes.ok(), await examRes.text()).toBeTruthy();
  const exam = await examRes.json();
  const examId = exam.id || exam._id;
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const q = await teacherCtx.request.post('/api/questions', {
      data: { text: `Launch ${difficulty} question?`, options: ['A', 'B', 'C', 'D'], correctOption: 0, difficulty, examId },
    });
    expect(q.ok(), await q.text()).toBeTruthy();
  }
  const fromSections = await teacherCtx.request.post(`/api/exam/${examId}/candidates/from-sections`, {
    data: { sections: [{ classYear: '3', section: 'B' }], timetableSlot: 'Tue 10:00' },
  });
  expect(fromSections.ok(), await fromSections.text()).toBeTruthy();

  // Seating + identity approval (teacher UI clicks).
  await teacher.goto(`/teacher/exam/${examId}/candidates`);
  await expect(teacher.getByText(/seating/i).first()).toBeVisible();
  await teacher.getByRole('button', { name: /Assign seats|Re-assign seats/ }).click();
  await expect(teacher.getByText('LNCH001').first()).toBeVisible();
  await teacher.getByRole('button', { name: /Approve identity/ }).first().click();
  await expect(teacher.getByText(/approved/i).first()).toBeVisible();

  // Student signs in on the enrolled PC and waits (listener page open).
  await login(student, '/student/login', 'Roll number', 'LNCH001', tempPassword, 'Enter student portal');
  // Temp password forces a change before the waiting page.
  await expect(student.getByRole('heading', { name: 'Change Password' })).toBeVisible({ timeout: 20_000 });
  const pwInputs = student.locator('input[type="password"]');
  await pwInputs.nth(0).fill(tempPassword);
  await pwInputs.nth(1).fill('Mango!Quilt2027');
  await pwInputs.nth(2).fill('Mango!Quilt2027');
  await student.getByRole('button', { name: /Update Password|Change Password/ }).click();
  await expect(student.getByText(/password.*(updated|changed)/i).first()).toBeVisible({ timeout: 20_000 });
  await student.goto('/student');
  await expect(student.getByText(/Waiting for Exam/).first()).toBeVisible({ timeout: 20_000 });

  // Teacher dashboard: select exam, click Launch exam.
  await teacher.goto('/teacher');
  await teacher.locator('select').first().selectOption(examId);
  await teacher.getByRole('button', { name: /Launch exam/ }).click();

  // Student PC: identity + exam details, and NO Start button yet.
  await expect(student.getByText('Launch E2E Exam')).toBeVisible({ timeout: 20_000 });
  await expect(student.getByRole('dialog', { name: 'Exam launch screen' }).getByText(/Registered number:/)).toBeVisible();
  await expect(student.getByText(/Waiting for your teacher to start/)).toBeVisible();
  await expect(student.getByRole('button', { name: /Start Exam/ })).toHaveCount(0);

  // Teacher sees launch status counts.
  await expect(teacher.getByText(/1\/1 launched/)).toBeVisible({ timeout: 20_000 });

  // Teacher clicks Start -> Start button appears for the student.
  await teacher.getByRole('button', { name: /Start Exam/ }).click();
  const startButton = student.getByRole('button', { name: /Start Exam/ });
  await expect(startButton).toBeVisible({ timeout: 20_000 });
  await expect(startButton).toBeEnabled();
  await startButton.click();

  // Exam begins: a question is served.
  await expect(student.getByText(/Launch (easy|medium|hard) question\?/)).toBeVisible({ timeout: 20_000 });
});
