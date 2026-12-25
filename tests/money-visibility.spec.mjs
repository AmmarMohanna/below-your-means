import { mockFeed } from './mock-feed.mjs';
import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Beirut' }).format(new Date());
const month = today.slice(0, 7);
const hidden = '••••';

async function setup(context) {
  const writes = [];
  await context.addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  await context.route('**/api/**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') writes.push(path);
    const responses = {
      '/api/auth/check': { authenticated: true },
      '/api/push/config': { enabled: false },
      '/api/reminders': [],
      '/api/transactions': [{ id: 1, date: today, amount: 432.1, type: 'expense', category: 'Other', notes: 'Test purchase', scope: 'personal' }],
      '/api/accounts': {
        currentMoney: [{ id: 1, location: 'Test bank', amount: 1234.56, notes: '' }],
        expectedMoney: [{ id: 2, source: 'Test income', amount: 2345.67, planned_save_amount: 345.67, expected_date: today, notes: '' }],
        payables: [{ id: 3, source: 'Test bill', amount: 456.78, pay_date: today, notes: '' }],
        recurring: [{ id: 4, target: 'Test subscription', amount: 56.78, type: 'Personal', last_paid_date: today }],
      },
      '/api/metals': {
        holdings: { gold_24k_grams: 12.34, gold_21k_grams: 23.45, silver_kg: 3.45 },
        prices: { gold_24k_per_gram: 85, gold_21k_per_gram: 74.4, silver_per_kg: 950, source: 'manual' },
        values: { gold_24k: 1048.9, gold_21k: 1744.68, silver: 3277.5, total: 6071.08 },
        longTermSavings: {
          aub_pension_amount: 8765.43,
          cash_savings_amount: 987.65,
          cash_savings_locations: [{ location: 'Home', amount: 123.45 }, { location: 'Office', amount: 864.2 }],
        },
      },
      '/api/savings-plan': { items: [{ id: 5, source: 'Test savings', amount: 345.67, expected_amount: 2345.67, planned_date: today }], summary: { planned: 345.67, item_count: 1 } },
      '/api/analytics': {
        asOf: today, month, year: Number(today.slice(0, 4)), availableMonths: [month],
        period: { start: `${month}-01`, end: today, isPartial: true }, total: 432.1,
        comparison: { month: '2025-01', start: '2025-01-01', end: '2025-01-30', percent: 37.2, difference: 100 },
        savings: { expected: 7404.4, current: 7058.73, additions: 345.67 },
        monthly: [{ month, total: 432.1, isPartial: true }],
        largest: [{ id: 1, label: 'Test purchase', date: today, amount: 432.1, scope: 'personal' }],
      },
    };
    return Object.hasOwn(responses, path) && request.method() === 'GET'
      ? route.fulfill({ json: path === '/api/transactions' ? mockFeed(request, responses[path]) : responses[path] })
      : route.fulfill({ status: 501, json: { error: 'Unexpected request' } });
  });
  return writes;
}

const toggle = (page, name) => page.getByRole('button', { name, exact: true });
const nav = (page, name) => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name, exact: true });

async function expectMasked(page) {
  await expect(toggle(page, 'Show amounts')).toHaveAttribute('aria-pressed', 'true');
  // Check text and accessibility attributes, including collapsed content and tooltips.
  const content = await page.locator('.appChrome').evaluate((root) => [
    root.textContent,
    ...[...root.querySelectorAll('[title], [aria-label], input')].map((node) => [
      node.getAttribute('title'), node.getAttribute('aria-label'), node.value,
      node.getAttribute('value'), node.getAttribute('max'),
    ].join(' ')),
  ].join(' '));
  expect(content).not.toMatch(/(?:1,?234\.56|2,?345\.67|432\.10?|456\.78|56\.78|345\.67|8,?765\.43|987\.65|123\.45|864\.20?|12\.34|23\.45|3\.45|37\.2)/);
  expect(content).toContain(hidden);
}

