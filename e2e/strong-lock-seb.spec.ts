import { test, expect, Page } from '@playwright/test';

/**
 * Teacher launch command E2E: teacher Launch on a SEB exam -> student PC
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

test('SEB-required exam: Chrome student blocked with clear screen, teacher sees strong lock', async ({ browser }) => {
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
    data: { csvText: 'registeredNumber,name,classYear,section,department\nSEB001,Seb Student,4,S,CSE\n' },
  });
  expect(registry.ok(), await registry.text()).toBeTruthy();
  const tempPassword = (await registry.json()).students?.[0]?.tempPassword;
  expect(tempPassword).toBeTruthy();

  const teacherRes = await adminCtx.request.post('/api/admin/candidates', {
    data: { name: 'Seb Teacher', rollNo: 'ST002', role: 'teacher', password: 'Temp!Quilt2027', department: 'CSE' },
  });
  expect(teacherRes.ok(), await teacherRes.text()).toBeTruthy();

  const bulk = await adminCtx.request.post('/api/infrastructure/devices/bulk', {
    data: { labRoom: 'Seb Lab', prefix: 'SEBLAB', count: 2 },
  });
  expect(bulk.ok(), await bulk.text()).toBeTruthy();
  const enrollPath = (await bulk.json()).devices?.[0]?.enrollPath;
  expect(enrollPath).toBeTruthy();
  await student.goto(enrollPath);
  await expect(student.getByText(/enrolled/i).first()).toBeVisible();

  const tLogin = await teacherCtx.request.post('/api/auth/login', {
    data: { identifier: 'ST002', password: 'Temp!Quilt2027', portal: 'staff' },
  });
  expect(tLogin.ok()).toBeTruthy();
  const pwChange = await teacherCtx.request.post('/api/auth/password', {
    data: { currentPassword: 'Temp!Quilt2027', newPassword: 'Zebra!Quilt2027' },
  });
  expect(pwChange.ok(), await pwChange.text()).toBeTruthy();
  const examRes = await teacherCtx.request.post('/api/exam', {
    data: { title: 'SEB E2E Exam', description: 'DBMS', duration: 1800, lockMode: 'seb' },
  });
  expect(examRes.ok(), await examRes.text()).toBeTruthy();
  const exam = await examRes.json();
  const examId = exam.id || exam._id;
  for (const difficulty of ['easy', 'medium', 'hard']) {
    const q = await teacherCtx.request.post('/api/questions', {
      data: { text: `Seb ${difficulty} question?`, options: ['A', 'B', 'C', 'D'], correctOption: 0, difficulty, examId },
    });
    expect(q.ok(), await q.text()).toBeTruthy();
  }
  const fromSections = await teacherCtx.request.post(`/api/exam/${examId}/candidates/from-sections`, {
    data: { sections: [{ classYear: '4', section: 'S' }], timetableSlot: 'Tue 10:00' },
  });
  expect(fromSections.ok(), await fromSections.text()).toBeTruthy();

  // Seating + identity approval (teacher UI clicks).
  await teacher.goto(`/teacher/exam/${examId}/candidates`);
  await expect(teacher.getByText(/seating/i).first()).toBeVisible();
  await teacher.getByRole('button', { name: /Assign seats|Re-assign seats/ }).click();
  await expect(teacher.getByText('SEB001').first()).toBeVisible();
  await teacher.getByRole('button', { name: /Approve identity/ }).first().click();
  await expect(teacher.getByText(/approved/i).first()).toBeVisible();

  // Student signs in on the enrolled PC and waits (listener page open).
  await login(student, '/student/login', 'Roll number', 'SEB001', tempPassword, 'Enter student portal');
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

  // Student in Chrome: clear SEB-required message, NO Start button.
  await expect(student.getByText(/This exam needs Safe Exam Browser/)).toBeVisible({ timeout: 20_000 });
  await expect(student.getByText(/cannot be written in Chrome/)).toBeVisible();
  await expect(student.getByRole('button', { name: /Start Exam/ })).toHaveCount(0);

  // Teacher panel names the strong lock and SEB readiness.
  await expect(teacher.getByText(/Strong lock: Safe Exam Browser required/)).toBeVisible({ timeout: 20_000 });

  // Direct API start from Chrome (with enrolled-device proof, so the SEB
  // gate is what refuses) is blocked by the server too.
  const direct = await student.evaluate(async (id) => {
    const device = JSON.parse(window.localStorage.getItem('lab-device-v1') || '{}');
    const res = await fetch(`/api/exam/${id}/session/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-device-id': device.deviceId || '',
        'x-device-credential': device.credential || '',
      },
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  }, examId);
  expect(direct.status).toBe(403);
  expect(direct.body.code).toBe('SEB_REQUIRED');
});
