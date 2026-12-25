import { mockFeed } from './mock-feed.mjs';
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
    if (pathname === '/api/transactions' && request.method() === 'GET') return route.fulfill({ json: mockFeed(request, state.entries) });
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
    await expect(row.getByText(label, { exact: true })).toBeVisible();
    await row.getByRole('button', { name: `${label} purchase ${label}`, exact: true }).click();
    await expect(row).toContainText(`${label} · Other`);
    expect(state.writes.at(-1)).toMatchObject({ expense_group: label.toLowerCase(), scope: 'personal', type: 'expense' });
    await expect(form.getByRole('button', { name: 'Usual', exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await page.reload();
  const charity = page.locator('article').filter({ hasText: 'Charity purchase' });
  await expect(charity.getByText('Charity', { exact: true })).toBeVisible();
  await charity.getByRole('button', { name: 'Charity purchase Charity', exact: true }).click();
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

test('manual entry saves its exact values and refreshes the list', async ({ page }) => {
  const state = await setup(page);
  const selectedDate = await page.getByLabel('Selected date', { exact: true }).inputValue();
  await expect(page.getByRole('button', { name: 'Record an entry' })).toHaveCount(0);
  await page.getByLabel('Amount in US dollars', { exact: true }).fill('300.50');
  await page.getByLabel('Description', { exact: true }).fill('manual consulting income');
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Manual consulting income');
  await page.getByRole('button', { name: 'Income', exact: true }).click();
  await page.getByRole('button', { name: 'Business', exact: true }).click();
  await page.getByRole('button', { name: 'Add entry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Manual consulting income Business', exact: true })).toBeVisible();
  await expect(page.getByLabel('Daily totals')).toContainText('Received $300.50');
  await expect(page.getByLabel('Amount in US dollars', { exact: true })).toHaveValue('');
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]).toMatchObject({ amount: 300.5, notes: 'Manual consulting income', type: 'income', scope: 'business', category: 'Income', date: selectedDate });
});

test('Today links accounts and snoozes without suggestion requests or extra feed reads', async ({ page }, testInfo) => {
  const state = await setup(page);
  const dueAt = new Date(Date.now() - 60000).toISOString();
  const reminders = [{ id: 1, title: 'Water', is_active: 1, next_due_at: dueAt },
    { id: 2, title: 'Walk', is_active: 1, next_due_at: dueAt }];
  let reads = 0;
  let reminderAction;
  await page.route('**/api/reminders', route => {
    if (route.request().method() === 'PUT') {
      reminderAction = route.request().postDataJSON();
      reminders.splice(reminders.findIndex(row => row.id === reminderAction.id), 1);
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: reminders });
  });
  await page.route('**/api/transactions?*', route => {
    reads++;
    expect(new URL(route.request().url()).searchParams.get('view')).toBe('day');
    return route.fulfill({ json: mockFeed(route.request(), state.entries, [{ id: 7, location: 'Wallet' }]) });
  });
  const lookups = [];
  page.on('request', request => {
    if (request.url().includes('/transactions/suggestions')) lookups.push(request.url());
  });
  await page.reload();
  await expect(page.getByText('Water')).toBeVisible();
  await page.getByLabel('Amount in US dollars').fill('6');
  await page.getByLabel('Description', { exact: true }).fill('co');
  await page.getByRole('button', { name: 'Luxury', exact: true }).click();
  await page.getByLabel('Description', { exact: true }).fill('coffee');
  await expect(page.getByLabel('Amount in US dollars')).toHaveValue('6');
  await expect(page.getByRole('button', { name: 'Luxury', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Monthly totals' })).not.toContainText('%');
  const picker = page.getByRole('radiogroup', { name: 'Pay from' });
  await picker.getByRole('radio', { name: 'Wallet' }).check();
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByText('Entry added.')).toBeVisible();
  expect(state.writes[0]).toMatchObject({ account_id: 7, amount: 6, notes: 'Coffee', expense_group: 'luxury' });
  await expect(picker.getByRole('radio', { name: /None/ })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath('today.png'), fullPage: true });
  const previous = reads;
  await page.getByRole('button', { name: 'Snooze 15 min' }).first().click();
  await expect(page.getByText('Water')).toHaveCount(0);
  expect(reminderAction).toMatchObject({ action: 'snooze', dueAt, minutes: 15 });
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('Walk')).toHaveCount(0);
  expect(reminderAction.action).toBe('done');
  expect(reads).toBe(previous);
  await page.getByLabel('Description', { exact: true }).fill('co');
  await page.waitForTimeout(400);
  expect(lookups).toEqual([]);
  await expect(page.getByRole('group', { name: 'Previous purchases' })).toHaveCount(0);
  await expect(page.getByLabel('Amount in US dollars')).toHaveValue('');
});

