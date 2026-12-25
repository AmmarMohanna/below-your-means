// Run with: node --experimental-vm-modules --test tests/recurring-payments.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const Database = require('better-sqlite3');
const root = path.resolve(__dirname, '..');

async function harness(authenticated = true) {
  const sqlite = new Database(':memory:');
  for (const file of readdirSync(path.join(root, 'migrations')).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(path.join(root, 'migrations', file), 'utf8'));
  }
  const d1 = {
    prepare(sql) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() { return sqlite.prepare(sql).get(...params) || null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        run() {
          const statement = sqlite.prepare(sql);
          let results = [];
          if (statement.reader) results = statement.all(...params);
          else statement.run(...params);
          const meta = sqlite.prepare('SELECT changes() AS changes, last_insert_rowid() AS last_row_id').get();
          return { success: true, results, meta };
        },
      };
    },
    async batch(statements) {
      return sqlite.transaction(() => statements.map((statement) => statement.run()))();
    },
  };
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-09-24T10:00:00Z'])); }
  }
  const context = vm.createContext({ Date: FixedDate, console });
  const synthetic = (exports) => new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context });
  const date = new vm.SourceTextModule(readFileSync(path.join(root, 'src/lib/date.js'), 'utf8'), { context });
  const db = new vm.SourceTextModule(readFileSync(path.join(root, 'src/lib/db.js'), 'utf8'), { context });
  const route = new vm.SourceTextModule(readFileSync(path.join(root, 'src/app/api/accounts/recurring/[id]/payment/route.js'), 'utf8'), { context });
  await date.link(() => {});
  await date.evaluate();
  await db.link(async (name) => {
    if (name === './date.js') return date;
    if (name === './account-series.js' || name === './audit-operation.js') {
      return synthetic(await import(pathToFileURL(path.join(root, 'src/lib', name))));
    }
    return synthetic({ getCloudflareContext: () => ({ env: { DB: d1 } }) });
  });
  await db.evaluate();
  await route.link((name) => {
    if (name === '@/lib/db') return db;
    if (name === '@/lib/auth') return synthetic({ isAuthenticated: async () => authenticated });
    return synthetic({ NextResponse: { json: (data, options) => Response.json(data, options) } });
  });
  await route.evaluate();
  const importer = new vm.SourceTextModule(readFileSync(path.join(root, 'src/lib/workbook-import.js'), 'utf8'), { context });
  await importer.link(async (name) => {
    if (name === './db.js') return db;
    if (name === './date.js') return date;
    if (name === './cash-savings.mjs') return synthetic(await import('../src/lib/cash-savings.mjs'));
    if (name === './transaction-entry.js') return synthetic(await import('../src/lib/transaction-entry.js'));
    if (name === './workbook-accounts.mjs') return synthetic(await import('../src/lib/workbook-accounts.mjs'));
    return synthetic(require('xlsx'));
  });
  await importer.evaluate();
  return { sqlite, date: date.namespace, db: db.namespace, route: route.namespace, importer: importer.namespace };
}

test('calendar months, leap years, year boundaries, invalid dates, and Beirut midnight', async () => {
  const { date, sqlite } = await harness();
  for (const [paid, expected] of [
    ['2026-09-24', '2026-10-24'], ['2026-01-31', '2026-02-28'],
    ['2028-01-31', '2028-02-29'], ['2026-08-31', '2026-09-30'],
    ['2026-12-24', '2027-01-24'], ['2026-02-28', '2026-03-28'],
  ]) assert.equal(date.getNextMonthlyPaymentDate(paid), expected);
  for (const value of [null, '', '2026-02-30', '2026-13-24', '09/24/2026']) {
    assert.equal(date.getNextMonthlyPaymentDate(value), null);
  }
  assert.equal(date.formatDateBeirut(new Date('2026-09-23T22:30:00Z')), '2026-09-24');
  sqlite.close();
});

test('migration preserves existing recurring entries without marking them paid', () => {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(path.join(root, 'migrations/0001_initial.sql'), 'utf8'));
  sqlite.exec("INSERT INTO recurring (target, type, amount) VALUES ('Rent', 'Home', 800)");
  const before = sqlite.prepare('SELECT * FROM recurring').get();
  sqlite.exec(readFileSync(path.join(root, 'migrations/0010_recurring_payment_tracking.sql'), 'utf8'));
  assert.deepEqual(sqlite.prepare('SELECT * FROM recurring').get(), { ...before, last_paid_date: null });
  sqlite.close();
});

test('paid persists, retries are idempotent, edits preserve the date, and audit undo restores it', async () => {
  const { db, sqlite } = await harness();
  const { lastInsertRowid: id } = await db.addRecurring({ target: 'Rent', type: 'Home', amount: 800 });
  assert.equal((await db.markRecurringPaid(id)).last_paid_date, '2026-09-24');
  const auditId = sqlite.prepare('SELECT MAX(id) AS id FROM audit_log').get().id;
  await db.markRecurringPaid(id);
  assert.equal(sqlite.prepare('SELECT MAX(id) AS id FROM audit_log').get().id, auditId);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 0);
  await db.updateRecurring(id, { target: 'Rent', type: 'Home', amount: 850 });
  assert.equal((await db.getAllRecurring())[0].last_paid_date, '2026-09-24');
  await db.undoAuditEntry(auditId + 1);
  await db.undoAuditEntry(auditId);
  assert.equal((await db.getAllRecurring())[0].last_paid_date, null);
  sqlite.close();
});

