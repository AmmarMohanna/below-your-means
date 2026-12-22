import { MAX_REPEAT_ENTRIES, REPEAT_FREQUENCIES } from './monthly-series.js';
import { EXPENSE_GROUPS } from './transaction-entry.js';

const repeatFrequencies = new Set(REPEAT_FREQUENCIES.map(({ id }) => id));
const seriesIdPattern = /^(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|legacy:[1-9]\d*)$/i;

function normalizeCell(value) {
  return typeof value === 'string' ? value.trim() : value ?? '';
}

function readSeries(rows, sheetName) {
  const seen = new Map();
  return rows.map((item) => {
    const seriesId = normalizeCell(item['Series ID']);
    const seriesFrequency = normalizeCell(item['Repeat Frequency']);
    if (seriesId === '' && seriesFrequency === '') return { item, seriesId: null, seriesFrequency: null };
    if (typeof seriesId !== 'string' || !seriesIdPattern.test(seriesId) || !repeatFrequencies.has(seriesFrequency)) {
      throw new Error(`${sheetName} requires a valid Series ID and Repeat Frequency together.`);
    }
    const series = seen.get(seriesId);
    if (series && series.frequency !== seriesFrequency) {
      throw new Error(`${sheetName} requires the same Repeat Frequency for every row in a series.`);
    }
    const count = (series?.count ?? 0) + 1;
    if (count > MAX_REPEAT_ENTRIES) {
      throw new Error(`${sheetName} allows at most ${MAX_REPEAT_ENTRIES} rows in a series.`);
    }
    seen.set(seriesId, { count, frequency: seriesFrequency });
    return { item, seriesId, seriesFrequency };
  });
}

function readExpectedId(value) {
  const cell = normalizeCell(value);
  if (cell === '') return null;
  const id = Number(cell);
  if (!/^[1-9]\d*$/.test(String(cell)) || !Number.isSafeInteger(id)) {
    throw new Error('Expected ID must be a positive whole number.');
  }
  return id;
}

export function readWorkbookAccountRows({ expectedRows, payableRows, savingsRows }) {
  const expectedMoney = readSeries(expectedRows, 'Expected Money');
  const expectedById = new Map();
  for (const row of expectedMoney) {
    const id = readExpectedId(row.item['Expected ID']);
    if (id === null) continue;
    if (expectedById.has(id)) throw new Error('Expected Money must use each Expected ID once.');
    expectedById.set(id, row);
  }

  const payables = readSeries(payableRows, 'Payables').map((row) => {
    const group = normalizeCell(row.item['Expense group']);
    if (group !== '' && !EXPENSE_GROUPS.includes(group)) {
      throw new Error('Payables expense group must be usual, luxury, or charity.');
    }
    const scope = String(normalizeCell(row.item.Scope)).toLowerCase() || 'personal';
    if (scope !== 'personal' && scope !== 'business') throw new Error('Payables scope must be personal or business.');
    return { ...row, scope, expenseGroup: scope === 'personal' ? group || 'usual' : 'usual' };
  });

  const independentSavings = [];
  let hasExplicitSavings = false;
  for (const item of savingsRows) {
    const expectedId = readExpectedId(item['Expected ID']);
    const source = String(item.Source || '').trim();
    const amount = Number(item.Amount);
    if (!source || !Number.isFinite(amount) || amount <= 0) {
      if (expectedId !== null) throw new Error('A linked savings plan requires a source and positive amount.');
      continue;
    }
    const savings = {
      source,
      amount,
      plannedDate: item['Planned Date'] ? String(item['Planned Date']) : null,
      notes: item.Notes || null,
    };
    hasExplicitSavings = true;
    if (expectedId === null) {
      independentSavings.push(savings);
      continue;
    }
    const expected = expectedById.get(expectedId);
    if (!expected) throw new Error('The Saving Plan Expected ID must match a row in Expected Money.');
    if (expected.linkedSavings) throw new Error('Each Expected ID can have only one linked savings plan.');
    expected.linkedSavings = savings;
  }

  return { expectedMoney, payables, independentSavings, hasExplicitSavings };
}

// Validate all links before an import resets any data. Restore balances as exported.
export function readPaymentAccounts(accounts, entries) {
  const ids = new Set();
  for (const row of accounts) {
    const value = normalizeCell(row['Account ID']);
    if (value === '') continue;
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) throw new Error('Current Money requires unique positive account IDs.');
    ids.add(id);
  }
  for (const row of entries) {
    const value = normalizeCell(row['Account ID']);
    if (value !== '' && !ids.has(Number(value))) throw new Error('Unknown payment account in Transactions.');
    row.accountId = value === '' ? null : Number(value);
  }
  let next = 1;
  for (const row of accounts) {
    while (ids.has(next)) next++;
    row.accountId = Number(normalizeCell(row['Account ID'])) || next++;
  }
  return accounts;
}
