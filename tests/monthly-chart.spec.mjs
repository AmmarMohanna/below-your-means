import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { buildStatistics } from '../src/lib/statistics.js';

const session = createHmac('sha256', 'voice-tests-only-session-secret')
  .update('authenticated:voice-tests-only').digest('hex');
const transactions = Array.from({ length: 11 }, (_, index) => ({
  id: index + 1, date: `2026-${String(index + 1).padStart(2, '0')}-01`,
  amount: index === 9 ? 25000.75 : index === 10 ? 3750.33 : (index + 1) * 100,
  type: 'expense', scope: 'personal', expense_group: 'usual', notes: `Purchase ${index + 1}`,
}));

test('phone chart opens at the current month and shows amounts while scrolling without changing analysis', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.context().addCookies([{ name: 'bym_session', value: session, url: 'http://127.0.0.1:4308', httpOnly: true }]);
  const requests = [];
  await page.route('**/api/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/analytics') {
      requests.push(url.search);
      return route.fulfill({ json: buildStatistics({
        transactions, today: '2026-11-15', month: url.searchParams.get('month') || undefined,
        scope: url.searchParams.get('scope') || 'all', expenseGroup: url.searchParams.get('expense_group') || 'all',
      }) });
    }
    return route.fulfill({ json: { authenticated: true } });
  });
  await page.goto('/analytics');
  const chart = page.getByRole('region', { name: 'Monthly expenses', exact: true });
  const current = chart.locator('[data-month="2026-11"]');
  const inView = (item) => item.evaluate((node) => {
    const container = node.closest('[role="region"]');
    const bounds = container.getBoundingClientRect();
    const itemBounds = node.getBoundingClientRect();
    return itemBounds.left >= bounds.left && itemBounds.right <= bounds.right;
  });
  await expect(current).toHaveAttribute('aria-current', 'date');
  await expect.poll(() => inView(current)).toBe(true);
  await expect.poll(() => chart.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  await expect(current).toContainText('$3,750.33');
  const october = chart.locator('[data-month="2026-10"]');
  await expect(october).toContainText('$25,000.75');
  expect(await inView(october)).toBe(true);
  expect(await chart.locator('button > span:first-child').evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await chart.screenshot({ path: testInfo.outputPath('current-month-phone.png') });

  const count = requests.length;
  await chart.evaluate((node) => { node.scrollLeft = 0; });
  const january = chart.locator('[data-month="2026-01"]');
  await expect.poll(() => inView(january)).toBe(true);
  await expect(january).toContainText('$100');
  await expect(page.getByLabel('Month', { exact: true })).toHaveValue('2026-11');
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  expect(requests.length).toBe(count);
  await chart.screenshot({ path: testInfo.outputPath('earlier-months-phone.png') });

  await january.click();
  await expect(page.getByLabel('Month', { exact: true })).toHaveValue('2026-01');
  await expect(january).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => inView(january)).toBe(true);
  await page.reload();
  await expect(page.getByLabel('Month', { exact: true })).toHaveValue('2026-11');
  await expect.poll(() => inView(current)).toBe(true);
  await page.getByRole('button', { name: 'Personal', exact: true }).click();
  await expect.poll(() => inView(current)).toBe(true);
  await page.getByRole('button', { name: 'Hide amounts', exact: true }).click();
  await expect(current).toContainText('••••');
  await expect(october).not.toHaveAttribute('title', /25,000/);
  await expect(october).not.toHaveAccessibleName(/25,000/);
  await expect(chart).not.toContainText(/3,750|25,000/);
  await page.getByRole('button', { name: 'Show amounts', exact: true }).click();
  await expect.poll(() => inView(current)).toBe(true);
});
