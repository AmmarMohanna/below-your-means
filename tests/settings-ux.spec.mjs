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

test('history shows series counts, keeps undo available after a conflict, and marks a reverted series', async ({ page }) => {
  const createdAt = '2026-01-01T12:00:00Z';
  const changedSeries = { id: 3, table_name: 'payables', action: 'create', created_at: createdAt, series_count: 3, after: { source: 'Rent' } };
  const intactSeries = { id: 2, table_name: 'expected_money', action: 'create', created_at: createdAt, series_count: 6, after: { source: 'Salary' } };
  const conflictMessage = 'Could not undo this series because an item changed.';
  const writes = [];
  let undone = false;

  await setup(page, (route, path) => {
    if (path !== '/api/history') return route.fulfill({ status: 501, json: {} });
    if (route.request().method() === 'POST') {
      const { auditId } = route.request().postDataJSON();
      writes.push(auditId);
      if (auditId === changedSeries.id) return route.fulfill({ status: 409, json: { error: conflictMessage } });
      undone = true;
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: [changedSeries, { ...intactSeries, undone }] });
  });

  await page.locator('summary').filter({ hasText: 'Recent changes' }).click();
  const rent = page.getByRole('button', { name: /^Rent Added • Payable series \(3 items\)/ }).locator('..');
  const salary = page.getByRole('button', { name: /^Salary Added • Expected income series \(6 items\)/ }).locator('..');
  await rent.getByRole('button', { name: 'Undo series', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: conflictMessage })).toBeVisible();
  const undoSalary = salary.getByRole('button', { name: 'Undo series', exact: true });
  await expect(undoSalary).toBeEnabled();
  await undoSalary.click();
  await expect(salary.getByText('Undone', { exact: true })).toBeVisible();
  await expect(undoSalary).toHaveCount(0);
  expect(writes).toEqual([changedSeries.id, intactSeries.id]);
  await page.reload();
  await page.locator('summary').filter({ hasText: 'Recent changes' }).click();
  await expect(salary.getByText('Undone', { exact: true })).toBeVisible();
});

test('history shows recorded changes and masks amounts in expanded details', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bym-hide-amounts', 'true'));
  const created_at = '2026-01-01T12:00:00Z';
  const payable = { id: 7, source: 'Internet', amount: 432.19, pay_date: '2026-01-01' };
  await setup(page, (route, path) => route.fulfill({ json: path === '/api/history' ? [
    { id: 3, table_name: 'payables', action: 'delete', operation: 'completion', item_count: 2, created_at, before: payable, changes: [
      { table_name: 'payables', before: payable, after: null },
      { table_name: 'transactions', before: null, after: { notes: 'Internet expense', type: 'expense', amount: 432.19, date: '2026-01-01' } },
    ] },
    { id: 2, table_name: 'current_money', action: 'update', created_at, before: { location: 'Wallet', amount: 123.47 }, after: { location: 'Wallet', amount: 234.58 } },
    { id: 1, table_name: 'transactions', action: 'delete', created_at, before: { notes: 'Earlier undo' }, undoable: false },
  ] : {} }));

  await page.locator('summary').filter({ hasText: 'Recent changes' }).click();
  await page.getByRole('button', { name: /^Internet Completed/ }).click();
  await expect(page.getByText('Undo restores the scheduled item and removes the recorded entry.')).toBeVisible();
  await expect(page.getByText('Added • Entry • Internet expense')).toBeVisible();
  await page.getByRole('button', { name: /^Wallet Updated/ }).click();
  const wallet = page.getByRole('button', { name: /^Wallet Updated/ }).locator('..');
  await expect(wallet.getByRole('columnheader', { name: 'Before' })).toBeVisible();
  await expect(wallet.getByRole('columnheader', { name: 'After' })).toBeVisible();
  await expect(wallet.getByText('••••', { exact: true })).toHaveCount(2);
  await expect(page.locator('main')).not.toContainText(/432\.19|123\.47|234\.58/);
  await expect(page.getByText('Undo unavailable', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show amounts', exact: true }).click();
  await expect(wallet.getByText('$123.47', { exact: true })).toBeVisible();
  await expect(wallet.getByText('$234.58', { exact: true })).toBeVisible();
});

test('history loads older pages by cursor and keeps them visible after undo', async ({ page }) => {
  const entry = (id) => ({ id, table_name: 'transactions', action: 'create', created_at: '2026-01-01T12:00:00Z', after: { notes: `Entry ${id}` } });
  const reads = [];
  const writes = [];
  let failedOlderRead = false;
  await setup(page, (route, path) => {
    if (path !== '/api/history') return route.fulfill({ status: 501, json: {} });
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON().auditId);
      return route.fulfill({ json: { success: true } });
    }
    const { searchParams } = new URL(route.request().url());
    const before = searchParams.get('before');
    reads.push([searchParams.get('limit'), before]);
    if (!before) return route.fulfill({ json: [10, 9, 8, 7, 6, 5, 4, 3].map(entry) });
    if (!failedOlderRead) {
      failedOlderRead = true;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.fulfill({ json: [2, 1].map(entry) });
  });

  await page.locator('summary').filter({ hasText: 'Recent changes' }).click();
  const loadOlder = page.getByRole('button', { name: 'Show older changes', exact: true });
  await loadOlder.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not load older changes.' })).toBeVisible();
  const newest = page.getByRole('button', { name: /^Entry 10 Added/ });
  await expect(newest).toBeVisible();
  await page.getByRole('button', { name: 'Retry older changes', exact: true }).click();
  const oldest = page.getByRole('button', { name: /^Entry 1 Added/ }).locator('..');
  await oldest.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(oldest.getByText('Undone', { exact: true })).toBeVisible();
  await expect(newest).toBeVisible();
  await expect(loadOlder).toHaveCount(0);
  expect(reads).toEqual([['8', null], ['8', '3'], ['8', '3']]);
  expect(writes).toEqual([1]);
});

test('history shows both items in a reorder when one keeps its timestamp', async ({ page }) => {
  const created_at = '2026-01-01 12:00:00';
  const moved = { id: 1, location: 'Wallet', created_at };
  const neighbor = { id: 2, location: 'Account', created_at };
  const updatedNeighbor = { ...neighbor, created_at: '2026-01-01 11:59:59' };
  const reorder = {
    id: 1, table_name: 'current_money', action: 'update', operation: 'reorder', created_at,
    before: moved, after: moved, order_before: [moved, neighbor], order_after: [moved, updatedNeighbor],
    changes: [{ table_name: 'current_money', before: neighbor, after: updatedNeighbor }],
  };
  await setup(page, (route, path) => route.fulfill({ json: path === '/api/history' ? [reorder] : {} }));

  await page.locator('summary').filter({ hasText: 'Recent changes' }).click();
  const toggle = page.getByRole('button', { name: /^Wallet Reordered/ });
  await toggle.click();
  const order = toggle.locator('..').getByRole('list');
  await expect(order.nth(0).getByRole('listitem')).toHaveText(['Account', 'Wallet']);
  await expect(order.nth(1).getByRole('listitem')).toHaveText(['Wallet', 'Account']);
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
