import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');

async function setup(page, { failReads = false, reminders = [], saveHandler } = {}) {
  const state = { failReads, reminders, gymSessions: [], writes: [] };
  await page.context().addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (request.method() === 'GET') {
      if (pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
      if (pathname === '/api/push/config') return route.fulfill({ json: { enabled: false } });
      if (['/api/lifestyle', '/api/reminders'].includes(pathname)) {
        if (state.failReads) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        return route.fulfill({ json: pathname === '/api/reminders' ? state.reminders : { prayers: { soboh: 2, dohor: 0, aaser: 0, maghreb: 0, ishaa: 0, ayaat: 0, fasting: 0 }, gymSessions: state.gymSessions } });
      }
    }
    if (['/api/lifestyle', '/api/reminders'].includes(pathname) && request.method() !== 'GET') {
      state.writes.push({ pathname, method: request.method(), body: request.postDataJSON() });
      if (saveHandler) return saveHandler(route, state);
    }
    return route.fulfill({ status: 501, json: { error: 'Unexpected mocked request' } });
  });
  await page.goto('/lifestyle');
  return state;
}

test('Life shows a load error and Retry instead of empty data', async ({ page }) => {
  const state = await setup(page, { failReads: true });
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Could not load Life.');
  await expect(page.getByRole('button', { name: 'Prayers', exact: true })).toHaveCount(0);
  state.failReads = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Prayers', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  expect(state.writes).toHaveLength(0);
});

test('reminder forms focus fields, reject fractions, and preserve edits after a failed single save', async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const state = await setup(page, { reminders: [{ id: 1, title: 'Existing reminder', interval_hours: 24, is_active: false }], saveHandler: async (route) => {
    await gate;
    return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
  } });
  const add = page.getByRole('button', { name: '+ Add', exact: true });
  await add.click();
  const title = page.getByRole('textbox', { name: 'Reminder title', exact: true });
  const interval = page.getByRole('spinbutton', { name: 'Reminder interval', exact: true });
  await expect(title).toBeFocused();
  await title.fill('Check filter');
  await interval.fill('1.5');
  const save = page.getByRole('button', { name: 'Save reminder', exact: true });
  await save.click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Enter a whole number greater than zero.');
  await expect(interval).toBeFocused();
  expect(state.writes).toHaveLength(0);
  await interval.fill('2');
  await save.evaluate((button) => { button.click(); button.click(); });
  await expect.poll(() => state.writes.length).toBe(1);
  await expect(save).toBeDisabled();
  await expect(title).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cancel reminder', exact: true })).toBeDisabled();
  release();
  await expect(save).toBeEnabled();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Could not confirm this change.');
  await expect(title).toHaveValue('Check filter');
  await expect(interval).toHaveValue('2');
  await page.getByRole('button', { name: 'Cancel reminder', exact: true }).click();
  await expect(add).toBeFocused();
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  await edit.click();
  await title.fill('Revised reminder');
  await edit.click();
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Revised reminder');
  expect(state.writes).toHaveLength(1);
});

test('training save uses one request and returns focus after the list refreshes', async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const state = await setup(page, { saveHandler: async (route, state) => {
    await gate;
    const body = state.writes[0].body;
    state.gymSessions.push({ id: 1, date: body.date, notes: body.notes });
    return route.fulfill({ json: { success: true } });
  } });
  await page.getByRole('button', { name: 'Exercise', exact: true }).click();
  const add = page.getByRole('button', { name: '+ Add day', exact: true });
  await add.click();
  const date = page.getByLabel('Training date', { exact: true });
  await expect(date).toBeFocused();
  await date.fill('2025-09-30');
  await page.getByRole('textbox', { name: 'Notes (optional)', exact: true }).fill('Evening walk');
  const save = page.getByRole('button', { name: 'Save training day', exact: true });
  await save.evaluate((button) => { button.click(); button.click(); });
  await expect.poll(() => state.writes.length).toBe(1);
  await expect(save).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cancel training day', exact: true })).toBeDisabled();
  release();
  await expect(page.getByRole('form', { name: 'Add training day', exact: true })).toHaveCount(0);
  await expect(page.getByText('Evening walk', { exact: true })).toBeVisible();
  await expect(add).toBeFocused();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].body).toMatchObject({ type: 'gymSession', date: '2025-09-30', notes: 'Evening walk' });
});