test('backdating and clearing work; impossible and future dates are rejected', async () => {
  const { db, sqlite } = await harness();
  const values = { target: 'Internet', type: 'Home', amount: 30 };
  const { lastInsertRowid: id } = await db.addRecurring({ ...values, last_paid_date: '2026-08-10' });
  for (const value of ['2026-02-30', '2026-09-25', 'garbage']) {
    await assert.rejects(db.updateRecurring(id, { ...values, last_paid_date: value }));
  }
  assert.equal((await db.getAllRecurring())[0].last_paid_date, '2026-08-10');
  await db.updateRecurring(id, { ...values, last_paid_date: '' });
  assert.equal((await db.getAllRecurring())[0].last_paid_date, null);
  sqlite.close();
});

test('payment endpoint validates ids, missing rows, and returns saved state', async () => {
  const { db, route, sqlite } = await harness();
  const request = (id) => route.POST(null, { params: Promise.resolve({ id }) });
  assert.equal((await request('1oops')).status, 400);
  assert.equal((await request('0')).status, 400);
  assert.equal((await request('999')).status, 404);
  const payment = await db.addRecurring({ target: 'Rent', type: 'Home', amount: 800 });
  const response = await request(String(payment.lastInsertRowid));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).item.last_paid_date, '2026-09-24');
  sqlite.close();
});

test('payment endpoint rejects unauthenticated requests', async () => {
  const { route, sqlite } = await harness(false);
  assert.equal((await route.POST(null, { params: Promise.resolve({ id: '1' }) })).status, 401);
  sqlite.close();
});


test('workbook import and JSON backup preserve payment dates; old workbooks remain unmarked', async () => {
  const { db, importer, sqlite } = await harness();
  const XLSX = require('xlsx');
  for (const includeDate of [true, false]) {
    const workbook = XLSX.utils.book_new();
    const headers = ['Target', 'Direction', 'Type', 'Amount'];
    const row = ['Rent', 'Pay', 'Home', 800];
    if (includeDate) { headers.push('Last Paid'); row.push('2026-09-24'); }
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([headers, row]), 'Recurring Monthly');
    await importer.importWorkbookBuffer(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
    assert.equal((await db.getAllRecurring())[0].last_paid_date, includeDate ? '2026-09-24' : null);
    assert.equal((await db.getDatabaseBackup()).tables.recurring[0].last_paid_date, includeDate ? '2026-09-24' : null);
  }
  sqlite.close();
});


test('unchecking clears the paid date, persists, and is idempotent', async () => {
  const { db, route, sqlite } = await harness();
  const { lastInsertRowid: id } = await db.addRecurring({ target: 'Internet', type: 'Home', amount: 30 });
  await db.markRecurringPaid(id);
  const context = { params: Promise.resolve({ id: String(id) }) };
  const response = await route.DELETE(null, context);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).item.last_paid_date, null);
  assert.equal((await db.getAllRecurring())[0].last_paid_date, null);
  const audits = sqlite.prepare('SELECT count(*) AS n FROM audit_log').get().n;
  await route.DELETE(null, context);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM audit_log').get().n, audits);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM transactions').get().n, 0);
  assert.equal((await route.DELETE(null, { params: Promise.resolve({ id: '999' }) })).status, 404);
  sqlite.close();
});

test('unchecking also requires authentication', async () => {
  const { route, sqlite } = await harness(false);
  assert.equal((await route.DELETE(null, { params: Promise.resolve({ id: '1' }) })).status, 401);
  sqlite.close();
});

test('expected income and its linked savings are one change through create, edit, delete, and undo', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const input = {
    source: 'Consulting', expected_date: '2026-10-01', amount: 250.1234567890123,
    planned_save_amount: 77.12345678901234, notes: 'October invoice',
  };
  const { lastInsertRowid: id } = await db.addExpectedMoney(input);
  const parent = () => sqlite.prepare('SELECT * FROM expected_money WHERE id = ?').get(id);
  const original = parent();
  const originalSavings = sqlite.prepare('SELECT * FROM savings_plan_items WHERE expected_money_id = ?').get(id);
  const savings = () => sqlite.prepare('SELECT * FROM savings_plan_items WHERE id = ?').get(originalSavings.id);
  const [creation] = await db.getRecentAuditEntries();
  assert.equal(creation.operation, 'expected_change');
  assert.equal(creation.changes.length, 2);

  await db.updateExpectedMoney(id, { ...input, source: 'Revised contract', planned_save_amount: 0 });
  assert.equal(parent().source, 'Revised contract');
  assert.equal(savings(), undefined);
  const [edit] = await db.getRecentAuditEntries();
  assert.ok((await db.undoAuditEntry(edit.id)).changes);
  assert.deepEqual(parent(), original);
  assert.deepEqual(savings(), originalSavings);

  await db.deleteExpectedMoney(id);
  assert.equal(parent(), undefined);
  assert.equal(savings().expected_money_id, null);
  const [deletion] = await db.getRecentAuditEntries();
  assert.ok((await db.undoAuditEntry(deletion.id)).changes);
  assert.deepEqual(parent(), original);
  assert.deepEqual(savings(), originalSavings);

  assert.ok((await db.undoAuditEntry(creation.id)).changes);
  assert.equal(parent(), undefined);
  assert.equal(savings(), undefined);
});

