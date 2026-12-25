import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTransactionPayload, validateEntryFields, isValidEntryDate } from '../src/lib/transaction-entry.js';
import { createTransactionPost, createTransactionPut } from '../src/lib/transaction-post.js';
import { getTodayBeirut } from '../src/lib/date.js';

const draft = { type: 'expense', amount: 45, currency: 'USD', description: 'Supermarket', scope: 'personal', date: '2026-01-01' };
const body = { amount: 45, type: 'expense', scope: 'personal', notes: 'Supermarket', date: '2026-01-01' };
const request = (value = body, headers = {}) => new Request('https://example.test/api/transactions', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) });

test('the current entry date uses Beirut across the UTC midnight boundary', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-18T22:30:00Z') });
  assert.equal(getTodayBeirut(), '2026-09-19');
  assert.equal(isValidEntryDate('2026-09-19'), true);
  assert.equal(isValidEntryDate('2026-09-20'), false);
});

test('edited values map exactly to persistence and category is recomputed', () => {
  const edited = { ...draft, type: 'income', amount: '512.35', scope: 'business', description: '  consulting  ', date: '2026-02-02' };
  const { created_at, ...payload } = buildTransactionPayload(edited);
  assert.deepEqual(payload, { type: 'income', amount: 512.35, scope: 'business', expense_group: null, notes: 'Consulting', date: '2026-02-02', category: 'Income' });
  assert.match(created_at, /^\d{4}-\d{2}-\d{2} /);
  assert.equal(buildTransactionPayload({ ...draft, scope: 'business' }).category, 'Business');
  assert.equal(buildTransactionPayload(draft).category, 'Other');
});

test('only personal expenses have groups, while business expenses and income have none', () => {
  assert.equal(buildTransactionPayload(draft).expense_group, 'usual');
  for (const scope of ['personal', 'business']) {
    for (const expense_group of ['usual', 'luxury', 'charity']) {
      const payload = buildTransactionPayload({ ...draft, scope, expense_group });
      assert.equal(payload.expense_group, scope === 'personal' ? expense_group : null);
      assert.equal(payload.scope, scope);
      assert.equal(payload.category, scope === 'business' ? 'Business' : 'Other');
      assert.equal(buildTransactionPayload({ ...draft, type: 'income', expense_group }).expense_group, null);
    }
  }
  for (const expense_group of [null, '', 'other', 'Luxury', false, []]) {
    assert.ok(validateEntryFields({ ...draft, expense_group }).expense_group);
    assert.throws(() => buildTransactionPayload({ ...draft, expense_group }));
  }
});

test('invalid and unresolved fields cannot produce save payloads', () => {
  for (const amount of [null, true, [], '', ' ', '0x10', '1e3', '1,200', -1, 0, NaN, Infinity, 1.234]) {
    assert.ok(validateEntryFields({ ...draft, amount }).amount, String(amount));
  }
  for (const [key, value] of [['type', null], ['type', 'transfer'], ['scope', 'other'], ['date', '2026-02-30'], ['date', '2999-01-01'], ['description', ''], ['description', 'x'.repeat(501)], ['currency', 'LBP']]) {
    assert.ok(validateEntryFields({ ...draft, [key]: value })[key]);
    assert.throws(() => buildTransactionPayload({ ...draft, [key]: value }));
  }
  assert.equal(isValidEntryDate('2024-02-29', '2026-01-01'), true);
  assert.equal(isValidEntryDate('2025-02-29', '2026-01-01'), false);
  assert.deepEqual(validateEntryFields({ ...draft, amount: '0.29' }), {});
});

test('POST authenticates before reading or writing', async () => {
  let writes = 0;
  const post = createTransactionPost({ isAuthenticated: async () => false, addTransaction: async () => writes++ });
  assert.equal((await post(request())).status, 401);
  assert.equal(writes, 0);
});

test('POST validates values, preserves optional manual description, ignores supplied category and timestamp', async () => {
  const writes = [];
  const post = createTransactionPost({ isAuthenticated: async () => true, addTransaction: async value => { writes.push(value); return { lastInsertRowid: 9 }; } });
  for (const data of [null, [], { ...body, amount: true }, { ...body, type: 'transfer' }, { ...body, scope: 'wrong' }, { ...body, date: '2026-02-30' }, { ...body, notes: 'x'.repeat(501) }]) {
    assert.equal((await post(request(data))).status, 400);
  }
  assert.equal(writes.length, 0);
  const response = await post(request({ ...body, notes: '', category: 'Invented', created_at: 'future' }));
  assert.deepEqual(await response.json(), { success: true, id: 9 });
  assert.equal(writes[0].notes, '');
  assert.equal(writes[0].category, 'Other');
  assert.notEqual(writes[0].created_at, 'future');
});

