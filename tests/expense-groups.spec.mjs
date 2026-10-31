import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');

async function setup(page) {
  const state = { entries: [], writes: [] };
  await page.context().addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/transactions' && request.method() === 'GET') return route.fulfill({ json: state.entries });
    if (pathname === '/api/transactions' && request.method() === 'POST') {
      const body = request.postDataJSON();
      state.writes.push(body);
      const entry = { ...body, id: state.writes.length };
      state.entries.push(entry);
      return route.fulfill({ json: { success: true, id: entry.id } });
    }
    if (pathname === '/api/reminders') return route.fulfill({ json: [] });
    if (pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
    return route.fulfill({ status: 501, json: { error: 'Unexpected mocked request' } });
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('button', { name: 'Add entry', exact: true })).toBeVisible();
  return state;
}

test('visible expense choices save each group and retain it after reload', async ({ page }, testInfo) => {
  const state = await setup(page);
  const form = page.locator('#manual-entry-form');
  await expect(form.getByRole('group', { name: 'Entry scope' })).toBeVisible();
  await expect(form.getByRole('button', { name: 'Personal', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(form.getByRole('button', { name: 'Usual', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(form.locator('select')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('expense-choices.png'), fullPage: true });

  for (const label of ['Usual', 'Luxury', 'Charity']) {
    await form.getByRole('button', { name: label, exact: true }).click();
    await form.getByLabel('Amount in US dollars', { exact: true }).fill('12.50');
    await form.getByLabel('Description', { exact: true }).fill(`${label} purchase`);
    await page.getByRole('button', { name: 'Add entry', exact: true }).click();
    const row = page.locator('article').filter({ hasText: `${label} purchase` });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: `${label} purchase`, exact: true }).click();
    await expect(row).toContainText(`${label} · Other`);
    expect(state.writes.at(-1)).toMatchObject({ expense_group: label.toLowerCase(), scope: 'personal', type: 'expense' });
    await expect(form.getByRole('button', { name: 'Usual', exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await page.reload();
  const charity = page.locator('article').filter({ hasText: 'Charity purchase' });
  await charity.getByRole('button', { name: 'Charity purchase', exact: true }).click();
  await expect(charity).toContainText('Charity · Other');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('income hides expense groups and saves without one', async ({ page }) => {
  const state = await setup(page);
  await page.getByRole('button', { name: 'Luxury', exact: true }).click();
  await page.getByRole('button', { name: 'Income', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Expense group' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Expense', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Luxury', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Income', exact: true }).click();
  await page.getByLabel('Amount in US dollars', { exact: true }).fill('100');
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await expect(page.getByText('Entry added.', { exact: true })).toBeVisible();
  expect(state.writes[0]).toMatchObject({ type: 'income', expense_group: null });
});


test('business expenses hide groups and save without a group', async ({ page }) => {
  const state = await setup(page);
  await page.getByRole('button', { name: 'Luxury', exact: true }).click();
  await page.getByRole('button', { name: 'Business', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Expense group' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Personal', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Luxury', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Business', exact: true }).click();
  await page.getByLabel('Amount in US dollars', { exact: true }).fill('25');
  await page.getByLabel('Description', { exact: true }).fill('Office supplies');
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await expect(page.getByText('Entry added.', { exact: true })).toBeVisible();
  expect(state.writes[0]).toMatchObject({ type: 'expense', scope: 'business', expense_group: null });
  await page.reload();
  const row = page.locator('article').filter({ hasText: 'Office supplies' });
  await row.getByRole('button', { name: 'Office supplies Business', exact: true }).click();
  await expect(row).not.toContainText(/Usual|Luxury|Charity/);
});
