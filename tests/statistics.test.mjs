import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSavingsProjection, buildStatistics, isValidDate } from '../src/lib/statistics.js';

const expense = (id, date, amount, scope = 'personal') => ({ id, date, amount, scope, type: 'expense', notes: `Expense ${id}` });

test('expense types reconcile personal totals and filter comparisons, trends, and every purchase', () => {
  const transactions = [
    expense(1, '2026-09-01', 10.1),
    { ...expense(2, '2026-09-02', 20.2), expense_group: 'usual' },
    { ...expense(3, '2026-09-03', 5.25), expense_group: 'charity' },
    { ...expense(4, '2026-09-04', 300), expense_group: 'luxury' },
    { ...expense(5, '2026-09-04', 900, 'business'), expense_group: 'charity' },
    { ...expense(6, '2026-09-04', 800), type: 'income', expense_group: 'charity' },
    { ...expense(7, '2026-09-06', 700), expense_group: 'charity' },
    { ...expense(8, '2026-08-01', 10.5), expense_group: 'charity' },
    { ...expense(9, '2026-08-06', 100), expense_group: 'charity' },
    { ...expense(10, '2026-02-30', 100), expense_group: 'charity' },
  ];
  const input = { transactions, today: '2026-09-05' };
  const all = buildStatistics(input);
  assert.deepEqual(all.expenseGroups, [
    { group: 'usual', total: 30.3, count: 2 },
    { group: 'luxury', total: 300, count: 1 },
    { group: 'charity', total: 5.25, count: 1 },
  ]);
  assert.equal(all.total, 1235.55);
  const personal = buildStatistics({ ...input, scope: 'personal' });
  assert.equal(personal.total, 335.55);
  assert.equal(all.largest.find((row) => row.id === 4).expense_group, 'luxury');
  assert.equal(all.largest.find((row) => row.id === 5).expense_group, null);
  const charity = buildStatistics({ ...input, expenseGroup: 'charity' });
  assert.equal(charity.total, 5.25);
  assert.equal(charity.comparison.total, 10.5);
  assert.equal(charity.comparison.percent, -50);
  assert.equal(charity.monthly.find((row) => row.month === '2026-08').total, 110.5);
  assert.equal(charity.monthly.find((row) => row.month === '2026-09').total, 5.25);
  assert.deepEqual(charity.expenses.map((row) => row.id), [3]);
  assert.deepEqual(charity.expenseGroups, all.expenseGroups);
  assert.deepEqual(charity.largest, []);
  assert.deepEqual(charity.savings, all.savings);
  const usual = buildStatistics({ ...input, expenseGroup: 'usual' });
  assert.deepEqual(usual.expenses.map((row) => row.id), [2, 1]);
  assert.ok(usual.expenses.every((row) => row.expense_group === 'usual'));
  const empty = buildStatistics({ ...input, month: '2026-07', expenseGroup: 'luxury' });
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.expenses, []);
  assert.throws(() => buildStatistics({ ...input, expenseGroup: 'unknown' }), RangeError);
  assert.throws(() => buildStatistics({ ...input, scope: 'business', expenseGroup: 'charity' }), RangeError);
});

test('month and scope totals reconcile with zero-filled bars', () => {
  const transactions = [expense(1, '2026-07-01', 10.1), expense(2, '2026-08-02', 20.2), expense(3, '2026-08-03', 5.1), expense(4, '2026-08-04', 30, 'business'), expense(5, '2026-08-05', 8), expense(6, '2026-08-06', 9), expense(7, '2026-10-01', 999), expense(8, '2026-02-30', 999), { ...expense(9, '2026-08-01', 500), type: 'income' }];
  const all = buildStatistics({ transactions, month: '2026-08', today: '2026-09-05' });
  assert.equal(all.total, 72.3);
  assert.equal(all.monthly.find((item) => item.month === '2026-08').total, all.total);
  assert.equal(all.monthly.find((item) => item.month === '2026-02').total, 0);
  assert.equal(all.monthly.length, 9);
  assert.deepEqual(all.largest, []);
  const personal = buildStatistics({ transactions, month: '2026-08', scope: 'personal', today: '2026-09-05' });
  const business = buildStatistics({ transactions, month: '2026-08', scope: 'business', today: '2026-09-05' });
  assert.equal(personal.total + business.total, all.total);
  assert.deepEqual(business.largest, []);
});

test('lists every expense of $200 or more for the selected month and scope, highest first', () => {
  const transactions = [
    expense(1, '2026-08-01', 199.99), expense(2, '2026-08-02', 200),
    expense(3, '2026-08-03', 200.01), expense(4, '2026-08-04', 250, 'business'),
    expense(5, '2026-08-05', 300), expense(6, '2026-08-06', 450, 'business'),
    expense(7, '2026-08-07', 999), expense(8, '2026-07-01', 1000),
    expense(9, '2026-09-06', 9000), expense(10, '2026-08-32', 8000),
    { ...expense(11, '2026-08-07', 7777), type: 'income' }, expense(12, '2026-08-07', 450),
  ];
  const input = { transactions, today: '2026-09-05', month: '2026-08' };
  assert.deepEqual(buildStatistics(input).largest.map((row) => row.id), [7, 12, 6, 5, 4, 3, 2]);
  assert.deepEqual(buildStatistics({ ...input, scope: 'personal' }).largest.map((row) => row.id), [7, 12, 5, 3, 2]);
  assert.deepEqual(buildStatistics({ ...input, scope: 'business' }).largest.map((row) => row.id), [6, 4]);
  assert.deepEqual(buildStatistics({ ...input, month: '2026-07' }).largest.map((row) => row.id), [8]);
  assert.deepEqual(buildStatistics({ ...input, month: '2026-09' }).largest, []);
});

