import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { describeAuditOperation, runAuditOperation, undoAuditOperation } from '../src/lib/audit-operation.js';

function setup(t) {
  const sqlite = new DatabaseSync(':memory:');
  const migrations = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  t.after(() => sqlite.close());

  const prepare = (sql, params = []) => ({
    bind: (...values) => prepare(sql, values),
    async all() { return { results: sqlite.prepare(sql).all(...params) }; },
    async first() { return sqlite.prepare(sql).get(...params) ?? null; },
    run() {
      const result = sqlite.prepare(sql).run(...params);
      return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
    },
  });
  const db = {
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN');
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
  const entry = () => sqlite.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1').get();
  return { sqlite, db, entry };
}

test('undo rejects stale state, supports sequential reversal, and consumes each action once', async (t) => {
  const { sqlite, db, entry } = setup(t);
  sqlite.exec("INSERT INTO payables (source, pay_date, amount) VALUES ('Rent', '2026-01-01', 10)");
  const items = [{ table: 'payables', where: 'record.id = 1' }];
  const change = async (amount) => {
    await runAuditOperation(db, {
      table: 'payables', entityId: 1, action: 'update', before: items, after: items,
      mutations: [db.prepare('UPDATE payables SET amount = ? WHERE id = 1').bind(amount)],
    });
    return entry();
  };
  const first = await change(20);
  const second = await change(30);
  const amount = () => sqlite.prepare('SELECT amount FROM payables').get()?.amount;
  assert.match((await undoAuditOperation(db, first)).conflict, /changed/);
  assert.equal(amount(), 30);
  assert.deepEqual(await undoAuditOperation(db, second), { changes: 1 });
  assert.equal(amount(), 20);
  assert.equal(describeAuditOperation(entry()).undone, true);
  assert.deepEqual(await undoAuditOperation(db, second), { changes: 0 });
  assert.equal(amount(), 20);
  assert.deepEqual(await undoAuditOperation(db, first), { changes: 1 });
  assert.equal(amount(), 10);
  const third = await change(15);
  sqlite.exec('DELETE FROM payables');
  assert.match((await undoAuditOperation(db, third)).conflict, /changed/);
  assert.equal(amount(), undefined);
});

test('old expected edit updates in place and preserves its savings link', async (t) => {
  const { sqlite, db, entry } = setup(t);
  sqlite.exec("INSERT INTO expected_money (id, source, expected_date, amount) VALUES (1, 'Consulting', '2026-01-01', 50)");
  sqlite.exec("INSERT INTO savings_plan_items (expected_money_id, source, amount) VALUES (1, 'Consulting', 5)");
  const before = { id: 1, source: 'Consulting', expected_date: '2026-01-01', amount: 40 };
  sqlite.prepare("INSERT INTO audit_log (table_name, entity_id, action, before_json, after_json) VALUES ('expected_money', 1, 'update', ?, ?)")
    .run(JSON.stringify(before), JSON.stringify({ ...before, amount: 50 }));
  assert.deepEqual(await undoAuditOperation(db, entry()), { changes: 1 });
  assert.equal(sqlite.prepare('SELECT amount FROM expected_money').get().amount, 40);
  assert.equal(sqlite.prepare('SELECT expected_money_id FROM savings_plan_items').get().expected_money_id, 1);
});

test('group undo restores precise values and rolls back the marker on a write failure', async (t) => {
  const { sqlite, db, entry } = setup(t);
  const amount = 0.1234567890123456;
  sqlite.prepare("INSERT INTO transactions (amount, category, type, date) VALUES (?, 'Other', 'expense', '2026-01-01')").run(amount);
  await runAuditOperation(db, {
    operation: 'bulk_delete', table: 'transactions', action: 'delete', before: [{ table: 'transactions' }],
    mutations: [db.prepare('DELETE FROM transactions')],
  });
  const original = entry();
  assert.equal(describeAuditOperation(original).item_count, 1);
  assert.equal(describeAuditOperation(original).before.amount, amount);
  sqlite.exec("CREATE TRIGGER reject_restore BEFORE INSERT ON transactions BEGIN SELECT RAISE(ABORT, 'restore failed'); END");
  await assert.rejects(undoAuditOperation(db, original), /restore failed/);
  assert.equal(entry().source, original.source);
  assert.equal(sqlite.prepare('SELECT * FROM transactions').get(), undefined);
  sqlite.exec('DROP TRIGGER reject_restore');
  assert.deepEqual(await undoAuditOperation(db, original), { changes: 1 });
  assert.equal(sqlite.prepare('SELECT amount FROM transactions').get().amount, amount);
  assert.equal(describeAuditOperation(entry()).undoable, false);
});

test('older completion entries stay visible with Undo unavailable', async (t) => {
  const { sqlite, db, entry } = setup(t);
  sqlite.prepare("INSERT INTO audit_log (table_name, entity_id, action, source, before_json) VALUES ('payables', 1, 'delete', 'completion', ?)")
    .run(JSON.stringify({ id: 1, source: 'Rent' }));
  assert.equal(describeAuditOperation(entry()).undoable, false);
  assert.match((await undoAuditOperation(db, entry())).conflict, /unavailable/);
});

test('legacy transaction undo normalizes expense groups across the schema changes', async (t) => {
  const { sqlite, db, entry } = setup(t);
  const record = { amount: 30, category: 'Other', type: 'expense', date: '2026-01-01' };
  const log = sqlite.prepare(`
    INSERT INTO audit_log (table_name, entity_id, action, before_json, after_json)
    VALUES ('transactions', ?, ?, ?, ?)
  `);
  const deleted = { ...record, id: 1, scope: 'personal' };
  log.run(1, 'delete', JSON.stringify(deleted), null);
  assert.deepEqual(await undoAuditOperation(db, entry()), { changes: 1 });
  const row = sqlite.prepare('SELECT expense_group, amount FROM transactions WHERE id = ?');
  assert.equal(row.get(1).expense_group, 'usual');

  const previous = { ...record, id: 2, scope: 'business', expense_group: 'usual' };
  log.run(2, 'update', JSON.stringify(previous), JSON.stringify({ ...previous, amount: 40 }));
  sqlite.exec(`
    INSERT INTO transactions (id, amount, category, type, scope, date)
    VALUES (2, 40, 'Other', 'expense', 'business', '2026-01-01')
  `);
  assert.deepEqual(await undoAuditOperation(db, entry()), { changes: 1 });
  assert.equal(row.get(2).amount, 30);
  assert.equal(row.get(2).expense_group, null);
});

test('undo of a legacy payable creation will not delete an occurrence classified later', async (t) => {
  const { sqlite, db, entry } = setup(t);
  sqlite.exec("INSERT INTO payables (source, pay_date, amount, expense_group) VALUES ('Gift', '2026-11-25', 40, 'charity')");
  const { expense_group, ...legacy } = sqlite.prepare('SELECT * FROM payables').get();
  sqlite.prepare("INSERT INTO audit_log (table_name, entity_id, action, after_json) VALUES ('payables', 1, 'create', ?)")
    .run(JSON.stringify(legacy));
  assert.match((await undoAuditOperation(db, entry())).conflict, /changed/);
  assert.equal(sqlite.prepare('SELECT expense_group FROM payables').get().expense_group, expense_group);
  sqlite.exec("UPDATE payables SET expense_group = 'usual'");
  assert.deepEqual(await undoAuditOperation(db, entry()), { changes: 1 });
});
