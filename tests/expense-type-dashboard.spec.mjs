import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { buildStatistics } from '../src/lib/statistics.js';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');
const transactions = [
  { id: 1, date: '2026-09-01', amount: 25.5, notes: 'Groceries' },
  { id: 2, date: '2026-09-02', amount: 12, notes: 'Food donation', expense_group: 'charity' },
  { id: 3, date: '2026-09-03', amount: 250, notes: 'Weekend hotel', expense_group: 'luxury' },
  { id: 4, date: '2026-09-04', amount: 400, notes: 'Office equipment', scope: 'business' },
  { id: 5, date: '2026-08-01', amount: 24, notes: 'Earlier donation', expense_group: 'charity' },
].map((row) => ({ type: 'expense', scope: 'personal', ...row }));

test('review types across totals, trends, purchases, months, and scopes', async ({ page }, testInfo) => {
  await page.context().addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/analytics') return route.fulfill({ json: buildStatistics({
      transactions, today: '2026-09-05', month: url.searchParams.get('month') || undefined,
      scope: url.searchParams.get('scope') || 'all', expenseGroup: url.searchParams.get('expense_group') || 'all',
    }) });
    if (url.pathname === '/api/auth/check') return route.fulfill({ json: { authenticated: true } });
    return route.fulfill({ json: {} });
  });
  await page.goto('/analytics');
  const types = page.getByRole('group', { name: 'Review expenses by type' });
  const outflow = page.getByRole('region', { name: /Recorded outflow/ });
  await expect(outflow).toContainText('$687.50');
  await expect(types).toHaveCount(0);
  await expect(page.getByRole('listitem').filter({ hasText: 'Weekend hotel' })).toContainText('Luxury');
  await expect(page.getByRole('listitem').filter({ hasText: 'Office equipment' })).not.toContainText(/Usual|Luxury|Charity/);
  await page.getByRole('button', { name: 'Personal', exact: true }).click();
  await expect(outflow).toContainText('$287.50');
  await expect(types.getByRole('button', { name: /Usual/ })).toContainText('$25.50');
  await expect(types.getByRole('button', { name: /Charity/ })).toContainText('$12.00');
  await expect(types.getByRole('button', { name: /Luxury/ })).toContainText('$250.00');

  await types.getByRole('button', { name: /Charity/ }).click();
  await expect(types.getByRole('button', { name: /Charity/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(outflow).toContainText('$12.00');
  await expect(outflow).toContainText('$12.00 less');
  await expect(outflow).not.toContainText('%');
  await expect(page.getByRole('region', { name: 'Charity expenses', exact: true })).toContainText('Food donation');
  await expect(page.getByText('Office equipment')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Aug 2026: $24.00 recorded outflow. Select month.' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Expense scope', exact: true }).getByRole('button', { name: 'Personal', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('charity-dashboard.png'), fullPage: true });

  await page.getByRole('button', { name: 'Hide amounts', exact: true }).click();
  await expect(types).not.toContainText(/\$12|\$250|\$25/);
  await expect(types.getByRole('button', { name: /Charity/ })).toContainText('••••');
  await expect(page.getByRole('region', { name: 'Charity expenses', exact: true })).toContainText('••••');
  await page.getByRole('button', { name: 'Show amounts', exact: true }).click();

  await page.getByLabel('Month', { exact: true }).selectOption('2026-08');
  await expect(outflow).toContainText('$24.00');
  await expect(page.getByRole('region', { name: 'Charity expenses', exact: true })).toContainText('Earlier donation');
  await types.getByRole('button', { name: /Luxury/ }).click();
  await expect(page.getByText('No luxury expenses this month.')).toBeVisible();
  await page.getByLabel('Month', { exact: true }).selectOption('2026-09');
  await expect(outflow).toContainText('$250.00');
  await page.getByRole('button', { name: 'All types', exact: true }).click();
  await expect(outflow).toContainText('$287.50');
  await expect(page.getByRole('heading', { name: 'Expenses of $200 or more' })).toBeVisible();
  await types.getByRole('button', { name: /Usual/ }).click();
  await expect(page.getByRole('region', { name: 'Usual expenses', exact: true })).toContainText('Groceries');
  await page.getByRole('button', { name: 'Business', exact: true }).click();
  await expect(outflow).toContainText('$400.00');
  await expect(types).toHaveCount(0);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(outflow).toContainText('$687.50');
  await expect(types).toHaveCount(0);
  await page.getByRole('button', { name: 'Personal', exact: true }).click();
  await expect(types).toBeVisible();
  await expect(page.getByRole('button', { name: 'All types', exact: true })).toHaveAttribute('aria-pressed', 'true');
});