test('Day and History edit one entry without overwriting a new draft', async ({ page }, testInfo) => {
  const state = await setup(page);
  const accounts = [{ id: 2, location: 'Wallet' }, { id: 3, location: 'Bank' }];
  const day = await page.getByLabel('Selected date', { exact: true }).inputValue();
  state.entries.push({ id: 8, date: day, type: 'expense', scope: 'personal', amount: 4.75,
    notes: 'Coffee', account_id: 2, expense_group: 'luxury', category: 'Other' });
  await page.route('**/api/transactions?*', route => route.fulfill({ json: mockFeed(route.request(), state.entries, accounts) }));
  await page.route('**/api/transactions/8', route => {
    const request = route.request();
    expect(request.method()).toBe('PUT');
    const body = request.postDataJSON();
    state.writes.push(body);
    state.entries[0] = { ...body, id: 8 };
    return route.fulfill({ json: { success: true, id: 8 } });
  });
  await page.reload();
  const form = page.locator('#manual-entry-form');
  await form.getByLabel('Description').fill('Unfinished');
  await form.getByLabel('Amount in US dollars').fill('7');
  const edit = page.getByRole('button', { name: 'Edit Coffee' });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: 'Edit entry' });
  await expect(dialog.getByLabel('Amount in US dollars')).toHaveValue('4.75');
  await expect(dialog.getByLabel('Date', { exact: true })).toHaveValue(day);
  await expect(dialog.getByRole('radio', { name: 'Wallet' })).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Luxury' })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByLabel('Description').fill('Cancel this');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes).toHaveLength(0);
  await edit.click();
  await expect(dialog.getByLabel('Description')).toHaveValue('Coffee');
  await dialog.getByLabel('Description').fill('Refund');
  await dialog.getByLabel('Amount in US dollars').fill('12.50');
  await dialog.getByRole('button', { name: 'Business' }).click();
  await dialog.getByRole('button', { name: 'Income' }).click();
  await dialog.getByRole('radio', { name: 'Bank' }).check();
  await page.screenshot({ path: testInfo.outputPath('edit-entry.png') });
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByLabel('Daily totals')).toContainText('Received $12.50');
  await expect(page.getByLabel('Monthly totals')).toContainText('$12.50');
  await expect(page.locator('article')).toHaveCount(1);
  expect(state.writes[0]).toMatchObject({ notes: 'Refund', amount: 12.5, account_id: 3, type: 'income', scope: 'business', expense_group: null });
  await expect(form.getByLabel('Description')).toHaveValue('Unfinished');
  await expect(form.getByLabel('Amount in US dollars')).toHaveValue('7');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Edit Refund' }).click();
  await dialog.getByLabel('Date', { exact: true }).fill('2025-03-10');
  await dialog.getByRole('radio', { name: /None/ }).check();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByLabel('Entries for 2025-03-10')).toContainText('Refund');
  expect(state.writes).toHaveLength(2);
  expect(state.writes[1].account_id).toBeUndefined();
  await page.getByRole('button', { name: 'Day', exact: true }).click();
  await expect(page.getByText('No entries for this day.')).toBeVisible();
  await expect(form.getByLabel('Description')).toHaveValue('Unfinished');
});

test('Current accounts scroll in one row and keep the selection across History', async ({ page }) => {
  const state = await setup(page);
  const accounts = [{ id: 8, location: 'Cash' }, { id: 9, location: 'Card' },
    { id: 10, location: 'My business account with a long name' }];
  await page.route('**/api/transactions?*', route => route.fulfill({ json: mockFeed(route.request(), state.entries, accounts) }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.reload();
  await page.getByLabel('Amount in US dollars').fill('64.20');
  await page.getByRole('button', { name: 'Income', exact: true }).click();
  const picker = page.getByRole('radiogroup', { name: 'Deposit into' });
  const radios = picker.getByRole('radio');
  await expect(radios).toHaveCount(accounts.length + 1);
  await expect(picker.getByRole('button')).toHaveCount(0);
  expect(await radios.evaluateAll(items => items.map(item => item.value))).toEqual(['', '8', '9', '10']);
  expect(await radios.evaluateAll(items => new Set(items.map(item => item.getBoundingClientRect().top)).size)).toBe(1);
  const none = picker.getByRole('radio', { name: /None/ });
  await none.focus();
  await page.keyboard.press('ArrowRight');
  await expect(picker.getByRole('radio', { name: 'Cash' })).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(picker.getByRole('radio', { name: 'Card' })).toBeChecked();
  const bank = picker.getByRole('radio', { name: accounts[2].location });
  await page.keyboard.press('ArrowRight');
  await expect(none).not.toBeInViewport();
  await expect(bank).toBeInViewport();
  await expect(bank).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add entry' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Day', exact: true }).click();
  await expect(bank).toBeChecked();
  await expect(bank).toBeInViewport();
  await expect(page.getByLabel('Amount in US dollars')).toHaveValue('64.20');
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByText('Entry added.')).toBeVisible();
  const reset = page.getByRole('radiogroup', { name: 'Pay from' }).getByRole('radio', { name: /None/ });
  await expect(reset).toBeChecked();
  await expect(reset).toBeInViewport();
  expect(state.writes[0]).toMatchObject({ account_id: 10, type: 'income', amount: 64.2 });
});

test('a failed entry load does not show false totals or allow a payment with missing accounts', async ({ page }) => {
  const state = await setup(page);
  await page.route('**/api/transactions?*', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await page.reload();
  await expect(page.getByText(/Could not load your entries/)).toBeVisible();
  await expect(page.getByRole('group', { name: 'Monthly totals' })).toHaveCount(0);
  await page.getByLabel('Amount in US dollars').fill('7');
  await expect(page.getByRole('button', { name: 'Add entry' })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: 'Add entry' })).toBeEnabled();
  expect(state.writes).toHaveLength(0);
});