test('the eye button hides amounts across pages and reloads, then restores them', async ({ page, context }, testInfo) => {
  const writes = await setup(context);
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/dashboard');
  await expect(page.getByText('−$432.10', { exact: true })).toBeVisible();
  await page.getByLabel('Amount in US dollars').fill('78.91');
  await toggle(page, 'Hide amounts').click();
  await expectMasked(page);
  await page.getByRole('button', { name: 'Edit Test purchase' }).click();
  await expectMasked(page);
  await expect(page.getByRole('dialog').getByLabel('Amount in US dollars')).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByLabel('Amount in US dollars')).toHaveValue('78.91');
  await expect(page.getByLabel('Amount in US dollars')).toBeEditable();
  await page.getByLabel('Amount in US dollars').fill('98.76');
  await expect(page.getByLabel('Amount in US dollars')).toHaveValue('98.76');
  await expect(page.getByRole('button', { name: 'Add entry' })).toBeEnabled();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expectMasked(page);
  await nav(page, 'Money').click();
  await expect(page.getByRole('button', { name: 'Current', exact: true })).toBeVisible();
  await expectMasked(page);
  await nav(page, 'Dashboard').click();
  await expect(page.getByText('Test purchase', { exact: true })).toBeVisible();
  await expectMasked(page);
  const bar = page.getByRole('button', { name: /recorded outflow\. Select month/ });
  await expect(bar).toHaveAttribute('title', new RegExp(hidden));
  await expect(bar).toHaveAccessibleName(new RegExp(hidden));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('hidden-amounts-mobile.png'), fullPage: true });
  await page.reload();
  await expect(page.getByText('Test purchase', { exact: true })).toBeVisible();
  await expectMasked(page);
  await toggle(page, 'Show amounts').click();
  await expect(page.getByText('$432.10', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('$100.00 more', { exact: false })).toBeVisible();
  await page.reload();
  await expect(toggle(page, 'Hide amounts')).toHaveAttribute('aria-pressed', 'false');
  expect(writes).toEqual([]);
});

test('all Money areas and edit fields keep financial amounts hidden', async ({ page, context }) => {
  const writes = await setup(context);
  await page.goto('/accounts');
  await expect(toggle(page, 'Hide amounts')).toBeEnabled();
  await toggle(page, 'Hide amounts').click();
  for (const area of ['Current', 'Expected', 'Payables', 'Savings']) {
    await page.getByRole('button', { name: area, exact: true }).click();
    await expect(page.getByRole('heading', { name: area, exact: true })).toBeVisible();
    await expectMasked(page);
    if (area === 'Current') {
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await expect(page.getByPlaceholder(hidden, { exact: true })).toHaveValue(hidden);
      await toggle(page, 'Show amounts').click();
      await expect(page.getByPlaceholder('Amount', { exact: true })).toHaveValue('1234.56');
      await toggle(page, 'Hide amounts').click();
      await expectMasked(page);
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    }
    if (area === 'Savings') {
      await page.getByRole('button', { name: /^Current cash savings/ }).click();
      await expect(page.getByText('Home', { exact: true })).toBeVisible();
      await expectMasked(page);
      await page.getByRole('button', { name: 'Edit cash savings', exact: true }).click();
      await page.getByRole('button', { name: 'Edit pension', exact: true }).click();
      await page.getByRole('button', { name: 'Edit holdings', exact: true }).click();
      await page.getByRole('button', { name: 'Manual prices', exact: true }).click();
      await expectMasked(page);
      await expect(page.getByLabel('AUB Pension balance')).toHaveValue(hidden);
      for (const amount of await page.getByLabel('Amount (USD)', { exact: true }).all()) {
        await expect(amount).toHaveValue(hidden);
        await expect(amount).toBeDisabled();
      }
    }
    await page.getByRole('button', { name: '← Money overview', exact: true }).click();
  }
  expect(writes).toEqual([]);
});

test('a preference change updates other open tabs', async ({ page, context }) => {
  await setup(context);
  await page.goto('/dashboard');
  await expect(toggle(page, 'Hide amounts')).toBeEnabled();
  const other = await context.newPage();
  await other.goto('/accounts');
  await expect(toggle(other, 'Hide amounts')).toBeEnabled();
  await toggle(page, 'Hide amounts').click();
  await expectMasked(other);
  await toggle(other, 'Show amounts').click();
  await expect(toggle(page, 'Hide amounts')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText('−$432.10', { exact: true })).toBeVisible();
});

test('the toggle still works when browser storage is blocked', async ({ page, context }) => {
  await setup(context);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage blocked'); } });
  });
  await page.goto('/dashboard');
  await expectMasked(page);
  await toggle(page, 'Show amounts').click();
  await expect(page.getByText('−$432.10', { exact: true })).toBeVisible();
  await toggle(page, 'Hide amounts').click();
  await expectMasked(page);
});