test('completion writes one transaction under concurrency and Undo restores the schedule and linked savings', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const { lastInsertRowid: id } = await db.addExpectedMoney({
    source: 'Consulting', expected_date: '2026-10-01', amount: 250, planned_save_amount: 50, notes: 'Invoice',
  });
  const attempts = await Promise.allSettled([
    db.completeExpectedMoney(id, { date: '2026-10-02', scope: 'business' }),
    db.completeExpectedMoney(id, { date: '2026-10-02', scope: 'business' }),
  ]);
  const successes = attempts.filter((attempt) => attempt.status === 'fulfilled');
  assert.equal(successes.length, 1);
  assert.match(attempts.find((attempt) => attempt.status === 'rejected').reason.message, /not found/);
  const transaction = sqlite.prepare('SELECT * FROM transactions').get();
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM transactions').get().n, 1);
  assert.equal(transaction.id, successes[0].value.transactionId);
  assert.equal(transaction.notes, 'Consulting • Invoice');
  assert.equal(transaction.date, '2026-10-02');
  assert.equal(sqlite.prepare('SELECT expected_money_id FROM savings_plan_items').get().expected_money_id, null);
  const [completion] = await db.getRecentAuditEntries();
  assert.equal(completion.operation, 'completion');
  assert.equal(completion.changes.length, 3);
  assert.ok((await db.undoAuditEntry(completion.id)).changes);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM transactions').get().n, 0);
  assert.equal((await db.getAllExpectedMoney())[0].id, id);
  assert.equal(sqlite.prepare('SELECT expected_money_id FROM savings_plan_items').get().expected_money_id, id);
  assert.equal((await db.undoAuditEntry(completion.id)).changes, 0);

  const { lastInsertRowid: payableId } = await db.addPayable({ source: 'Power', pay_date: '2026-10-03', amount: 25 });
  await db.completePayable(payableId);
  const [payableCompletion] = await db.getRecentAuditEntries();
  assert.ok((await db.undoAuditEntry(payableCompletion.id)).changes);
  assert.equal((await db.getAllPayables())[0].id, payableId);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM transactions').get().n, 0);
});

test('a later savings link blocks stale undo of an expected-income creation', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const input = { source: 'Consulting', expected_date: '2026-10-01', amount: 250 };
  const { lastInsertRowid: id } = await db.addExpectedMoney(input);
  const [creation] = await db.getRecentAuditEntries();
  await db.updateExpectedMoney(id, { ...input, planned_save_amount: 50 });
  assert.match((await db.undoAuditEntry(creation.id)).conflict, /changed/i);
  assert.equal((await db.getAllExpectedMoney())[0].planned_save_amount, 50);
});

