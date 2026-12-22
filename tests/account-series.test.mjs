import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { ACCOUNT_SERIES_SOURCE, buildAccountSeriesPlan, createAccountsPost, insertAccountSeries, undoAccountSeries, UNDONE_ACCOUNT_SERIES_PREFIX } from '../src/lib/account-series.js';

function makeDatabase(t) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  const migrations = new URL('../migrations/', import.meta.url);
  for (const name of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL(name, migrations), 'utf8'));
  t.after(() => sqlite.close());
  const batches = [];
  const db = {
    prepare(sql) {
      return { bind(...params) {
        return { sql, params, async first() { return sqlite.prepare(sql).get(...params) || null; } };
      } };
    },
    async batch(statements) {
      batches.push(statements);
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map(({ sql, params }) => {
          const rows = sqlite.prepare(sql).all(...params);
          const meta = sqlite.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
          return { success: true, results: rows, meta };
        });
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  return { sqlite, db, batches };
}

function expected(overrides = {}) {
  return { source: 'Consulting', expected_date: '2026-01-31', amount: 500, planned_save_amount: 100, notes: 'Monthly work', monthly_repeat: { end_type: 'count', count: 3 }, ...overrides };
}
function payable(overrides = {}) {
  return { source: 'Rent', pay_date: '2026-01-31', amount: 200, notes: 'Apartment', monthly_repeat: { end_type: 'count', count: 3 }, ...overrides };
}
const rows = (sqlite, table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map((row) => ({ ...row }));

test('expected series creates occurrences, linked savings and one audit entry in one atomic batch', async (t) => {
  const { sqlite, db, batches } = makeDatabase(t);
  const result = await insertAccountSeries(db, 'expectedMoney', expected());
  assert.deepEqual(result, { lastInsertRowid: 1, createdCount: 3 });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 3);
  const parents = rows(sqlite, 'expected_money');
  assert.deepEqual(parents.map((row) => row.expected_date), ['2026-01-31', '2026-02-28', '2026-03-31']);
  const savings = rows(sqlite, 'savings_plan_items');
  assert.equal(savings.length, 3);
  for (const item of savings) {
    const parent = parents.find((row) => row.id === item.expected_money_id);
    assert.equal(item.source, parent.source);
    assert.equal(item.planned_date, parent.expected_date);
    assert.equal(item.amount, 100);
    assert.equal(item.notes, parent.notes);
  }
  const audits = rows(sqlite, 'audit_log');
  assert.equal(audits.length, 1);
  const [audit] = audits;
  assert.equal(audit.source, ACCOUNT_SERIES_SOURCE);
  assert.equal(audit.table_name, 'expected_money');
  assert.equal(audit.entity_id, parents[0].id);
  assert.equal(audit.action, 'create');
  assert.equal(audit.before_json, null);
  const snapshot = JSON.parse(audit.after_json);
  assert.equal(snapshot.source, parents[0].source);
  assert.equal(snapshot.amount, parents[0].amount);
  assert.equal(snapshot.notes, parents[0].notes);
  assert.equal(snapshot.planned_save_amount, 100);
  assert.equal(snapshot.frequency, 'monthly');
  assert.deepEqual(snapshot.items.sort((a, b) => a.id - b.id), parents.map((parent) => ({
    id: parent.id,
    date: parent.expected_date,
    savings_id: savings.find((item) => item.expected_money_id === parent.id).id,
  })));
  assert.equal(rows(sqlite, 'transactions').length, 0);
});

test('non-monthly schedules link savings and use the same grouped Undo as older schedules', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  await insertAccountSeries(db, 'expectedMoney', expected());
  const legacyAudit = rows(sqlite, 'audit_log')[0];
  sqlite.prepare("UPDATE audit_log SET after_json = json_remove(after_json, '$.frequency') WHERE id = ?").run(legacyAudit.id);

  await insertAccountSeries(db, 'expectedMoney', expected({
    monthly_repeat: undefined,
    repeat: { frequency: 'weekly', end_type: 'date', end_date: '2026-02-14' },
  }));
  const [older, weekly] = rows(sqlite, 'audit_log');
  assert.equal(JSON.parse(weekly.after_json).frequency, 'weekly');
  assert.deepEqual(rows(sqlite, 'savings_plan_items').slice(3).map((item) => item.planned_date).sort(), [
    '2026-01-31', '2026-02-07', '2026-02-14',
  ]);
  assert.deepEqual(await undoAccountSeries(db, weekly), { changes: 3 });
  assert.equal(rows(sqlite, 'expected_money').length, 3);
  assert.equal(rows(sqlite, 'savings_plan_items').length, 3);
  assert.deepEqual(await undoAccountSeries(db, older), { changes: 3 });
  assert.equal(rows(sqlite, 'expected_money').length, 0);
  assert.equal(rows(sqlite, 'savings_plan_items').length, 0);
});

