import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');

async function setup(page, { failAccounts = false, failMetals = false, saveHandler } = {}) {
  const state = { reads: 0, writes: [] };
  await page.context().addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/accounts' && request.method() === 'GET') {
      state.reads += 1;
      if (failAccounts && state.reads === 1) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      return route.fulfill({ json: { currentMoney: [{ id: 1, location: 'Bank', amount: 50 }], expectedMoney: [], payables: [], recurring: [] } });
    }
    if (path === '/api/savings-plan' && request.method() === 'POST') {
      state.writes.push(request.postDataJSON());
      return saveHandler(route);
    }
    if (path === '/api/metals' && failMetals) return route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    const data = {
      '/api/metals': { holdings: {}, prices: { source: 'manual' }, values: { total: 0 }, longTermSavings: {} },
      '/api/savings-plan': { items: [], summary: { planned: 0, item_count: 0 } },
      '/api/auth/check': { authenticated: true },
      '/api/push/config': { enabled: false },
    };
    if (request.method() === 'GET' && Object.hasOwn(data, path)) return route.fulfill({ json: data[path] });
    return route.fulfill({ status: 501, json: { error: 'Unexpected request' } });
  });
  await page.goto('/accounts');
  await expect(page.getByRole('heading', { name: 'Money', exact: true })).toBeVisible();
  return state;
}

async function openSavingsForm(page) {
  await page.getByRole('button', { name: 'Savings', exact: true }).click();
  await page.getByRole('button', { name: /^Savings plan/ }).click();
  await page.getByRole('button', { name: 'Add amount', exact: true }).click();
  await page.getByRole('textbox', { name: 'Source or purpose', exact: true }).fill('Travel fund');
  await page.getByRole('spinbutton', { name: 'Amount', exact: true }).fill('25');
}

test('account loading failures show unavailable balances and can be retried', async ({ page }) => {
  const state = await setup(page, { failAccounts: true });
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Could not load your accounts.');
  await expect(page.getByRole('button', { name: 'Current', exact: true })).toContainText('Unavailable');
  await page.getByRole('button', { name: 'Current', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('This area is unavailable.');
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('main').getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeVisible();
  await expect(page.getByText('Bank', { exact: true })).toBeVisible();
  expect(state.reads).toBe(2);
});

test('failed savings balances do not expose default zero balances or edit controls', async ({ page }) => {
  await setup(page, { failMetals: true });
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Could not load savings balances or metal prices.');
  await page.getByRole('button', { name: 'Savings', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('This area is unavailable.');
  await expect(page.getByRole('heading', { name: 'Current savings', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit cash savings', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit holdings', exact: true })).toHaveCount(0);
});

test('savings saves block repeated clicks and preserve fields after a rejected request', async ({ page }) => {
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const state = await setup(page, { saveHandler: async (route) => {
    await ready;
    return route.fulfill({ status: 400, json: { error: 'Invalid value' } });
  } });
  await openSavingsForm(page);
  await page.getByRole('button', { name: 'Add amount', exact: true }).evaluate((button) => { button.click(); button.click(); });
  await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Source or purpose', exact: true })).toBeDisabled();
  await expect.poll(() => state.writes.length).toBe(1);
  release();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('Could not save this amount.');
  await expect(page.getByRole('textbox', { name: 'Source or purpose', exact: true })).toHaveValue('Travel fund');
  await expect(page.getByRole('spinbutton', { name: 'Amount', exact: true })).toHaveValue('25');
  await expect(page.getByRole('button', { name: 'Add amount', exact: true })).toBeEnabled();
  expect(state.writes).toHaveLength(1);
});

test('an uncertain savings save requires checking the list before another add', async ({ page }) => {
  const state = await setup(page, { saveHandler: (route) => route.fulfill({ status: 500, json: { error: 'Unavailable' } }) });
  await openSavingsForm(page);
  await page.getByRole('button', { name: 'Add amount', exact: true }).click();
  await expect(page.getByRole('main').getByRole('alert')).toContainText('The save could not be confirmed.');
  await expect(page.getByRole('button', { name: 'Add amount', exact: true })).toBeDisabled();
  await expect(page.getByRole('textbox', { name: 'Source or purpose', exact: true })).toHaveValue('Travel fund');
  await page.getByRole('button', { name: 'Close form', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Source or purpose', exact: true })).toHaveCount(0);
  expect(state.writes).toHaveLength(1);
});