test('expected income with a legacy savings value can be lowered and restored', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO expected_money (id, source, expected_date, amount, planned_save_amount)
    VALUES (50, 'Contract', '2026-10-01', 100, 75);
    INSERT INTO savings_plan_items (expected_money_id, source, planned_date, amount)
    VALUES (50, 'Contract', '2026-10-01', 75);
  `);
  await db.updateExpectedMoney(50, { amount: 50, planned_save_amount: 25 });
  const [item] = await db.getAllExpectedMoney();
  assert.equal(item.amount, 50);
  assert.equal(item.planned_save_amount, 25);
  const [edit] = await db.getRecentAuditEntries();
  assert.ok((await db.undoAuditEntry(edit.id)).changes);
  const [restored] = await db.getAllExpectedMoney();
  assert.equal(restored.amount, 100);
  assert.equal(restored.planned_save_amount, 75);
  assert.equal(sqlite.prepare('SELECT planned_save_amount FROM expected_money WHERE id = 50').get().planned_save_amount, 75);
});

test('transaction groups survive database writes, completion, backup, and undo', async () => {
  const { db, sqlite } = await harness();
  try {
    const entry = { amount: 15, category: 'Other', type: 'expense', scope: 'personal', notes: 'Gift', date: '2026-09-24' };
    const saved = await db.addTransaction({ ...entry, expense_group: 'charity' });
    await db.addTransaction(entry);
    const payable = await db.addPayable({ source: 'Bill', pay_date: entry.date, amount: 30 });
    await db.completePayable(payable.lastInsertRowid);
    const expected = await db.addExpectedMoney({ source: 'Consulting', expected_date: entry.date, amount: 200 });
    await db.completeExpectedMoney(expected.lastInsertRowid);
    const rows = (await db.getDatabaseBackup()).tables.transactions;
    assert.deepEqual(Array.from(rows, (row) => row.expense_group), ['charity', 'usual', 'usual', null]);
    await db.deleteTransaction(saved.lastInsertRowid);
    const deletion = sqlite.prepare("SELECT id FROM audit_log WHERE table_name = 'transactions' AND action = 'delete' ORDER BY id DESC LIMIT 1").get();
    await db.undoAuditEntry(deletion.id);
    assert.equal(sqlite.prepare('SELECT expense_group FROM transactions WHERE id = ?').get(saved.lastInsertRowid).expense_group, 'charity');
  } finally {
    sqlite.close();
  }
});

test('workbook import preserves expense groups and defaults older workbooks', async () => {
  const XLSX = require('xlsx');
  const { db, importer, sqlite } = await harness();
  try {
    for (const withGroups of [true, false]) {
      const workbook = XLSX.utils.book_new();
      const rows = [
        { Date: '2026-09-24', Category: 'Travel', Type: 'expense', Scope: 'personal', Amount: 20, Notes: 'Train', ...(withGroups ? { 'Expense group': 'luxury' } : {}) },
        { Date: '2026-09-24', Category: 'Business', Type: 'expense', Scope: 'business', Amount: 30, 'Expense group': 'charity' },
        { Date: '2026-09-24', Category: 'Income', Type: 'income', Scope: 'business', Amount: 50, Notes: 'Consulting', ...(withGroups ? { 'Expense group': 'charity' } : {}) },
      ];
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), 'Transactions');
      await importer.importWorkbookBuffer(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
      const transactions = (await db.getDatabaseBackup()).tables.transactions;
      assert.deepEqual(Array.from(transactions, (row) => row.expense_group), [withGroups ? 'luxury' : 'usual', null, null]);
      assert.equal(transactions[0].category, 'Travel');
    }
  } finally {
    sqlite.close();
  }
});

test('Payables workbook imports preserve groups and default older or blank fields', async (t) => {
  const { db, importer, sqlite } = await harness();
  const XLSX = require('xlsx');
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bym-payable-groups-'));
  t.after(() => sqlite.close());
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const headers = ['Pay To', 'Due Date', 'Amount', 'Notes'];
  const fixtures = [
    {
      data: [[...headers, 'Expense group'],
        ['Dinner', '2026-10-01', 35, '', 'luxury'],
        ['Donation', '2026-10-02', 30, '', 'charity'],
        ['Rent', '2026-10-03', 250, '', 'usual'],
        ['Internet', '2026-10-04', 20, '', ''],
        ['Water', '2026-10-05', 8, '', '  ']],
      groups: ['luxury', 'charity', 'usual', 'usual', 'usual'],
    },
    {
      data: [headers, ['Rent', '2026-10-01', 250, '']],
      groups: ['usual'],
    },
  ];
  for (const [index, { data, groups }] of fixtures.entries()) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(data), 'Payables');
    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    await importer.importWorkbookBuffer(buffer);
    assert.deepEqual(Array.from(await db.getAllPayables(), (row) => row.expense_group), groups);

    const workbookPath = path.join(directory, `payables-${index}.xlsx`);
    const databasePath = path.join(directory, `payables-${index}.db`);
    fs.writeFileSync(workbookPath, buffer);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts/import-excel.js'), workbookPath], {
      env: { ...process.env, DATABASE_PATH: databasePath }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const imported = new Database(databasePath, { readonly: true });
    try {
      assert.deepEqual(imported.prepare('SELECT expense_group FROM payables ORDER BY pay_date').pluck().all(), groups);
    } finally {
      imported.close();
    }
  }
});

test('workbook imports keep scope, series membership, and linked savings', async (t) => {
  const { importer, sqlite } = await harness();
  const XLSX = require('xlsx');
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bym-series-workbook-'));
  t.after(() => sqlite.close());
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const workbook = XLSX.utils.book_new();
  const expectedSeries = 'a1234567-1234-4234-8234-123456789aaa';
  const payableSeries = 'legacy:22';
  const sheets = {
    'Expected Money': [
      ['Source', 'Expected Date', 'Amount', 'Series ID', 'Repeat Frequency', 'Expected ID'],
      ['Salary', '2026-11-30', 100, expectedSeries, 'monthly', '72'],
      ['Salary', '2026-12-30', 100, expectedSeries, 'monthly', '45'],
    ],
    Payables: [
      ['Pay To', 'Due Date', 'Amount', 'Expense group', 'Scope', 'Series ID', 'Repeat Frequency'],
      ['Supplier', '2026-11-26', 15, 'charity', 'business', payableSeries, 'weekly'],
      ['Gift', '2026-12-03', 20, 'charity', 'personal', payableSeries, 'weekly'],
      ['Fee', '2026-12-10', 20, '', '', '', ''],
    ],
    'Saving Plan': [
      ['Source', 'Planned Date', 'Amount', 'Notes', 'Expected ID'],
      ['For December', '2026-12-31', 25, 'Optional notes', 45],
      ['Independent', '', 10, '', ''],
    ],
  };
  for (const [sheet, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), sheet);
  }
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  const assertRestored = (database) => {
    assert.deepEqual(database.prepare('SELECT series_id, series_frequency FROM expected_money ORDER BY id').raw().all(),
      [[expectedSeries, 'monthly'], [expectedSeries, 'monthly']]);
    assert.deepEqual(database.prepare('SELECT scope, expense_group, series_id, series_frequency FROM payables ORDER BY id').raw().all(),
      [['business', 'usual', payableSeries, 'weekly'], ['personal', 'charity', payableSeries, 'weekly'], ['personal', 'usual', null, null]]);
    assert.deepEqual(database.prepare(`
      SELECT savings.source, expected.expected_date, savings.planned_date, savings.amount, savings.notes
      FROM savings_plan_items AS savings
      LEFT JOIN expected_money AS expected ON savings.expected_money_id = expected.id
      ORDER BY savings.source
    `).raw().all(), [['For December', '2026-12-30', '2026-12-31', 25, 'Optional notes'], ['Independent', null, null, 10, null]]);
  };
  await importer.importWorkbookBuffer(buffer);
  assertRestored(sqlite);

  const workbookPath = path.join(directory, 'series.xlsx');
  const databasePath = path.join(directory, 'series.db');
  fs.writeFileSync(workbookPath, buffer);
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/import-excel.js'), workbookPath], {
    env: { ...process.env, DATABASE_PATH: databasePath }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const imported = new Database(databasePath, { readonly: true });
  try {
    assertRestored(imported);
  } finally {
    imported.close();
  }
});

test('workbook import sums cash by location and preserves older cash balances', async () => {
  const XLSX = require('xlsx');
  const { db, importer, sqlite } = await harness();
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Account', 'Amount'],
    ['Current cash savings', 5],
    ['AUB Pension', 400],
  ]), 'Savings');
  const importWorkbook = () => importer.importWorkbookBuffer(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));

  try {
    await importWorkbook();
    const legacy = await db.getLongTermSavings();
    assert.equal(legacy.cash_savings_amount, 5);
    assert.equal(legacy.cash_savings_locations[0].location, 'Unassigned');
    assert.equal(legacy.cash_savings_locations[0].amount, 5);

    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Location', 'Amount'],
      ['Location A', 100.1],
      ['Location B', 20.2],
    ]), 'Cash Savings Locations');
    await importWorkbook();
    const savings = await db.getLongTermSavings();
    assert.equal(savings.cash_savings_amount, 120.3);
    assert.equal(savings.aub_pension_amount, 400);
    assert.deepEqual(JSON.parse(sqlite.prepare('SELECT cash_savings_locations FROM long_term_savings').pluck().get()), [
      { location: 'Location A', amount: 100.1 },
      { location: 'Location B', amount: 20.2 },
    ]);
  } finally {
    sqlite.close();
  }
});

test('invalid workbook fields stop both import paths before existing data changes', async () => {
  const XLSX = require('xlsx');
  const fs = require('node:fs');
  const { spawnSync } = require('node:child_process');
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bym-invalid-group-'));
  const { db, importer, sqlite } = await harness();
  try {
    await db.addTransaction({ amount: 15, category: 'Other', type: 'expense', scope: 'personal', expense_group: 'charity', date: '2026-09-24' });
    await db.addRecurring({ target: 'Internet', type: 'Home', amount: 30 });
    const before = JSON.stringify((await db.getDatabaseBackup()).tables);
    const databasePath = path.join(directory, 'existing.db');
    const existing = new Database(databasePath);
    existing.exec("CREATE TABLE transactions (notes TEXT); INSERT INTO transactions VALUES ('Keep this entry')");
    existing.close();
    const originalDatabase = fs.readFileSync(databasePath);
    const invalidSheets = [
      ['Transactions', /expense group must be/i, [
        { Date: '2026-09-24', Type: 'expense', Amount: 20, 'Expense group': 'usual' },
        { Date: '2026-09-24', Type: 'expense', Amount: 40, 'Expense group': 'invalid' },
      ]],
      ['Payables', /expense group must be/i, [
        { 'Pay To': 'Rent', 'Due Date': '2026-09-24', Amount: 20, 'Expense group': 'usual' },
        { 'Pay To': 'Water', 'Due Date': '2026-09-24', Amount: 40, 'Expense group': 'invalid' },
      ]],
      ['Payables', /scope must be/i, [{ 'Pay To': 'Water', Amount: 40, Scope: 'invalid' }]],
      ['Expected Money', /Series ID and Repeat Frequency/, [{ Source: 'Salary', Amount: 100, 'Series ID': 'legacy:100' }]],
      ['Expected Money', /at most 120 rows/, Array.from({ length: 121 }, () => ({
        Source: 'Salary', Amount: 100, 'Series ID': 'legacy:100', 'Repeat Frequency': 'monthly',
      }))],
      ['Saving Plan', /Expected ID must match/, [{ Source: 'Planned', Amount: 10, 'Expected ID': 50 }]],
    ];
    for (const [sheet, message, entries] of invalidSheets) {
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(entries), sheet);
      const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
      await assert.rejects(importer.importWorkbookBuffer(buffer), message);
      assert.equal(JSON.stringify((await db.getDatabaseBackup()).tables), before);

      const workbookPath = path.join(directory, `invalid-${sheet}.xlsx`);
      fs.writeFileSync(workbookPath, buffer);
      const result = spawnSync(process.execPath, [path.join(root, 'scripts/import-excel.js'), workbookPath], {
        env: { ...process.env, DATABASE_PATH: databasePath }, encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.deepEqual(fs.readFileSync(databasePath), originalDatabase);
      assert.equal(fs.existsSync(`${databasePath}.bak`), false);
    }
  } finally {
    sqlite.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('workbook restore never reuses an audit ID from an earlier Settings view', async (t) => {
  const { db, importer, sqlite } = await harness();
  t.after(() => sqlite.close());
  const XLSX = require('xlsx');
  const before = { target: 'Old payment', type: 'Home', amount: 20 };
  await db.addRecurring(before);
  const [stale] = await db.getRecentAuditEntries();
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Target', 'Type', 'Amount'], ['Restored payment', 'Home', 30],
  ]), 'Recurring Monthly');
  await importer.importWorkbookBuffer(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  const { lastInsertRowid } = await db.addExpectedMoney({
    source: 'New invoice', expected_date: '2026-10-01', amount: 200, planned_save_amount: 50,
  });
  const [newEntry] = await db.getRecentAuditEntries();
  assert.ok(newEntry.id > stale.id);
  assert.match((await db.undoAuditEntry(stale.id)).conflict, /no longer available/);
  assert.equal((await db.getAllExpectedMoney())[0].id, lastInsertRowid);
  assert.equal((await db.getSavingsPlan()).items[0].expected_money_id, lastInsertRowid);
});

test('bulk delete records one undo and rolls back if a selected delete fails', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO transactions (amount, category, type, date) VALUES
      (10, 'Other', 'expense', '2026-01-01'),
      (20, 'Other', 'expense', '2026-01-01'),
      (30, 'Other', 'expense', '2026-01-01');
    CREATE TRIGGER fail_deletion BEFORE DELETE ON transactions WHEN OLD.id = 2
      BEGIN SELECT RAISE(ABORT, 'forced delete failure'); END;
  `);
  const read = () => sqlite.prepare('SELECT * FROM transactions ORDER BY id').all();
  const initial = read();
  await assert.rejects(db.bulkDeleteTransactions([1, 2]), /forced delete failure/);
  assert.deepEqual(read(), initial);
  assert.equal((await db.getRecentAuditEntries()).length, 0);

  sqlite.exec('DROP TRIGGER fail_deletion');
  assert.equal((await db.bulkDeleteTransactions([1, 2, 2, 999])).changes, 2);
  assert.deepEqual(read(), [initial[2]]);
  const history = await db.getRecentAuditEntries();
  assert.equal(history.length, 1);
  assert.equal(history[0].operation, 'bulk_delete');
  assert.equal(history[0].item_count, 2);
  assert.equal((await db.undoAuditEntry(history[0].id)).changes, 2);
  assert.deepEqual(read(), initial);
});

