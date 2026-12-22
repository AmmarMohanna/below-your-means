import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

test('expense group migration preserves entries and classifies only existing expenses', (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  sqlite.exec(`
    INSERT INTO transactions (amount, category, type, scope, notes, date) VALUES
      (45, 'Food', 'expense', 'personal', 'Groceries', '2026-01-01'),
      (90, 'Travel', 'expense', 'business', 'Train', '2026-01-02'),
      (500, 'Income', 'income', 'business', 'Consulting', '2026-01-03');
  `);
  const before = sqlite.prepare('SELECT * FROM transactions ORDER BY id').all();
  sqlite.exec(readFileSync(new URL('../migrations/0012_expense_group.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/0013_personal_expense_groups.sql', import.meta.url), 'utf8'));
  const after = sqlite.prepare('SELECT * FROM transactions ORDER BY id').all();
  assert.deepEqual(after.map(({ expense_group }) => expense_group), ['usual', null, null]);
  assert.deepEqual(after.map(({ expense_group, ...entry }) => entry), before.map((entry) => ({ ...entry })));
  for (const group of ['usual', 'luxury', 'charity']) {
    sqlite.prepare('UPDATE transactions SET expense_group = ? WHERE id = 1').run(group);
    assert.equal(sqlite.prepare('SELECT expense_group FROM transactions WHERE id = 1').get().expense_group, group);
  }
  assert.throws(() => sqlite.prepare('UPDATE transactions SET expense_group = ? WHERE id = 1').run('other'), /CHECK constraint/);
});

test('payable expense group migration preserves scheduled payments and defaults to Usual', (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../migrations/0001_initial.sql', import.meta.url), 'utf8'));
  sqlite.exec("INSERT INTO payables (source, pay_date, amount) VALUES ('Existing bill', '2026-11-25', 25)");
  const before = sqlite.prepare('SELECT * FROM payables').get();
  sqlite.exec(readFileSync(new URL('../migrations/0016_payable_expense_group.sql', import.meta.url), 'utf8'));
  const { expense_group, ...after } = sqlite.prepare('SELECT * FROM payables').get();
  assert.equal(expense_group, 'usual');
  assert.deepEqual(after, { ...before });
  assert.throws(() => sqlite.exec("UPDATE payables SET expense_group = 'other'"), /CHECK constraint/);
});

test('payable scope migration keeps older bills personal', (t) => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const file of ['0001_initial.sql', '0016_payable_expense_group.sql']) {
    sqlite.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }
  sqlite.exec("INSERT INTO payables (source, pay_date, amount, expense_group) VALUES ('Existing bill', '2026-11-25', 25, 'charity')");
  sqlite.exec(readFileSync(new URL('../migrations/0017_payable_scope.sql', import.meta.url), 'utf8'));
  const { scope, expense_group } = sqlite.prepare('SELECT scope, expense_group FROM payables').get();
  assert.equal(scope, 'personal');
  assert.equal(expense_group, 'charity');
  assert.throws(() => sqlite.exec("UPDATE payables SET scope = 'other'"), /CHECK constraint/);
});