test('current month compares matching elapsed days and excludes future expenses', () => {
  const data = buildStatistics({ today: '2026-09-05', month: '2026-09', transactions: [expense(1, '2026-08-03', 100), expense(2, '2026-08-06', 900), expense(3, '2026-09-01', 150), expense(4, '2026-09-06', 900)] });
  assert.equal(data.total, 150);
  assert.equal(data.comparison.total, 100);
  assert.equal(data.comparison.percent, 50);
  assert.equal(data.comparison.end, '2026-08-05');
  assert.equal(data.period.end, '2026-09-05');
});

test('comparison clamps shorter prior months and crosses year boundaries', () => {
  const march = buildStatistics({ today: '2026-03-31', month: '2026-03', transactions: [expense(1, '2026-02-28', 200), expense(2, '2026-03-31', 100)] });
  assert.equal(march.comparison.end, '2026-02-28');
  assert.equal(march.comparison.percent, -50);
  const january = buildStatistics({ today: '2026-02-05', month: '2026-01', transactions: [expense(1, '2025-12-31', 40), expense(2, '2026-01-31', 20), expense(3, '2025-01-01', 999)] });
  assert.equal(january.comparison.month, '2025-12');
  assert.equal(january.comparison.total, 40);
  assert.equal(january.monthly.find((row) => row.month === '2026-01').total, 20);
});

test('default is the current month even with older records or no current entries', () => {
  const empty = buildStatistics({ today: '2026-09-05' });
  assert.equal(empty.month, '2026-09');
  assert.equal(empty.total, 0);
  assert.equal(empty.comparison.percent, null);
  assert.equal(empty.largest.length, 0);
  assert.ok(empty.monthly.every((row) => row.total === 0));
  const latest = buildStatistics({ today: '2026-09-05', transactions: [expense(1, '2026-06-01', 10), expense(2, '2026-09-01', 20)] });
  assert.equal(latest.month, '2026-09');
  assert.equal(latest.total, 20);
  assert.equal(latest.period.isPartial, true);
  assert.equal(latest.comparison.percent, null);
  const onlyOlderRecords = buildStatistics({ today: '2026-09-05', transactions: [expense(1, '2026-08-01', 10)] });
  assert.equal(onlyOlderRecords.month, '2026-09');
  assert.equal(onlyOlderRecords.total, 0);
  assert.throws(() => buildStatistics({ today: '2026-09-05', month: '2026-10' }), RangeError);
  assert.throws(() => buildStatistics({ today: '2026-09-05', scope: 'unknown' }), RangeError);
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2026-02-29'), false);
});

test('planned savings excludes pension and adds every registered plan regardless of date', () => {
  const input = { today: '2026-09-05', savings: { cash_savings_amount: 1000, aub_pension_amount: 2500 }, metals: { gold_24k_grams: 2, gold_24k_price_per_gram: 100, gold_21k_grams: 1, gold_21k_price_per_gram: 80, silver_kg: 1, silver_price_per_kg: 900 }, planItems: [{ amount: 300, planned_date: '2026-09-05', expected_money_id: 1 }, { amount: 700, planned_date: '2026-12-31', expected_money_id: null }, { amount: 900, planned_date: '2026-09-04' }, { amount: 900, planned_date: null }, { amount: 900, planned_date: '2027-01-01' }, { amount: 900, planned_date: '2026-11-31' }] };
  const projection = buildSavingsProjection(input);
  assert.equal(projection.current, 2180);
  assert.equal(projection.additions, 4600);
  assert.equal(projection.expected, 6780);
  assert.equal(projection.pension, 2500);
  assert.equal(buildSavingsProjection({ ...input, savings: { ...input.savings, aub_pension_amount: 999999 } }).expected, projection.expected);
  assert.deepEqual(buildSavingsProjection({ ...input, today: '2027-01-01' }), projection);
  const all = buildStatistics({ ...input, month: '2026-08', scope: 'all' });
  const business = buildStatistics({ ...input, month: '2026-07', scope: 'business' });
  assert.deepEqual(all.savings, business.savings);
});

test('savings reproduces zero-price fallbacks in the metals API and an empty plan', () => {
  const result = buildSavingsProjection({ today: '2026-12-31', savings: null, metals: { gold_24k_grams: 1, gold_24k_price_per_gram: 0, gold_21k_grams: 1, silver_kg: 1 } });
  assert.equal(result.metals, 1109.4);
  assert.equal(result.expected, 1109.4);
  assert.equal(result.additions, 0);
});

test('savings ignores invalid amounts while retaining valid undated registered plans', () => {
  const result = buildSavingsProjection({
    today: '2026-09-05',
    savings: { cash_savings_amount: '12.50', aub_pension_amount: 10000 },
    planItems: [{ amount: '20.25' }, { amount: 0 }, { amount: -10 }, { amount: 'invalid' }, { amount: Infinity }],
  });
  assert.equal(result.current, 12.5);
  assert.equal(result.additions, 20.25);
  assert.equal(result.expected, 32.75);
});