test('current money reorders tied timestamps and records one undo', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO current_money (location, amount, created_at) VALUES
      ('Old balance', 10, '2026-01-01 10:00:00'),
      ('First balance', 20, '2026-01-01 10:00:10'),
      ('Latest balance', 30, '2026-01-01 10:00:10');
  `);
  const balances = () => sqlite.prepare('SELECT id, created_at FROM current_money ORDER BY created_at DESC, id DESC').all();
  const initial = balances();
  assert.equal((await db.shiftDatedAccountItem('currentMoney', 3, 'up')).changes, 0);
  assert.equal((await db.shiftDatedAccountItem('currentMoney', 1, 'down')).changes, 0);
  assert.equal((await db.getRecentAuditEntries()).length, 0);
  await assert.rejects(db.shiftDatedAccountItem('currentMoney', 999, 'up'), /Item not found/);

  assert.equal((await db.shiftDatedAccountItem('currentMoney', 2, 'up')).changes, 1);
  assert.deepEqual(balances().map(({ id }) => id), [2, 3, 1]);
  const history = await db.getRecentAuditEntries();
  assert.equal(history.length, 1);
  assert.equal(history[0].operation, 'reorder');
  const snapshot = sqlite.prepare('SELECT before_json FROM audit_log WHERE id = ?').get(history[0].id);
  assert.deepEqual(JSON.parse(snapshot.before_json).current_money.map(({ id }) => id), [1, 2, 3]);
  assert.equal((await db.undoAuditEntry(history[0].id)).changes, 2);
  assert.deepEqual(balances(), initial);
});

test('dated shifts preserve a custom savings date and undo synchronized dates together', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO expected_money (source, expected_date, amount) VALUES
      ('One', '2028-03-01', 200), ('Two', '2028-03-01', 300);
    INSERT INTO savings_plan_items (expected_money_id, source, planned_date, amount) VALUES
      (1, 'One', '2028-03-01', 25), (2, 'Two', '2028-02-15', 50);
    INSERT INTO payables (source, pay_date, amount) VALUES
      ('One', '2028-03-01', 10), ('Two', '2028-03-04', 20);
  `);
  const dates = (table, field) => sqlite.prepare(`SELECT ${field} AS date FROM ${table} ORDER BY id`).all().map(({ date }) => date);
  const expectedDates = () => dates('expected_money', 'expected_date');
  const savingsDates = () => dates('savings_plan_items', 'planned_date');
  const initialSavings = savingsDates();

  await db.shiftDatedAccountItem('expectedMoney', 1, 'earlier');
  assert.deepEqual(expectedDates(), ['2028-02-29', '2028-03-01']);
  assert.deepEqual(savingsDates(), ['2028-02-29', '2028-02-15']);
  const [synchronized] = await db.getRecentAuditEntries();
  assert.equal((await db.undoAuditEntry(synchronized.id)).changes, 2);
  assert.deepEqual(expectedDates(), ['2028-03-01', '2028-03-01']);
  assert.deepEqual(savingsDates(), initialSavings);

  await db.shiftDatedAccountItem('expectedMoney', 2, 'later');
  assert.deepEqual(expectedDates(), ['2028-03-01', '2028-03-02']);
  assert.deepEqual(savingsDates(), initialSavings);
  const [customDate] = await db.getRecentAuditEntries();
  assert.equal((await db.undoAuditEntry(customDate.id)).changes, 1);
  assert.deepEqual(expectedDates(), ['2028-03-01', '2028-03-01']);
  assert.deepEqual(savingsDates(), initialSavings);

  await db.shiftDatedAccountItem('payables', 2, 'earlier');
  assert.deepEqual(dates('payables', 'pay_date'), ['2028-03-01', '2028-02-29']);
  const [payable] = await db.getRecentAuditEntries();
  assert.equal((await db.undoAuditEntry(payable.id)).changes, 1);
  assert.deepEqual(dates('payables', 'pay_date'), ['2028-03-01', '2028-03-04']);
});

