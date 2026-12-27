import { test, expect } from '@playwright/test';

/**
 * Phase 4 click-through: admin opens Backup & Recovery, presses Backup Now,
 * sees success + history row. No silent failure: result is on screen.
 */
test('admin backup now + status + history', async ({ browser }) => {
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  admin.on('dialog', (d) => d.accept());

  await admin.goto('/admin/login');
  await admin.getByPlaceholder('Admin ID or email').fill('ADM001');
  await admin.getByPlaceholder('Password', { exact: true }).fill('Cedar!Quilt2027');
  await admin.getByRole('button', { name: 'Sign in to Admin Portal' }).click();
  await expect(admin.getByRole('button', { name: /Backup & Recovery/ })).toBeVisible();

  await admin.getByRole('button', { name: /Backup & Recovery/ }).click();
  await expect(admin.getByText('Backup History')).toBeVisible();

  await admin.getByRole('button', { name: /Backup Now/ }).click();
  await expect(admin.getByText(/Backup done:/)).toBeVisible({ timeout: 15000 });
  await expect(admin.getByText(/Last backup .* ago/)).toBeVisible();
  // History shows the manual backup row with Restore/Download actions.
  await expect(admin.getByRole('button', { name: /Restore/ }).first()).toBeVisible();
  await expect(admin.getByRole('button', { name: /Download/ }).first()).toBeVisible();

  await ctx.close();
});