test('payables create only planned payments and audit rows, with an inclusive end date', async (t) => {
  const { sqlite, db, batches } = makeDatabase(t);
  await insertAccountSeries(db, 'payables', payable({ monthly_repeat: { end_type: 'date', end_date: '2026-03-30' } }));
  assert.deepEqual(rows(sqlite, 'payables').map((row) => row.pay_date), ['2026-01-31', '2026-02-28']);
  assert.equal(rows(sqlite, 'audit_log').length, 1);
  assert.equal(rows(sqlite, 'savings_plan_items').length, 0);
  assert.equal(rows(sqlite, 'transactions').length, 0);
  assert.equal(batches[0].length, 2);
});

test('all payable occurrences keep the chosen expense group and block Undo after it changes', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  await insertAccountSeries(db, 'payables', payable({ expense_group: 'charity' }));
  const [audit] = rows(sqlite, 'audit_log');
  assert.equal(JSON.parse(audit.after_json).expense_group, 'charity');
  assert.deepEqual(rows(sqlite, 'payables').map((row) => row.expense_group), ['charity', 'charity', 'charity']);
  sqlite.exec("UPDATE payables SET expense_group = 'luxury' WHERE id = 2");
  assert.match((await undoAccountSeries(db, audit)).conflict, /changed/);
  assert.equal(rows(sqlite, 'payables').length, 3);
  sqlite.exec("UPDATE payables SET expense_group = 'charity' WHERE id = 2");
  assert.deepEqual(await undoAccountSeries(db, audit), { changes: 3 });
});

test('Undo uses Usual for payable series created before expense groups', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  await insertAccountSeries(db, 'payables', payable());
  sqlite.exec("UPDATE audit_log SET after_json = json_remove(after_json, '$.expense_group')");
  const [audit] = rows(sqlite, 'audit_log');
  sqlite.exec("UPDATE payables SET expense_group = 'charity' WHERE id = 2");
  assert.match((await undoAccountSeries(db, audit)).conflict, /changed/);
  sqlite.exec("UPDATE payables SET expense_group = 'usual' WHERE id = 2");
  assert.deepEqual(await undoAccountSeries(db, audit), { changes: 3 });
});

test('zero planned savings creates no savings rows and a 120-item series uses three statements', async (t) => {
  const { sqlite, db, batches } = makeDatabase(t);
  await insertAccountSeries(db, 'expectedMoney', expected({ planned_save_amount: 0 }));
  assert.equal(rows(sqlite, 'savings_plan_items').length, 0);
  assert.equal(batches[0].length, 2);
  const result = await insertAccountSeries(db, 'expectedMoney', expected({ monthly_repeat: { end_type: 'count', count: 120 } }));
  assert.equal(result.createdCount, 120);
  assert.equal(batches[1].length, 3);
  assert.equal(rows(sqlite, 'expected_money').length, 123);
  assert.equal(rows(sqlite, 'savings_plan_items').length, 120);
});

test('ID gaps, unrelated savings and high audit IDs cannot mislink new occurrences', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  sqlite.exec(`
    INSERT INTO expected_money (id,source,expected_date,amount) VALUES (100,'Existing','2025-01-01',100),(900,'Deleted','2025-01-02',100);
    DELETE FROM expected_money WHERE id=900;
    INSERT INTO savings_plan_items (id,source,amount) VALUES (2000,'Independent',50);
    INSERT INTO audit_log (id,table_name,entity_id,action,source) VALUES (9000,'expected_money',100,'create','user');
  `);
  const result = await insertAccountSeries(db, 'expectedMoney', expected());
  assert.equal(result.lastInsertRowid, 901);
  assert.deepEqual(rows(sqlite, 'savings_plan_items').filter((row) => row.expected_money_id !== null).map((row) => row.expected_money_id).sort(), [901, 902, 903]);
  assert.equal(rows(sqlite, 'expected_money').find((row) => row.id === 100).source, 'Existing');
  assert.equal(rows(sqlite, 'savings_plan_items')[0].source, 'Independent');
});