test('legacy project order changes appear as one undo', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  sqlite.exec(`
    INSERT INTO projects (description, estimated_amount, sort_order) VALUES
      ('Trip', 100, 1), ('Laptop', 200, 2), ('Furniture', 250, 3);
  `);
  assert.equal((await db.shiftProject(1, 'up')).changes, 0);
  assert.equal((await db.shiftProject(1, 'down')).changes, 2);
  const order = async () => Array.from(await db.getAllProjects(), ({ id }) => id);
  assert.deepEqual(await order(), [2, 1, 3]);
  const history = await db.getRecentAuditEntries();
  assert.equal(history.length, 1);
  assert.equal(history[0].operation, 'reorder');
  assert.equal((await db.undoAuditEntry(history[0].id)).changes, 2);
  assert.deepEqual(await order(), [1, 2, 3]);
});

test('personal payable completion uses its expense group and Undo keeps it on the restored schedule', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const fields = { source: 'Gift', pay_date: '2026-11-25', amount: 40 };
  const { lastInsertRowid: id } = await db.addPayable({ ...fields, expense_group: 'luxury' });
  await db.updatePayable(id, { expense_group: 'charity' });
  await db.updatePayable(id, { notes: 'Older clients omit the group' });
  assert.equal((await db.getAllPayables())[0].expense_group, 'charity');
  await db.completePayable(id);
  assert.equal(sqlite.prepare('SELECT expense_group FROM transactions').get().expense_group, 'charity');
  const [completion] = await db.getRecentAuditEntries();
  assert.equal((await db.undoAuditEntry(completion.id)).changes, 2);
  assert.equal((await db.getAllPayables())[0].expense_group, 'charity');
  await db.completePayable(id, { scope: 'business' });
  assert.equal(sqlite.prepare('SELECT expense_group FROM transactions').get().expense_group, null);
  await db.addPayable(fields);
  assert.equal((await db.getAllPayables())[0].expense_group, 'usual');
});

