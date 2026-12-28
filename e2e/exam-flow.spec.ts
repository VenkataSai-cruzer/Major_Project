import { test, expect, Page } from '@playwright/test';

/**
 * Full lab exam, clicking real buttons in all three apps:
 * admin creates teacher -> student registers -> admin approves ->
 * teacher (forced password change) creates exam + questions, assigns
 * student -> student waits -> teacher Start -> student answers,
 * tab-switch warning, second tab blocked, refresh resume,
 * teacher pause/resume -> answer rest -> teacher Stop ->
 * result hidden -> teacher publishes -> student result + certificate.
 */
const TEACHER = { rollNo: 'T001', temp: 'Temp!Quilt2027', password: 'Zebra!Quilt2027' };
const STUDENT = { rollNo: 'S001', password: 'Mango!Quilt2027' };
const EXAM_TITLE = 'E2E DBMS Exam';

async function login(page: Page, path: string, idPlaceholder: string, id: string, password: string, button: string) {
  await page.goto(path);
  await page.getByPlaceholder(idPlaceholder).fill(id);
  await page.getByPlaceholder('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: button }).click();
}

test('student lobby: no login, unenrolled PC shows clear invigilator message', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(/call the invigilator/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByPlaceholder(/password/i)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test('full exam flow end to end', async ({ browser }) => {
  const adminCtx = await browser.newContext();
  const teacherCtx = await browser.newContext();
  const studentCtx = await browser.newContext();
  const admin = await adminCtx.newPage();
  const teacher = await teacherCtx.newPage();
  const student = await studentCtx.newPage();
  teacher.on('dialog', (d) => d.accept());

  // ── Admin login + create teacher ──────────────────────────────────────
  await login(admin, '/admin/login', 'Admin ID or email', 'ADM001', 'Cedar!Quilt2027', 'Sign In');
  await admin.getByRole('link', { name: 'People', exact: true }).click();
  await expect(admin.getByRole('button', { name: /New Account/ })).toBeVisible();
  await admin.getByRole('button', { name: /New Account/ }).click();
  await admin.locator('select').filter({ hasText: 'Teacher / Proctor' }).selectOption('teacher');
  const createForm = admin.locator('form').filter({ hasText: 'Initial password' });
  await createForm.locator('input').nth(0).fill('Test Teacher');
  await createForm.locator('input').nth(1).fill(TEACHER.rollNo);
  await admin.locator('input[type="password"]').fill(TEACHER.temp);
  await admin.getByRole('button', { name: 'Create Account', exact: true }).press('Enter');
  await expect(admin.getByText('Account Activation Link')).toBeVisible();
  await admin.getByRole('button', { name: 'Close', exact: true }).press('Enter');
  await expect(admin.getByText('Account Activation Link')).toBeHidden();
  await expect(admin.getByRole('heading', { name: 'Create Account' })).toBeHidden();
  await expect(admin.getByText(TEACHER.rollNo)).toBeVisible();

  // ── Student self-registers ────────────────────────────────────────────
  await student.goto('/register');
  const reg = student.locator('form input');
  await reg.nth(0).fill('Test Student');
  await reg.nth(1).fill(STUDENT.rollNo);
  await reg.nth(2).fill('CSE');
  await reg.nth(4).fill(STUDENT.password);
  await reg.nth(5).fill(STUDENT.password);
  await student.getByRole('button', { name: 'Submit Registration' }).click();
  await expect(student.getByRole('heading', { name: 'Registration Submitted' })).toBeVisible();

  // ── Admin approves student ────────────────────────────────────────────
  await admin.getByRole('button', { name: /Refresh/ }).click();
  await admin.getByPlaceholder('Search by name, roll number or email').fill(STUDENT.rollNo);
  await expect(admin.getByText('Test Student')).toBeVisible();
  await admin.getByRole('button', { name: 'Approve' }).click();
  await expect(admin.getByText(/approved/i).first()).toBeVisible();

  // Enroll the student PC (lobby identity comes from device + seat).
  const bulk = await adminCtx.request.post('/api/infrastructure/devices/bulk', {
    data: { labRoom: 'Flow Lab', prefix: 'ZZZFLOW', count: 2 },
  });
  expect(bulk.ok(), await bulk.text()).toBeTruthy();
  await student.goto((await bulk.json()).devices[0].enrollPath);
  await expect(student.getByText(/enrolled/i).first()).toBeVisible();

  // ── Teacher login: temp password must be changed first ───────────────
  await login(teacher, '/teacher/login', 'Staff ID or email', TEACHER.rollNo, TEACHER.temp, 'Sign In');
  await expect(teacher.getByRole('heading', { name: 'Account Settings' })).toBeVisible();
  const pw = teacher.locator('form input[type="password"]');
  await pw.nth(0).fill(TEACHER.temp);
  await pw.nth(1).fill(TEACHER.password);
  await pw.nth(2).fill(TEACHER.password);
  await teacher.getByRole('button', { name: 'Update Password' }).click();
  await expect(teacher.getByText(/password.*(updated|changed)/i).first()).toBeVisible();
  await teacher.goto('/teacher');
  await expect(teacher.getByRole('button', { name: /New exam/i })).toBeVisible();

  // ── Teacher creates exam ──────────────────────────────────────────────
  await teacher.getByRole('button', { name: /New exam/i }).click();
  await teacher.getByPlaceholder('e.g. Computer Networks Mid-Term').fill(EXAM_TITLE);
  await teacher.locator('form input[type="number"]').nth(1).fill('5'); // violation threshold
  await teacher.getByRole('button', { name: 'Create Exam' }).press('Enter');
  await expect(teacher.getByText('Exam created!')).toBeVisible();

  // Exams page -> this exam -> 1 Prepare (Questions & settings)
  await teacher.getByRole('link', { name: 'Exams', exact: true }).click();
  const examRow = teacher.locator('tr').filter({ hasText: EXAM_TITLE });
  await expect(examRow).toBeVisible();
  const prepareHref = await examRow.getByRole('link', { name: /1 Prepare/ }).getAttribute('href');
  const examValue = prepareHref!.split('/')[3];
  await examRow.getByRole('link', { name: /1 Prepare/ }).click();
  await expect(teacher.getByRole('heading', { name: EXAM_TITLE })).toBeVisible();

  // ── Add one question per difficulty (correct = option B) ─────────────
  for (const level of ['easy', 'medium', 'hard'] as const) {
    await teacher.getByRole('button', { name: 'Add Question' }).first().click();
    await teacher.locator('form textarea').first().fill(`E2E ${level} question: pick Right`);
    const options = teacher.locator('form input.input.flex-1');
    await options.nth(0).fill('Wrong');
    await options.nth(1).fill('Right');
    await options.nth(2).fill('Also wrong');
    await options.nth(3).fill('Still wrong');
    await teacher.getByRole('button', { name: 'Correct', exact: true }).nth(1).click();
    await teacher.locator('form select').selectOption(level);
    await teacher.getByPlaceholder('e.g. Networking').fill('E2E');
    await teacher.locator('form').getByRole('button', { name: 'Add Question' }).press('Enter');
    await expect(teacher.getByText('Question added').first()).toBeVisible();
  }
  await expect(teacher.getByText('3 questions total')).toBeVisible();

  // ── Assign student ────────────────────────────────────────────────────
  await teacher.getByRole('button', { name: /Students & seats/ }).click();
  await expect(teacher.getByText('Test Student')).toBeVisible();
  await teacher.locator('label').filter({ hasText: 'Test Student' }).locator('input[type="checkbox"]').check();
  await teacher.getByRole('button', { name: /Assign 1/ }).click();
  await expect(teacher.getByText(/assigned/i).first()).toBeVisible();
  // Seat assignment + invigilator identity approval (lobby identity).
  await teacher.locator('#seating-lab-room').fill('Flow Lab');
  await teacher.getByRole('button', { name: /Assign seats|Re-assign seats/ }).click();
  await expect(teacher.getByText(STUDENT.rollNo).first()).toBeVisible();
  await teacher.getByRole('button', { name: /Approve identity/ }).first().click();
  await expect(teacher.getByText(/approved/i).first()).toBeVisible();
  await teacher.getByRole('button', { name: /Next: Launch/ }).click();

  // ── Student lobby: no login, details automatic, Start OFF ────────────
  await student.goto('/');
  await expect(teacher).toHaveURL(new RegExp(`/teacher/exam/${examValue}/launch`));
  await teacher.getByRole('button', { name: /Launch exam/ }).click();
  await expect(student.getByText('Test Student')).toBeVisible({ timeout: 20_000 });
  await expect(student.getByText(/Waiting for teacher to start/)).toBeVisible();
  await expect(student.getByRole('button', { name: /Waiting for teacher to start/ })).toBeDisabled();

  // ── Teacher starts -> student Start enables ───────────────────────────
  await teacher.getByRole('button', { name: 'Start Exam' }).click();
  const startBtn = student.getByRole('button', { name: /Start Exam/ });
  await expect(startBtn).toBeEnabled({ timeout: 20_000 });
  await startBtn.click();
  await expect(student).toHaveURL(/\/student\/exam\//, { timeout: 20_000 });
  await expect(student.getByText(/E2E easy question/)).toBeVisible();

  // Answer Q1 correctly
  await student.getByRole('button', { name: /Right/ }).click();
  await student.getByRole('button', { name: 'Save & Next' }).click();
  await expect(student.getByText(/E2E medium question/)).toBeVisible();

  // Tab-switch warning (blur) -> one warning shown
  await student.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(student.getByText(/1 warning/)).toBeVisible();

  // Second tab in same login is blocked by single-window lease
  const secondTab = await studentCtx.newPage();
  await secondTab.goto(student.url());
  await expect(secondTab.getByText(/already open in another window/i).first()).toBeVisible();
  await secondTab.close();

  // Refresh resumes same exam/question
  await student.reload();
  await expect(student.getByText(/E2E medium question/)).toBeVisible();

  // Teacher Monitor page: pause -> student sees paused screen; resume -> back
  await teacher.getByRole('link', { name: /3 Monitor/ }).first().click();
  await teacher.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(student.getByRole('heading', { name: 'Exam paused' })).toBeVisible();
  await teacher.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(student.getByRole('heading', { name: 'Exam paused' })).toBeHidden();

  // Answer remaining questions
  await student.getByRole('button', { name: /Right/ }).click();
  await student.getByRole('button', { name: 'Save & Next' }).click();
  await expect(student.getByText(/E2E hard question/)).toBeVisible();
  await student.getByRole('button', { name: /Right/ }).click();
  await student.getByRole('button', { name: 'Save & Next' }).click();

  // Exam completes (all questions answered) or teacher Stop finalizes
  const completed = student.waitForURL(/\/student\/complete\//, { timeout: 10_000 }).then(() => true).catch(() => false);
  if (!(await completed)) {
    await teacher.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(student).toHaveURL(/\/student\/complete\//, { timeout: 20_000 });
  }

  // Result hidden before publish
  await expect(student.getByText('Results are not published yet')).toBeVisible();

  // Teacher generates + publishes from Results page
  await teacher.goto(`/teacher/exam/${examValue}/results`);
  await teacher.getByRole('button', { name: /Generate results/ }).click();
  await expect(teacher.getByText(/Last generated/)).toBeVisible();
  await teacher.getByRole('button', { name: 'Publish results' }).click();
  await expect(teacher.getByText(/Published to students/)).toBeVisible();

  // Class results PDF for this exam downloads
  const resultsPdfPromise = teacher.waitForEvent('download');
  await teacher.getByRole('button', { name: /Results PDF/ }).click();
  const resultsPdf = await resultsPdfPromise;
  expect(resultsPdf.suggestedFilename()).toMatch(/results-.*\.pdf/);

  // Certificates ZIP for this exam only downloads
  const zipPromise = teacher.waitForEvent('download');
  await teacher.getByRole('button', { name: /Certificates ZIP/ }).click();
  const zip = await zipPromise;
  expect(zip.suggestedFilename()).toMatch(/certificates-.*\.zip/);
  const zipPath = await zip.path();
  expect(zipPath).toBeTruthy();

  // Student now sees score + certificate, download works
  await student.reload();
  await expect(student.getByText('Total Score')).toBeVisible();
  const downloadPromise = student.waitForEvent('download');
  await student.getByRole('button', { name: 'Download Certificate' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/certificate-.*\.pdf/);

  // Student result PDF (marksheet) downloads after publish
  const resultPromise = student.waitForEvent('download');
  await student.getByRole('button', { name: 'Download Result PDF' }).click();
  const resultPdf = await resultPromise;
  expect(resultPdf.suggestedFilename()).toMatch(/result.*\.pdf/);

  await adminCtx.close();
  await teacherCtx.close();
  await studentCtx.close();
});