test('an error in savings or in the audit stage rolls back all rows', async (t) => {
  for (const failureTable of ['savings_plan_items', 'audit_log']) {
    const { sqlite, db } = makeDatabase(t);
    sqlite.exec(`CREATE TRIGGER fail_series BEFORE INSERT ON ${failureTable} BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`);
    await assert.rejects(insertAccountSeries(db, 'expectedMoney', expected()), /forced failure/);
    for (const table of ['expected_money', 'savings_plan_items', 'audit_log', 'transactions']) assert.equal(rows(sqlite, table).length, 0);
  }
  const { sqlite, db } = makeDatabase(t);
  sqlite.exec("CREATE TRIGGER fail_parent_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'forced failure'); END;");
  await assert.rejects(insertAccountSeries(db, 'payables', payable()), /forced failure/);
  assert.equal(rows(sqlite, 'payables').length, 0);
  assert.equal(rows(sqlite, 'audit_log').length, 0);
});

test('one undo removes a full series and its linked savings while preserving other items', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  await insertAccountSeries(db, 'expectedMoney', expected({ planned_save_amount: 0 }));
  await insertAccountSeries(db, 'expectedMoney', expected({ monthly_repeat: { end_type: 'count', count: 120 } }));
  await insertAccountSeries(db, 'payables', payable());
  sqlite.exec("INSERT INTO savings_plan_items (source, amount) VALUES ('Independent', 50)");
  const [, expectedAudit, payableAudit] = rows(sqlite, 'audit_log');

  assert.deepEqual(await undoAccountSeries(db, expectedAudit), { changes: 120 });
  assert.deepEqual(rows(sqlite, 'expected_money').map((row) => row.id), [1, 2, 3]);
  assert.deepEqual(rows(sqlite, 'savings_plan_items').map((row) => row.source), ['Independent']);
  assert.equal(rows(sqlite, 'payables').length, 3);
  assert.match(rows(sqlite, 'audit_log')[1].source, new RegExp(`^${UNDONE_ACCOUNT_SERIES_PREFIX}`));
  assert.deepEqual(await undoAccountSeries(db, expectedAudit), { changes: 0 });
  assert.deepEqual(await undoAccountSeries(db, payableAudit), { changes: 3 });
  assert.equal(rows(sqlite, 'payables').length, 0);
});

test('undo rejects changed occurrences and linked savings, and rolls back on a delete error', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  await insertAccountSeries(db, 'expectedMoney', expected());
  const [audit] = rows(sqlite, 'audit_log');

  sqlite.exec('UPDATE expected_money SET amount = 501 WHERE id = 1');
  assert.match((await undoAccountSeries(db, audit)).conflict, /changed/);
  sqlite.exec('UPDATE expected_money SET amount = 500 WHERE id = 1');
  sqlite.exec('UPDATE savings_plan_items SET amount = 101 WHERE expected_money_id = 2');
  assert.match((await undoAccountSeries(db, audit)).conflict, /changed/);
  sqlite.exec('UPDATE savings_plan_items SET amount = 100 WHERE expected_money_id = 2');
  sqlite.exec("CREATE TRIGGER fail_undo BEFORE DELETE ON expected_money BEGIN SELECT RAISE(ABORT, 'forced failure'); END;");
  await assert.rejects(undoAccountSeries(db, audit), /forced failure/);
  assert.equal(rows(sqlite, 'audit_log')[0].source, ACCOUNT_SERIES_SOURCE);
  assert.equal(rows(sqlite, 'expected_money').length, 3);
  assert.equal(rows(sqlite, 'savings_plan_items').length, 3);
});

test('undo preserves the full precision of fractional payment and savings amounts', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  const amount = 0.1234567890123456;
  const planned_save_amount = 0.1012345678901234;
  await insertAccountSeries(db, 'expectedMoney', expected({ amount, planned_save_amount }));
  const [audit] = rows(sqlite, 'audit_log');
  const snapshot = JSON.parse(audit.after_json);
  assert.equal(snapshot.amount, amount);
  assert.equal(snapshot.planned_save_amount, planned_save_amount);
  assert.deepEqual(await undoAccountSeries(db, audit), { changes: 3 });
});

test('all user strings are bound and audit JSON preserves quotes and Arabic', async (t) => {
  const { sqlite, db } = makeDatabase(t);
  const source = "Consulting '); DROP TABLE transactions; -- استشارة";
  await insertAccountSeries(db, 'expectedMoney', expected({ source, notes: 'A "quoted" note\nline' }));
  assert.equal(rows(sqlite, 'expected_money')[0].source, source);
  assert.equal(JSON.parse(rows(sqlite, 'audit_log')[0].after_json).source, source);
  assert.deepEqual(rows(sqlite, 'transactions'), []);
});