test('business payables record a Business expense even when an older client sends personal', async (t) => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const fields = { source: 'Office rent', pay_date: '2026-11-25', amount: 70 };
  const { lastInsertRowid: id } = await db.addPayable({ ...fields, expense_group: 'luxury' });
  await db.updatePayable(id, { scope: 'business' });
  await db.updatePayable(id, { expense_group: 'charity' });
  const [pending] = await db.getAllPayables();
  assert.equal(pending.scope, 'business');
  assert.equal(pending.expense_group, 'usual');
  await db.completePayable(id, { scope: 'personal' });
  const paid = sqlite.prepare('SELECT scope, expense_group, category FROM transactions').get();
  assert.deepEqual(paid, { scope: 'business', expense_group: null, category: 'Business' });
  const [completion] = await db.getRecentAuditEntries();
  assert.equal((await db.undoAuditEntry(completion.id)).changes, 2);
  assert.equal((await db.getAllPayables())[0].scope, 'business');
});

test('linked entries, bulk reversal, account removal and undo preserve balances', async t => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const { lastInsertRowid: account_id } = await db.addCurrentMoney({ location: 'Cash', amount: 25 });
  const amount = () => sqlite.prepare('SELECT amount FROM current_money').get()?.amount;
  const last = () => sqlite.prepare('SELECT MAX(id) id FROM audit_log').get().id;
  const draft = { date: '2026-09-10', type: 'expense', amount: 4.12, category: 'Other', account_id };
  const a = await db.addTransaction(draft);
  assert.equal(amount(), 20.88);
  const first = last();
  const b = await db.addTransaction({ ...draft, type: 'income', amount: 10.1 });
  assert.equal(amount(), 30.98);
  assert.ok((await db.undoAuditEntry(first)).conflict);
  await db.addTransaction({ ...draft, account_id: null });
  assert.equal(amount(), 30.98);
  await db.bulkDeleteTransactions([a.lastInsertRowid, b.lastInsertRowid, b.lastInsertRowid]);
  assert.equal(amount(), 25);
  await db.undoAuditEntry(last());
  assert.equal(amount(), 30.98);
  await db.deleteCurrentMoney(account_id);
  assert.equal((await db.getAllTransactions()).filter(r => r.account_id).length, 0);
  await db.undoAuditEntry(last());
  assert.equal(amount(), 30.98);
  assert.equal((await db.getAllTransactions()).filter(r => r.account_id).length, 2);
  await db.deleteTransaction(b.lastInsertRowid);
  assert.equal(amount(), 20.88);
  await db.undoAuditEntry(first);
  assert.equal(amount(), 25);
  await assert.rejects(db.addTransaction({ ...draft, account_id: 999 }), /not found/);
  sqlite.exec("CREATE TRIGGER refused BEFORE UPDATE ON current_money BEGIN SELECT RAISE(ABORT, 'no'); END");
  await assert.rejects(db.addTransaction(draft), /no/);
  assert.equal(amount(), 25);
  assert.equal((await db.getAllTransactions()).length, 1);
});

test('editing an entry adjusts only the affected balances and undo restores the original', async t => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const { lastInsertRowid: cash } = await db.addCurrentMoney({ location: 'Cash', amount: 100 });
  const { lastInsertRowid: bank } = await db.addCurrentMoney({ location: 'Bank', amount: 200 });
  const balances = () => sqlite.prepare('SELECT amount FROM current_money ORDER BY id').all().map(row => row.amount);
  const row = () => sqlite.prepare('SELECT * FROM transactions').get();
  const last = () => sqlite.prepare('SELECT MAX(id) id FROM audit_log').get().id;
  const original = { type: 'expense', scope: 'personal', date: '2026-09-01', amount: 4.12, category: 'Food',
    expense_group: 'luxury', notes: 'Coffee', account_id: cash };
  const { lastInsertRowid: id } = await db.addTransaction(original);
  const initial = row();
  const edit = { ...original, category: 'Other', amount: 8.43, notes: 'Lunch', date: '2026-09-02', expense_group: 'usual' };
  await db.updateTransaction(id, edit);
  assert.deepEqual(balances(), [91.57, 200]);
  assert.deepEqual(row(), { ...initial, ...edit, category: 'Food' });
  const updated = last();
  await db.updateTransaction(id, edit);
  assert.equal(last(), updated);
  assert.deepEqual(balances(), [91.57, 200]);
  const income = { ...edit, account_id: bank, type: 'income', scope: 'business', category: 'Income' };
  await db.updateTransaction(id, income);
  assert.deepEqual(balances(), [100, 208.43]);
  assert.deepEqual(row(), { ...initial, ...income, expense_group: null });
  await db.undoAuditEntry(last());
  assert.deepEqual(balances(), [91.57, 200]);
  await db.undoAuditEntry(updated);
  assert.deepEqual(balances(), [95.88, 200]);
  assert.deepEqual(row(), initial);
  await db.updateTransaction(id, { ...income, account_id: cash });
  assert.deepEqual(balances(), [108.43, 200]);
  await db.updateTransaction(id, { ...income, account_id: null });
  assert.deepEqual(balances(), [100, 200]);
  await db.updateTransaction(id, original);
  assert.deepEqual(balances(), [95.88, 200]);
  const audit = last();
  await assert.rejects(db.updateTransaction(id, { ...income, account_id: 999 }), /not found/);
  assert.equal((await db.updateTransaction(999, income)).changes, 0);
  assert.equal(last(), audit);
  assert.deepEqual(balances(), [95.88, 200]);
  assert.equal(row().account_id, cash);
  assert.equal((await db.getAllTransactions()).length, 1);
});

