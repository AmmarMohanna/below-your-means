import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildAccountSeriesPlan, insertAccountSeries, undoAccountSeries } from '../src/lib/account-series.js';
import { updateAccountSeries } from '../src/lib/account-series-edit.js';
import { runAuditOperation, undoAuditOperation } from '../src/lib/audit-operation.js';

const migrations = new URL('../migrations/', import.meta.url);
const membershipMigration = '0018_account_series_membership.sql';

function setup(t, { legacy = false } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  t.after(() => sqlite.close());
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    if (legacy && file >= membershipMigration) break;
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  const prepare = (sql, bindings = []) => ({
    bind: (...values) => prepare(sql, values),
    async all() { return { results: sqlite.prepare(sql).all(...bindings) }; },
    async first() { return sqlite.prepare(sql).get(...bindings) ?? null; },
    run() {
      const results = sqlite.prepare(sql).all(...bindings);
      const meta = sqlite.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
      return { success: true, results, meta };
    },
  });
  const db = {
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((statement) => statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, db };
}

const rows = (sqlite, table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY id`).all().map((row) => ({ ...row }));

test('series edits retain scheduled IDs, preserve custom savings dates, and leave completed and independent rows alone', async (t) => {
  const { sqlite, db } = setup(t);
  const initialPlan = {
    source: 'Consulting', expected_date: '2027-01-31', amount: 200, notes: 'Contract',
    planned_save_amount: 40, repeat: { frequency: 'monthly', end_type: 'count', count: 3 },
  };
  await insertAccountSeries(db, 'expectedMoney', initialPlan);
  const [first, ...outstanding] = rows(sqlite, 'expected_money');
  sqlite.exec(`
    INSERT INTO transactions (amount, category, type, date) VALUES (200, 'Income', 'income', '2027-01-31');
    DELETE FROM expected_money WHERE id = 1;
    INSERT INTO savings_plan_items (source, amount) VALUES ('Independent savings', 10);
    UPDATE savings_plan_items SET planned_date = '2027-03-05' WHERE expected_money_id = 2;
  `);
  const originalExpected = rows(sqlite, 'expected_money');
  const originalSavings = rows(sqlite, 'savings_plan_items');
  const originalTransactions = rows(sqlite, 'transactions');
  const expanded = buildAccountSeriesPlan('expectedMoney', {
    ...initialPlan, expected_date: '2027-04-30', source: 'Renewed', amount: 220, planned_save_amount: 55,
    repeat: { frequency: 'quarterly', end_type: 'count', count: 4 },
  });
  assert.deepEqual(await updateAccountSeries(db, first.series_id, expanded), {
    updatedCount: 2, createdCount: 2, removedCount: 0,
  });
  const pending = rows(sqlite, 'expected_money');
  assert.deepEqual(pending.slice(0, 2).map(({ id }) => id), outstanding.map(({ id }) => id));
  assert.deepEqual(pending.map(({ expected_date }) => expected_date),
    ['2027-04-30', '2027-07-30', '2027-10-30', '2028-01-30']);
  assert.ok(pending.every((row) => row.series_id === first.series_id && row.series_frequency === 'quarterly'));
  const savings = rows(sqlite, 'savings_plan_items');
  const linked = pending.map(({ id }) => savings.find((row) => row.expected_money_id === id));
  assert.deepEqual(linked.map(({ planned_date }) => planned_date),
    ['2027-03-05', '2027-07-30', '2027-10-30', '2028-01-30']);
  assert.ok(linked.every((row) => row.source === 'Renewed' && row.amount === 55));
  assert.deepEqual(savings.filter((row) => row.expected_money_id === null),
    originalSavings.filter((row) => row.expected_money_id === null));
  assert.deepEqual(rows(sqlite, 'transactions'), originalTransactions);

  const edit = rows(sqlite, 'audit_log').at(-1);
  assert.match(edit.source, /^operation:series_edit:/);
  assert.ok((await undoAuditOperation(db, edit)).changes);
  assert.deepEqual(rows(sqlite, 'expected_money'), originalExpected);
  assert.deepEqual(rows(sqlite, 'savings_plan_items'), originalSavings);
  assert.deepEqual(rows(sqlite, 'transactions'), originalTransactions);
});

test('series can keep its dates, shrink with linked savings, and undo both changes', async (t) => {
  const { sqlite, db } = setup(t);
  const base = { source: 'Contract', amount: 500, planned_save_amount: 25, notes: 'Initial' };
  await insertAccountSeries(db, 'expectedMoney', {
    ...base, expected_date: '2027-01-31', repeat: { frequency: 'monthly', end_type: 'count', count: 3 },
  });
  const original = rows(sqlite, 'expected_money');
  const savings = rows(sqlite, 'savings_plan_items');
  const [{ series_id: seriesId }] = original;

  const detailsOnly = buildAccountSeriesPlan('expectedMoney', { ...base, amount: 600, notes: 'Revised' }, { keepDates: true });
  assert.equal(detailsOnly.dates, null);
  assert.deepEqual(await updateAccountSeries(db, seriesId, detailsOnly), { updatedCount: 3, createdCount: 0, removedCount: 0 });
  const detailsEdit = rows(sqlite, 'audit_log').at(-1);
  const revised = rows(sqlite, 'expected_money');
  assert.deepEqual(revised.map(({ id, expected_date }) => [id, expected_date]), original.map(({ id, expected_date }) => [id, expected_date]));
  assert.ok(revised.every((row) => row.amount === 600 && row.series_frequency === 'monthly'));

  const smaller = buildAccountSeriesPlan('expectedMoney', {
    ...base, expected_date: '2027-06-10', repeat: { frequency: 'weekly', end_type: 'count', count: 1 },
  });
  assert.deepEqual(await updateAccountSeries(db, seriesId, smaller), { updatedCount: 1, createdCount: 0, removedCount: 2 });
  const [remaining] = rows(sqlite, 'expected_money');
  assert.equal(remaining.id, original[0].id);
  assert.equal(remaining.expected_date, '2027-06-10');
  assert.deepEqual(rows(sqlite, 'savings_plan_items').map(({ id, expected_money_id }) => [id, expected_money_id]),
    [[savings[0].id, original[0].id]]);
  assert.ok((await undoAuditOperation(db, rows(sqlite, 'audit_log').at(-1))).changes);
  assert.deepEqual(rows(sqlite, 'expected_money'), revised);
  assert.ok((await undoAuditOperation(db, detailsEdit)).changes);
  assert.deepEqual(rows(sqlite, 'expected_money'), original);
  assert.deepEqual(rows(sqlite, 'savings_plan_items'), savings);
});

test('older series Undo cannot remove only the original members after an expansion', async (t) => {
  const { sqlite, db } = setup(t);
  const payment = { source: 'Office', pay_date: '2027-01-31', amount: 90, scope: 'business' };
  const series = (count) => ({ ...payment, repeat: { frequency: 'monthly', end_type: 'count', count } });
  await insertAccountSeries(db, 'payables', series(1));
  const [creation] = rows(sqlite, 'audit_log');
  const [{ series_id: seriesId }] = rows(sqlite, 'payables');
  assert.deepEqual(await updateAccountSeries(db, seriesId, buildAccountSeriesPlan('payables', series(2))),
    { updatedCount: 1, createdCount: 1, removedCount: 0 });
  const firstEdit = rows(sqlite, 'audit_log').at(-1);
  await updateAccountSeries(db, seriesId, buildAccountSeriesPlan('payables', series(3)));
  const secondEdit = rows(sqlite, 'audit_log').at(-1);
  assert.ok(rows(sqlite, 'payables').every((row) => row.scope === 'business'));
  assert.match((await undoAccountSeries(db, creation)).conflict, /changed/);
  assert.match((await undoAuditOperation(db, firstEdit)).conflict, /changed/);
  assert.equal(rows(sqlite, 'payables').length, 3);

  assert.ok((await undoAuditOperation(db, secondEdit)).changes);
  assert.ok((await undoAuditOperation(db, firstEdit)).changes);
  assert.deepEqual(await undoAccountSeries(db, creation), { changes: 1 });
  assert.deepEqual(rows(sqlite, 'payables'), []);
  assert.equal(await updateAccountSeries(db, seriesId, buildAccountSeriesPlan('payables', series(2))), null);
  assert.equal(rows(sqlite, 'audit_log').length, 3);
});

test('migration recovers compact memberships and Undo restores a completed occurrence to its old series', async (t) => {
  const { sqlite, db } = setup(t, { legacy: true });
  sqlite.exec(`
    INSERT INTO payables (source, pay_date, amount) VALUES
      ('Rent', '2027-01-31', 30), ('Rent', '2027-02-28', 30), ('Unrelated', '2027-02-28', 30);
    INSERT INTO audit_log (id, table_name, entity_id, action, after_json, source)
    VALUES (81, 'payables', 1, 'create',
      '{"source":"Rent","amount":30.0,"notes":null,"items":[{"id":1,"date":"2027-01-31"},{"id":2,"date":"2027-02-28"}]}',
      'monthly_series');
  `);
  const [creation] = rows(sqlite, 'audit_log');
  await runAuditOperation(db, {
    table: 'payables',
    operation: 'completion',
    action: 'delete',
    before: [{ table: 'payables', where: 'record.id = 2' }],
    mutations: [
      db.prepare("INSERT INTO transactions (amount, category, type, date) VALUES (30, 'Other', 'expense', '2027-02-28')"),
      db.prepare('DELETE FROM payables WHERE id = 2'),
    ],
    after: [{ table: 'transactions', where: 'record.id = 1' }],
  });
  const completion = rows(sqlite, 'audit_log').at(-1);
  sqlite.exec(readFileSync(new URL(membershipMigration, migrations), 'utf8'));
  const memberships = () => rows(sqlite, 'payables').map(({ id, series_id, series_frequency }) => [id, series_id, series_frequency]);
  assert.deepEqual(memberships(), [[1, 'legacy:81', 'monthly'], [3, null, null]]);
  assert.ok((await undoAuditOperation(db, completion)).changes);
  assert.deepEqual(memberships(), [[1, 'legacy:81', 'monthly'], [2, 'legacy:81', 'monthly'], [3, null, null]]);
  assert.deepEqual(await undoAccountSeries(db, creation), { changes: 2 });
  assert.deepEqual(memberships(), [[3, null, null]]);
});

test('a failed series write rolls back edits, new rows, linked savings, and history', async (t) => {
  const { sqlite, db } = setup(t);
  const data = { source: 'Work', expected_date: '2027-01-31', amount: 200, planned_save_amount: 40 };
  const options = { frequency: 'every_2_weeks', end_type: 'count' };
  await insertAccountSeries(db, 'expectedMoney', { ...data, repeat: { ...options, count: 2 } });
  const snapshot = () => ['expected_money', 'savings_plan_items', 'audit_log'].map((table) => rows(sqlite, table));
  const before = snapshot();
  const [[{ series_id: seriesId }]] = before;
  sqlite.exec(`
    CREATE TRIGGER reject_savings BEFORE INSERT ON savings_plan_items WHEN NEW.amount = 61
    BEGIN SELECT RAISE(ABORT, 'savings failed'); END
  `);
  const revised = buildAccountSeriesPlan('expectedMoney', { ...data, planned_save_amount: 61, repeat: { ...options, count: 4 } });
  await assert.rejects(updateAccountSeries(db, seriesId, revised), /savings failed/);
  assert.deepEqual(snapshot(), before);
});

test('editing a stale membership after completion leaves rows, savings, and history intact', async (t) => {
  const { sqlite, db } = setup(t);
  const data = { source: 'Work', expected_date: '2027-01-31', amount: 200, planned_save_amount: 40 };
  const repeat = { frequency: 'monthly', end_type: 'count', count: 3 };
  await insertAccountSeries(db, 'expectedMoney', { ...data, repeat });
  const opened = rows(sqlite, 'expected_money');
  const [{ series_id: seriesId, id: completedId }] = opened;
  sqlite.prepare('INSERT INTO transactions (amount, category, type, date) VALUES (200, ?, ?, ?)').run(
    'Income', 'income', data.expected_date,
  );
  sqlite.prepare('DELETE FROM expected_money WHERE id = ?').run(completedId);
  const snapshot = () => ['expected_money', 'savings_plan_items', 'transactions', 'audit_log', 'sqlite_sequence']
    .map((table) => table === 'sqlite_sequence'
      ? sqlite.prepare('SELECT * FROM sqlite_sequence ORDER BY name').all()
      : rows(sqlite, table));
  const before = snapshot();
  const staleIds = opened.map(({ id }) => id);
  const changes = { ...data, source: 'New source', planned_save_amount: 61 };
  const repeatEdit = buildAccountSeriesPlan('expectedMoney', { ...changes, repeat });
  const detailEdit = buildAccountSeriesPlan('expectedMoney', changes, { keepDates: true });
  const clearSavings = buildAccountSeriesPlan('expectedMoney', { ...changes, planned_save_amount: 0 }, { keepDates: true });
  for (const plan of [repeatEdit, detailEdit, clearSavings]) {
    assert.match((await updateAccountSeries(db, seriesId, plan, staleIds)).conflict, /scheduled items changed/i);
    assert.deepEqual(snapshot(), before);
  }
  const currentIds = opened.slice(1).map(({ id }) => id).reverse();
  assert.deepEqual(await updateAccountSeries(db, seriesId, detailEdit, currentIds), {
    updatedCount: 2, createdCount: 0, removedCount: 0,
  });
  assert.equal(rows(sqlite, 'expected_money').length, 2);
  assert.equal(rows(sqlite, 'transactions').length, 1);
});