test('invalid schedule or money/source data produces no batch or partial rows', async (t) => {
  const { db, batches } = makeDatabase(t);
  for (const data of [expected({ source: '' }), expected({ amount: -1 }), expected({ amount: null }), expected({ amount: Infinity }), expected({ planned_save_amount: 501 }), expected({ planned_save_amount: -1 }), expected({ notes: {} }), expected({ monthly_repeat: { end_type: 'count', count: 121 } }), expected({ expected_date: '2026-02-30' })]) {
    await assert.rejects(insertAccountSeries(db, 'expectedMoney', data));
  }
  assert.throws(() => buildAccountSeriesPlan('currentMoney', expected()), /Expected income and Payables/);
  assert.equal(batches.length, 0);
});

function makePost({ authenticated = true, failure } = {}) {
  const calls = [];
  const add = (name) => async (...args) => { calls.push({ name, args }); if (failure) throw failure; return { lastInsertRowid: 42, createdCount: name === 'series' ? 3 : 1 }; };
  return { calls, post: createAccountsPost({ isAuthenticated: async () => authenticated, addAccountSeries: add('series'), addExpectedMoney: add('expected'), addPayable: add('payable'), addCurrentMoney: add('current'), addRecurring: add('recurring'), addProject: add('project') }) };
}
function request(data) { return new Request('https://example.test/api/accounts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); }

test('accounts endpoint authenticates before reading data or creating a series', async () => {
  const { post, calls } = makePost({ authenticated: false });
  const result = await post({ json() { throw new Error('must not read'); } });
  assert.equal(result.status, 401);
  assert.equal(calls.length, 0);
});

test('accounts endpoint routes recurring creates once and returns count plus first ID', async () => {
  const { post, calls } = makePost();
  const result = await post(request({ table: 'expectedMoney', ...expected() }));
  assert.deepEqual(await result.json(), { success: true, id: 42, created_count: 3 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'series');
  assert.equal(calls[0].args[0], 'expectedMoney');
  assert.equal(calls[0].args[1].planned_save_amount, 100);
});

test('accounts endpoint accepts the new frequency payload for Payables', async () => {
  const { post, calls } = makePost();
  const repeat = { frequency: 'quarterly', end_type: 'count', count: 3 };
  const result = await post(request({ table: 'payables', ...payable({ monthly_repeat: null, repeat, expense_group: 'luxury' }) }));
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'series');
  assert.deepEqual(calls[0].args[1].repeat, repeat);
  assert.equal(calls[0].args[1].expense_group, 'luxury');
});

test('accounts endpoint rejects invalid expense groups before single or series writes', async () => {
  for (const monthly_repeat of [null, { end_type: 'count', count: 2 }]) {
    const { post, calls } = makePost();
    const result = await post(request({ table: 'payables', ...payable({ monthly_repeat, expense_group: 'invalid' }) }));
    assert.equal(result.status, 400);
    assert.equal(calls.length, 0);
  }
});

test('ordinary single adds retain existing writers when monthly repeat is absent or null', async () => {
  for (const monthly_repeat of [undefined, null]) {
    const { post, calls } = makePost();
    const result = await post(request({ table: 'expectedMoney', ...expected({ monthly_repeat }) }));
    assert.equal(result.status, 200);
    assert.equal(calls[0].name, 'expected');
    assert.equal(calls.length, 1);
  }
});

test('bad count/date and unsupported repeat tables fail before any writer', async () => {
  for (const body of [
    { table: 'expectedMoney', ...expected({ monthly_repeat: { end_type: 'count' } }) },
    { table: 'payables', ...payable({ monthly_repeat: { end_type: 'date', end_date: '2025-01-01' } }) },
    { table: 'currentMoney', ...expected() }, { table: 'savings', ...expected() },
    { table: 'expectedMoney', ...expected({ monthly_repeat: false }) },
    { table: 'expectedMoney', ...expected({ repeat: { frequency: 'weekly', end_type: 'count', count: 2 } }) },
    { table: 'payables', ...payable({ monthly_repeat: null, repeat: { frequency: 'daily', end_type: 'count', count: 2 } }) },
  ]) {
    const { post, calls } = makePost();
    assert.equal((await post(request(body))).status, 400);
    assert.equal(calls.length, 0);
  }
});

test('a lost batch response is marked uncertain and is not automatically retried', async () => {
  const { post, calls } = makePost({ failure: new Error('private SQL details') });
  const result = await post(request({ table: 'expectedMoney', ...expected() }));
  assert.equal(result.status, 500);
  const data = await result.json();
  assert.equal(data.uncertain, true);
  assert.doesNotMatch(data.error, /private SQL/);
  assert.equal(calls.length, 1);
});