test('one scheduled completion updates one account exactly once and undo restores both', async t => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const { lastInsertRowid: account_id } = await db.addCurrentMoney({ location: 'Bank', amount: 500 });
  const { lastInsertRowid: id } = await db.addPayable({ source: 'Rent', pay_date: '2026-09-20', amount: 300 });
  await assert.rejects(db.completePayable(id, { account_id: 33 }));
  assert.equal((await db.getAllPayables()).length, 1);
  await db.completePayable(id, { account_id });
  await assert.rejects(db.completePayable(id, { account_id }));
  assert.equal((await db.getAllCurrentMoney())[0].amount, 200);
  assert.equal((await db.getAllTransactions()).length, 1);
  await db.undoAuditEntry((await db.getRecentAuditEntries(1))[0].id);
  assert.equal((await db.getAllCurrentMoney())[0].amount, 500);
  assert.equal((await db.getAllPayables()).length, 1);
  const income = await db.addExpectedMoney({ source: 'Work', expected_date: '2026-09-20', amount: 900, planned_save_amount: 80 });
  await db.completeExpectedMoney(income.lastInsertRowid, { account_id });
  assert.equal((await db.getAllCurrentMoney())[0].amount, 1400);
  await db.undoAuditEntry((await db.getRecentAuditEntries(1))[0].id);
  assert.equal((await db.getAllCurrentMoney())[0].amount, 500);
  assert.equal((await db.getSavingsPlan()).items[0].expected_money_id, income.lastInsertRowid);
});

test('snooze moves only the current due time without completing or changing the interval', async t => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const due = '2026-09-23T12:00:00.000Z';
  sqlite.prepare("INSERT INTO reminders (title, interval_hours, next_due_at) VALUES ('Walk', 24, ?)").run(due);
  const time = Date.now();
  assert.equal((await db.snoozeReminder(1, due, 15)).changes, 1);
  assert.equal((await db.markReminderDone(1, due)).changes, 0);
  const [item] = await db.getAllReminders();
  assert.equal(item.interval_hours, 24);
  assert.equal(item.last_done_at, null);
  assert.ok(Math.abs(Date.parse(item.next_due_at) - time - 900000) < 2000);
});

test('day feed keeps totals and pages occupied days', async t => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const { feedParams, entryFeed } = await import('../src/lib/entry-feed.js');
  const read = query => entryFeed(db.getDb(), feedParams(new URLSearchParams(query), '2026-09-24'));
  for (let i=10; i<=20; i++) await db.addTransaction({ type: 'expense', category: 'Other', notes: 'Coffee', date: '2026-09-' + i, amount: 2 });
  await db.addTransaction({ type: 'expense', category: 'Business', scope: 'business', notes: 'coffee', date: '2026-09-20', amount: 4 });
  await db.addTransaction({ type: 'income', category: 'Income', notes: 'Coffee refund', date: '2026-09-21', amount: 6 });
  const day = await read('view=day&date=2026-09-21');
  assert.equal(day.entries.length, 1);
  assert.deepEqual(day.totals, { income: 6, expense: 26 });
  const history = await read('view=history');
  assert.equal(history.next, '2026-09-15');
  assert.equal(history.entries.length, 8);
  assert.equal((await read('view=history&before=' + history.next)).entries.length, 5);
  assert.equal(feedParams(new URLSearchParams('view=history&month=2026-13')), null);
});

test('undo of account creation preserves linked payments even at the opening balance', async t => {
  const { db, sqlite } = await harness();
  t.after(() => sqlite.close());
  const { lastInsertRowid: account_id } = await db.addCurrentMoney({ location: 'Cash', amount: 25 });
  const [creation] = await db.getRecentAuditEntries(1);
  for (const type of ['expense', 'income']) {
    await db.addTransaction({ account_id, date: '2026-09-10', type, amount: 7, category: 'Other' });
  }
  assert.ok((await db.undoAuditEntry(creation.id)).conflict);
  assert.equal((await db.getAllTransactions()).filter(r => r.account_id === account_id).length, 2);
});

test('workbook import restores account links without counting payments twice', async t => {
  const { db, importer, sqlite } = await harness();
  t.after(() => sqlite.close());
  const XLSX = require('xlsx');
  function load(id) {
    const workbook = XLSX.utils.book_new();
    const rows = [{ Date: '2026-09-10', Category: 'Other', Type: 'expense', Amount: 7, 'Account ID': id }];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows), 'Transactions');
    const accounts = [{ Location: 'Cash', Amount: 25, 'Account ID': 7 }];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(accounts), 'Current Money');
    return importer.importWorkbookBuffer(XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
  }
  await load(7);
  await assert.rejects(load(8), /Unknown payment account/);
  const [entry] = await db.getAllTransactions();
  assert.equal(entry.account_id, 7);
  assert.equal((await db.getAllCurrentMoney())[0].amount, 25);
  await db.deleteTransaction(entry.id);
  assert.equal((await db.getAllCurrentMoney())[0].amount, 32);
});
