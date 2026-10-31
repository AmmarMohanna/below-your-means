import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');

async function setup(page, handler) {
  await page.context().addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
    if (path === '/api/push/config') return route.fulfill({ json: { enabled: false } });
    return handler(route, path);
  });
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
}

test('failed exports and backups show useful errors without a partial download', async ({ page }) => {
  const downloads = [];
  page.on('download', (download) => downloads.push(download));
  await setup(page, (route, path) => {
    if (path === '/api/reminders' || path === '/api/backup') return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    return route.fulfill({ json: ['/api/transactions', '/api/history'].includes(path) ? [] : {} });
  });
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'complete export' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Export Excel', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Download JSON', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'download the backup' })).toBeVisible();
  expect(downloads).toHaveLength(0);
});

test('history can recover from a read failure and blocks duplicate or uncertain undo requests', async ({ page }) => {
  let failRead = true;
  let writes = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await setup(page, async (route, path) => {
    if (path !== '/api/history') return route.fulfill({ status: 501, json: {} });
    if (route.request().method() === 'POST') {
      writes += 1;
      await gate;
      return route.fulfill({ status: 500, json: { error: 'Unconfirmed' } });
    }
    return failRead ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: [
      { id: 1, table_name: 'transactions', action: 'create', created_at: '2026-01-01T12:00:00Z', after: { notes: 'Example entry' } },
    ] });
  });
  await page.locator('summary').filter({ hasText: 'Recent changes' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load' })).toBeVisible();
  await expect(page.getByText('No recent changes.', { exact: true })).toHaveCount(0);
  failRead = false;
  await page.getByRole('button', { name: 'Reload recent changes', exact: true }).click();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await expect(undo).toBeEnabled();
  await undo.evaluate((button) => { button.click(); button.click(); });
  await expect(page.getByRole('button', { name: 'Undoing…', exact: true })).toBeDisabled();
  await expect.poll(() => writes).toBe(1);
  release();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not confirm the undo' })).toBeVisible();
  await expect(undo).toBeDisabled();
  await page.getByRole('button', { name: 'Reload recent changes', exact: true }).click();
  await expect(undo).toBeEnabled();
});

test('a failed restore preserves the selected file and does not promise an automatic backup', async ({ page }) => {
  await setup(page, (route, path) => route.fulfill({ status: path === '/api/import' ? 500 : 200, json: path === '/api/history' ? [] : {} }));
  await page.locator('summary').filter({ hasText: 'Restore from Excel' }).click();
  await page.getByLabel('Excel file to restore', { exact: true }).setInputFiles({ name: 'example.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('mock workbook') });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Restore workbook', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Restore could not be completed' })).toBeVisible();
  await expect(page.getByText('example.xlsx', { exact: true })).toBeVisible();
  await expect(page.getByText(/automatic backup/)).toHaveCount(0);
});

test('login labels its field and reports a rejected request without losing the password', async ({ page }) => {
  let writes = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/auth/login') return route.fulfill({ json: { authenticated: false } });
    writes += 1;
    await gate;
    return route.fulfill({ status: 401, json: { error: 'Invalid password' } });
  });
  await page.goto('/login');
  const password = page.getByLabel('Password', { exact: true });
  await expect(password).toHaveAttribute('autocomplete', 'current-password');
  await password.fill('example-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).evaluate((button) => { button.click(); button.click(); });
  await expect(page.getByRole('button', { name: 'Signing in…', exact: true })).toBeDisabled();
  await expect.poll(() => writes).toBe(1);
  release();
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('Incorrect password. Try again.');
  await expect(password).toHaveValue('example-password');
  await expect(password).toBeEnabled();
});