test('POST rejects oversized and malformed JSON without a write', async () => {
  let writes = 0;
  const post = createTransactionPost({ isAuthenticated: async () => true, addTransaction: async () => writes++ });
  assert.equal((await post(request({ ...body, notes: 'x'.repeat(9000) }))).status, 413);
  assert.equal((await post(new Request('https://example.test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }))).status, 400);
  assert.equal((await post(request(body, { 'Content-Type': 'application/jsonjunk' }))).status, 415);
  assert.equal(writes, 0);
});

test('POST preserves each expense group, defaults older clients, and clears groups for income', async () => {
  const writes = [];
  const post = createTransactionPost({ isAuthenticated: async () => true, addTransaction: async value => { writes.push(value); return { lastInsertRowid: writes.length }; } });
  for (const expense_group of ['usual', 'luxury', 'charity']) {
    assert.equal((await post(request({ ...body, expense_group }))).status, 200);
    assert.equal(writes.at(-1).expense_group, expense_group);
  }
  assert.equal((await post(request())).status, 200);
  assert.equal(writes.at(-1).expense_group, 'usual');
  assert.equal((await post(request({ ...body, type: 'income', expense_group: 'charity' }))).status, 200);
  assert.equal(writes.at(-1).expense_group, null);
  for (const expense_group of [null, '', 'other', {}, 2]) {
    assert.equal((await post(request({ ...body, expense_group }))).status, 400);
  }
  for (const expense_group of ['charity', null, 'other']) {
    assert.equal((await post(request({ ...body, scope: 'business', expense_group }))).status, 200);
    assert.equal(writes.at(-1).expense_group, null);
  }
  assert.equal(writes.length, 8);
});

test('POST failures are sanitized and identify an uncertain write without retrying', async () => {
  let writes = 0;
  const post = createTransactionPost({ isAuthenticated: async () => true, addTransaction: async () => { writes++; throw new Error('secret financial value'); } });
  const response = await post(request());
  assert.equal(response.status, 500);
  const value = await response.json();
  assert.equal(value.uncertain, true);
  assert.doesNotMatch(JSON.stringify(value), /secret financial/);
  assert.equal(writes, 1);
});

test('payment accounts are optional and require positive integer IDs', () => {
  for (const account_id of [-1, 0, '1', 1.5, true, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => buildTransactionPayload({ ...draft, account_id }), /payment account/);
  }
  assert.equal(buildTransactionPayload({ ...draft, account_id: 7 }).account_id, 7);
  assert.equal(buildTransactionPayload({ ...draft, account_id: null }).account_id, undefined);
});

test('PUT validates the ID and fields, requires authentication and reports missing entries or accounts', async () => {
  const writes = [];
  const context = (id) => ({ params: Promise.resolve({ id }) });
  const updateTransaction = async (id, data) => {
    writes.push({ id, data });
    if (data.account_id === 999) throw Object.assign(new Error(), { code: 'ACCOUNT_MISSING' });
    return { changes: id === 8 ? 1 : 0 };
  };
  const denied = createTransactionPut({ isAuthenticated: async () => false, updateTransaction });
  assert.equal((await denied(request(), context('8'))).status, 401);
  const put = createTransactionPut({ isAuthenticated: async () => true, updateTransaction });
  for (const id of ['0', '-1', '123junk', '8.2', '9007199254740992']) {
    assert.equal((await put(request(), context(id))).status, 400);
  }
  assert.equal((await put(request({ ...body, amount: -1 }), context('8'))).status, 400);
  assert.equal(writes.length, 0);
  const response = await put(request({ ...body, id: 9, account_id: 10, category: 'Fake' }), context('8'));
  assert.deepEqual(await response.json(), { success: true, id: 8 });
  assert.equal(writes[0].id, 8);
  assert.equal(writes[0].data.account_id, 10);
  assert.equal(writes[0].data.category, 'Other');
  assert.equal((await put(request(), context('9'))).status, 404);
  assert.equal((await put(request({ ...body, account_id: 999 }), context('8'))).status, 409);
});
