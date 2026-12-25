import { getCloudflareContext } from '@opennextjs/cloudflare';
import { getTodayBeirut, isValidDateOnly } from './date.js';
import { ACCOUNT_SERIES_SOURCE, UNDONE_ACCOUNT_SERIES_PREFIX, insertAccountSeries, undoAccountSeries } from './account-series.js';
import { describeAuditOperation, runAuditOperation, undoAuditOperation } from './audit-operation.js';

const orderedAccountConfig = {
  currentMoney: {
    table: 'current_money',
    orderField: 'created_at',
    orderBy: 'created_at DESC, id DESC',
    valueType: 'timestamp',
  },
  expectedMoney: {
    table: 'expected_money',
    orderField: 'expected_date',
    orderBy: 'expected_date ASC, id ASC',
    valueType: 'date',
  },
  payables: {
    table: 'payables',
    orderField: 'pay_date',
    orderBy: 'pay_date ASC, id ASC',
    valueType: 'date',
  },
};

export function normalizeScope(scope) {
  return scope === 'business' ? 'business' : 'personal';
}

export function normalizeExpenseGroup(type, group, scope) {
  if (type !== 'expense' || normalizeScope(scope) !== 'personal') return null;
  return group ?? 'usual';
}

export function getDb() {
  return getCloudflareContext().env.DB;
}

export async function runWithoutAudit(callback) {
  return callback();
}

function prepare(sql, params = []) {
  const statement = getDb().prepare(sql);
  return params.length > 0 ? statement.bind(...params) : statement;
}

export async function runSql(sql, params = []) {
  return toWriteResult(await prepare(sql, params).run());
}

function toWriteResult(result) {
  return {
    changes: result.meta?.changes || 0,
    lastInsertRowid: result.meta?.last_row_id || 0,
    meta: result.meta,
  };
}

export async function allSql(sql, params = []) {
  const result = await prepare(sql, params).all();
  return result.results || [];
}

export async function firstSql(sql, params = []) {
  return (await prepare(sql, params).first()) || null;
}

function parseJsonColumn(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

async function getRowById(tableName, id) {
  return firstSql(`SELECT * FROM ${tableName} WHERE id = ?`, [id]);
}

async function getCurrentTimestamp() {
  const row = await firstSql('SELECT CURRENT_TIMESTAMP AS now');
  return row.now;
}

async function insertRow(tableName, data) {
  const entries = Object.entries(data).filter(([, value]) => value !== undefined);
  const columns = entries.map(([column]) => column);
  const placeholders = columns.map(() => '?').join(', ');
  const values = entries.map(([, value]) => value);

  const [result] = await runAuditOperation(getDb(), {
    table: tableName,
    action: 'create',
    mutations: [prepare(`INSERT INTO ${tableName} (${columns.join(', ')}) VALUES (${placeholders})`, values)],
    after: [{ table: tableName, where: `record.id = (SELECT MAX(id) FROM ${tableName})` }],
  });
  return toWriteResult(result);
}

async function updateRow(tableName, id, data) {
  const entries = Object.entries(data).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return { changes: 0 };
  }

  const setClause = entries.map(([column]) => `${column} = ?`).join(', ');
  const values = entries.map(([, value]) => value);

  return recordUpdate(tableName, id, prepare(`UPDATE ${tableName} SET ${setClause} WHERE id = ?`, [...values, id]));
}

async function recordUpdate(tableName, id, mutation) {
  const rows = [{ table: tableName, where: 'record.id = ?', params: [id] }];
  const [result] = await runAuditOperation(getDb(), {
    table: tableName,
    action: 'update',
    entityId: id,
    before: rows,
    mutations: [mutation],
    after: rows,
  });
  return toWriteResult(result);
}

async function deleteRow(tableName, id) {
  const [result] = await runAuditOperation(getDb(), {
    table: tableName,
    action: 'delete',
    entityId: id,
    before: [{ table: tableName, where: 'record.id = ?', params: [id] }],
    mutations: [prepare(`DELETE FROM ${tableName} WHERE id = ?`, [id])],
  });
  return toWriteResult(result);
}

function idsInAuditBefore(table) {
  return `SELECT json_extract(saved.value, '$.id')
    FROM audit_log, json_each(audit_log.before_json, '$.${table}') AS saved
    WHERE audit_log.source = ?`;
}

export async function getAllTransactions() {
  const rows = await allSql(
    'SELECT * FROM transactions ORDER BY date DESC, created_at DESC, id DESC'
  );
  return rows.map((row) => ({ ...row, scope: normalizeScope(row.scope), expense_group: normalizeExpenseGroup(row.type, row.expense_group, row.scope) }));
}

export async function getTransactionsByDateRange(startDate, endDate) {
  const rows = await allSql(
    `
      SELECT * FROM transactions
      WHERE date >= ? AND date <= ?
      ORDER BY date DESC, created_at DESC, id DESC
    `,
    [startDate, endDate]
  );
  return rows.map((row) => ({ ...row, scope: normalizeScope(row.scope), expense_group: normalizeExpenseGroup(row.type, row.expense_group, row.scope) }));
}

function balanceRows(accountId) {
  return accountId == null ? [] : [{ table: 'current_money', where: 'record.id = ?', params: [accountId] }];
}

// Read the signed amount from the inserted row, including for scheduled payments.
// changes() is the immediately preceding INSERT's row count inside the D1 batch.
function applyBalance(accountId) {
  if (accountId == null) return [];
  return [prepare(`
    UPDATE current_money SET amount = round(amount + (
      SELECT CASE type WHEN 'expense' THEN -amount ELSE amount END
      FROM transactions WHERE id = last_insert_rowid() AND account_id = ?
    ), 2) WHERE id = ? AND changes() = 1
  `, [accountId, accountId])];
}

async function recordEntry(operation) {
  try {
    return await runAuditOperation(getDb(), operation);
  } catch (error) {
    if (/foreign key constraint failed/i.test(error.message)) {
      throw Object.assign(new Error('Payment account not found.'), { code: 'ACCOUNT_MISSING' });
    }
    throw error;
  }
}

export async function addTransaction({ amount, category, type, scope, expense_group, notes, date, created_at, account_id = null }) {
  const balances = balanceRows(account_id);
  const [result] = await recordEntry({
    operation: account_id == null ? 'change' : 'payment',
    table: 'transactions', action: 'create', before: balances,
    mutations: [
      prepare(`INSERT INTO transactions (amount, category, type, scope, expense_group, notes, date, created_at, account_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), ?)`,
      [amount, category, type, normalizeScope(scope), normalizeExpenseGroup(type, expense_group, scope),
        notes ?? null, date, created_at ?? null, account_id]),
      ...applyBalance(account_id),
    ],
    after: [{ table: 'transactions', where: 'record.id = (SELECT MAX(id) FROM transactions)' }, ...balances],
  });
  return toWriteResult(result);
}

export async function updateTransaction(id, { amount, category, type, scope, expense_group, notes, date, account_id = null }) {
  const entry = { table: 'transactions', where: 'record.id = ?', params: [id] };
  const affected = `old.id = ? AND record.id IN (old.account_id, ?)
    AND (old.account_id IS NOT ? OR old.amount != ? OR old.type != ?)`;
  const params = [id, account_id, account_id, amount, type];
  const balances = {
    table: 'current_money',
    where: `EXISTS (SELECT 1 FROM transactions AS old WHERE ${affected})`,
    params,
  };
  // Reverse the old posting and apply the replacement in the same batch.
  // Using the live row also makes a repeated PUT balance-neutral.
  const [, result] = await recordEntry({
    operation: 'entry_edit', table: 'transactions', action: 'update', entityId: id,
    before: [entry, balances],
    mutations: [
      prepare(`UPDATE current_money AS record SET amount = round(record.amount
          + CASE WHEN record.id = old.account_id THEN
              CASE old.type WHEN 'expense' THEN old.amount ELSE -old.amount END ELSE 0 END
          + CASE WHEN record.id = ? THEN ? ELSE 0 END, 2)
        FROM transactions AS old
        WHERE ${affected}`,
      [account_id, type === 'expense' ? -amount : amount, ...params]),
      prepare(`UPDATE transactions SET amount = ?,
          category = CASE WHEN type = ? AND scope = ? THEN category ELSE ? END,
          type = ?, scope = ?, expense_group = ?, notes = ?, date = ?, account_id = ?
        WHERE id = ?`,
      [amount, type, scope, category, type, scope, normalizeExpenseGroup(type, expense_group, scope), notes, date, account_id, id]),
    ],
    after: (claim) => [entry, { table: 'current_money', where: `record.id IN (${idsInAuditBefore('current_money')})`, params: [claim] }],
  });
  return toWriteResult(result);
}

export async function deleteTransaction(id) {
  return bulkDeleteTransactions([id]);
}

export async function bulkDeleteTransactions(ids = []) {
  if (!ids.length) return { changes: 0 };
  const requestedIds = 'SELECT value FROM json_each(?)';
  const params = [JSON.stringify(ids)];
  const affected = `SELECT account_id FROM transactions WHERE id IN (${requestedIds}) AND account_id IS NOT NULL`;
  const [, result] = await runAuditOperation(getDb(), {
    operation: 'bulk_delete',
    table: 'transactions',
    action: 'delete',
    before: [
      { table: 'transactions', where: `record.id IN (${requestedIds})`, params },
      { table: 'current_money', where: `record.id IN (${affected})`, params },
    ],
    mutations: [
      prepare(`UPDATE current_money SET amount = round(amount + (
        SELECT sum(CASE type WHEN 'expense' THEN amount ELSE -amount END)
        FROM transactions WHERE id IN (${requestedIds}) AND account_id = current_money.id
      ), 2) WHERE id IN (${affected})`, [...params, ...params]),
      prepare(`DELETE FROM transactions WHERE id IN (${requestedIds})`, params),
    ],
    after: (claim) => [{ table: 'current_money', where: `record.id IN (${idsInAuditBefore('current_money')})`, params: [claim] }],
  });
  return toWriteResult(result);
}

export async function getAllCategories() {
  return allSql('SELECT * FROM categories ORDER BY name');
}

export async function addCategory(name) {
  return insertRow('categories', { name });
}

export async function getAllCurrentMoney() {
  return allSql('SELECT * FROM current_money ORDER BY created_at DESC, id DESC');
}

export async function addCurrentMoney({ location, amount, notes }) {
  return insertRow('current_money', { location, amount, notes });
}

export async function updateCurrentMoney(id, { location, amount, notes }) {
  return updateRow('current_money', id, { location, amount, notes });
}

export async function deleteCurrentMoney(id) {
  // ON DELETE SET NULL detaches history. Undo must restore the links too.
  const [result] = await runAuditOperation(getDb(), {
    operation: 'remove_account', table: 'current_money', action: 'delete', entityId: Number(id),
    before: [
      { table: 'current_money', where: 'record.id = ?', params: [id] },
      { table: 'transactions', where: 'record.account_id = ?', params: [id] },
    ],
    mutations: [prepare('DELETE FROM current_money WHERE id = ?', [id])],
    after: (claim) => [{ table: 'transactions', where: `record.id IN (${idsInAuditBefore('transactions')})`, params: [claim] }],
  });
  return toWriteResult(result);
}

export async function getAllExpectedMoney() {
  return allSql(
    `
      SELECT
        expected_money.id,
        expected_money.source,
        expected_money.expected_date,
        expected_money.amount,
        expected_money.notes,
        expected_money.created_at,
        expected_money.series_id,
        expected_money.series_frequency,
        COALESCE(savings_plan_items.amount, 0) AS planned_save_amount
      FROM expected_money
      LEFT JOIN savings_plan_items
        ON savings_plan_items.expected_money_id = expected_money.id
      ORDER BY expected_money.expected_date ASC, expected_money.id ASC
    `
  );
}

function expectedMoneySelectors(idSql, params = []) {
  return [
    { table: 'expected_money', where: `record.id = ${idSql}`, params },
    { table: 'savings_plan_items', where: `record.expected_money_id = ${idSql}`, params },
  ];
}

function detachedExpectedSavingsSelector(claim) {
  return {
    table: 'savings_plan_items',
    where: `record.id IN (
      SELECT json_extract(item.value, '$.id')
      FROM audit_log, json_each(audit_log.before_json, '$.savings_plan_items') AS item
      WHERE audit_log.source = ?
    )`,
    params: [claim],
  };
}

function prepareExpectedSavingsUpsert(idSql, params, source, amount) {
  return prepare(`
    INSERT INTO savings_plan_items (expected_money_id, source, planned_date, amount, notes, updated_at)
    SELECT id, COALESCE(?, NULLIF(trim(source), ''), 'Expected income'),
      NULLIF(expected_date, ''), ?, NULLIF(notes, ''), CURRENT_TIMESTAMP
    FROM expected_money WHERE id = ${idSql}
    ON CONFLICT (expected_money_id) DO UPDATE SET
      source = excluded.source,
      planned_date = excluded.planned_date,
      amount = excluded.amount,
      notes = excluded.notes,
      updated_at = excluded.updated_at
  `, [source === undefined ? null : String(source || '').trim() || 'Expected income', amount, ...params]);
}

export async function addExpectedMoney({ source, expected_date, amount, planned_save_amount = 0, notes = null }) {
  // The batch prevents another insert from changing which row has the highest ID.
  const newId = '(SELECT MAX(id) FROM expected_money)';
  const plannedAmount = Number(planned_save_amount || 0);
  const mutations = [prepare(
    'INSERT INTO expected_money (source, expected_date, amount, notes) VALUES (?, ?, ?, ?)',
    [source, expected_date, amount, notes]
  )];
  if (plannedAmount > 0) {
    mutations.push(prepareExpectedSavingsUpsert(newId, [], source, plannedAmount));
  }
  const [result] = await runAuditOperation(getDb(), {
    operation: 'expected_change',
    table: 'expected_money',
    action: 'create',
    mutations,
    after: expectedMoneySelectors(newId),
  });
  return toWriteResult(result);
}

export async function addAccountSeries(table, data) {
  return insertAccountSeries(getDb(), table, data);
}

export async function updateExpectedMoney(
  id,
  { source, expected_date, amount, planned_save_amount, notes }
) {
  const fields = Object.entries({ source, expected_date, amount, notes }).filter(([, value]) => value !== undefined);
  const mutations = [];
  if (fields.length) {
    const assignments = fields.map(([column]) => `${column} = ?`);
    const values = fields.map(([, value]) => value);
    if (amount !== undefined) {
      // Legacy rows can still hold the old savings value. The linked row now owns that amount.
      assignments.push('planned_save_amount = CASE WHEN planned_save_amount > ? THEN 0 ELSE planned_save_amount END');
      values.push(amount);
    }
    mutations.push(prepare(
      `UPDATE expected_money SET ${assignments.join(', ')} WHERE id = ?`,
      [...values, id]
    ));
  }

  const plannedAmount = Number(planned_save_amount || 0);
  mutations.push(plannedAmount <= 0
    ? prepare('DELETE FROM savings_plan_items WHERE expected_money_id = ?', [id])
    : prepareExpectedSavingsUpsert('?', [id], source, plannedAmount));
  const selectors = expectedMoneySelectors('?', [id]);
  const [result] = await runAuditOperation(getDb(), {
    operation: 'expected_change',
    table: 'expected_money',
    action: 'update',
    entityId: id,
    before: selectors,
    mutations,
    after: selectors,
  });
  return fields.length ? toWriteResult(result) : { changes: 0 };
}

export async function deleteExpectedMoney(id) {
  const [result] = await runAuditOperation(getDb(), {
    operation: 'expected_change',
    table: 'expected_money',
    action: 'delete',
    entityId: id,
    before: expectedMoneySelectors('?', [id]),
    mutations: [prepare('DELETE FROM expected_money WHERE id = ?', [id])],
    after: (claim) => [detachedExpectedSavingsSelector(claim)],
  });
  return toWriteResult(result);
}

async function completeScheduledItem(table, id, { date, scope, account_id = null }) {
  const expected = table === 'expected_money';
  const dateField = expected ? 'expected_date' : 'pay_date';
  const type = expected ? 'income' : 'expense';
  const normalizedScope = normalizeScope(scope);
  const completionScope = expected ? '?' : "CASE WHEN scope = 'business' OR ? = 'business' THEN 'business' ELSE 'personal' END";
  const category = expected ? "'Income'" : "CASE WHEN completion_scope = 'business' THEN 'Business' ELSE 'Other' END";
  const expenseGroup = expected ? 'NULL' : "CASE WHEN completion_scope = 'personal' THEN expense_group ELSE NULL END";
  const before = expected
    ? expectedMoneySelectors('?', [id])
    : [{ table, where: 'record.id = ?', params: [id] }];
  const balances = balanceRows(account_id);
  const [result] = await recordEntry({
    operation: 'completion',
    guard: { where: `EXISTS (SELECT 1 FROM ${table} WHERE id = ?)`, params: [id] },
    table,
    action: 'delete',
    entityId: id,
    before: [...before, ...balances],
    mutations: [
      prepare(`
        INSERT INTO transactions (amount, category, type, expense_group, scope, notes, date, account_id)
        SELECT amount, ${category}, ?, ${expenseGroup}, completion_scope,
          CASE
            WHEN source = '' THEN COALESCE(notes, '')
            WHEN notes IS NULL OR notes = '' THEN source
            ELSE source || ' • ' || notes
          END,
          COALESCE(?, ${dateField}), ?
        FROM (SELECT *, ${completionScope} AS completion_scope FROM ${table} WHERE id = ?)
      `, [
        type,
        date || null,
        account_id,
        normalizedScope,
        id,
      ]),
      ...applyBalance(account_id),
      prepare(`DELETE FROM ${table} WHERE id = ?`, [id]),
    ],
    after: (claim) => [
      {
        table: 'transactions',
        where: `record.id = (SELECT MAX(id) FROM transactions) AND EXISTS (
          SELECT 1 FROM audit_log
          WHERE source = ? AND json_array_length(before_json, '$.${table}') = 1
        )`,
        params: [claim],
      },
      ...balances,
      ...(expected ? [detachedExpectedSavingsSelector(claim)] : []),
    ],
  });
  if (!result.meta?.changes) {
    throw new Error(expected ? 'Expected money item not found' : 'Payable item not found');
  }
  return { transactionId: result.meta.last_row_id };
}

export async function completeExpectedMoney(id, options = {}) {
  return completeScheduledItem('expected_money', Number(id), options);
}

export async function getAllPayables() {
  return allSql('SELECT * FROM payables ORDER BY pay_date ASC, id ASC');
}

export async function addPayable({ source, pay_date, amount, notes, expense_group, scope }) {
  return insertRow('payables', {
    source, pay_date, amount, notes, scope: scope ?? 'personal',
    expense_group: scope === 'business' ? 'usual' : expense_group ?? 'usual',
  });
}

export async function updatePayable(id, { source, pay_date, amount, notes, expense_group, scope }) {
  const entries = Object.entries({ source, pay_date, amount, notes, scope: scope ?? undefined })
    .filter(([, value]) => value !== undefined);
  const assignments = entries.map(([column]) => `${column} = ?`);
  const values = entries.map(([, value]) => value);
  if (scope != null || expense_group != null) {
    assignments.push("expense_group = CASE WHEN COALESCE(?, scope) = 'business' THEN 'usual' ELSE COALESCE(?, expense_group) END");
    values.push(scope ?? null, expense_group ?? null);
  }
  if (!assignments.length) return { changes: 0 };
  return recordUpdate('payables', id, prepare(`UPDATE payables SET ${assignments.join(', ')} WHERE id = ?`, [...values, id]));
}

export async function deletePayable(id) {
  return deleteRow('payables', id);
}

export async function completePayable(id, options = {}) {
  return completeScheduledItem('payables', Number(id), options);
}

export async function getAllRecurring() {
  return allSql('SELECT * FROM recurring ORDER BY type, target, id');
}

function normalizeLastPaidDate(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (!isValidDateOnly(value) || value > getTodayBeirut()) {
    throw new Error('Last paid date must be a valid date on or before today');
  }
  return value;
}

export async function addRecurring({ target, type, amount, last_paid_date }) {
  return insertRow('recurring', { target, type, amount, last_paid_date: normalizeLastPaidDate(last_paid_date) });
}

export async function updateRecurring(id, { target, type, amount, last_paid_date }) {
  return updateRow('recurring', id, { target, type, amount, last_paid_date: normalizeLastPaidDate(last_paid_date) });
}

export async function deleteRecurring(id) {
  return deleteRow('recurring', id);
}

export async function getAllProjects() {
  return allSql('SELECT * FROM projects ORDER BY sort_order ASC, created_at DESC, id DESC');
}

export async function addProject({ description, estimated_amount, target_date }) {
  const firstProject = await firstSql('SELECT MIN(sort_order) AS sort_order FROM projects');
  const sortOrder = Number(firstProject?.sort_order ?? 0) - 1;

  return insertRow('projects', {
    description: String(description || '').trim(),
    estimated_amount: Number(estimated_amount),
    target_date: target_date ? String(target_date) : null,
    sort_order: sortOrder,
  });
}

export async function updateProject(id, { description, estimated_amount, target_date }) {
  return updateRow('projects', id, {
    description: String(description || '').trim(),
    estimated_amount: Number(estimated_amount),
    target_date: target_date ? String(target_date) : null,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function deleteProject(id) {
  return deleteRow('projects', id);
}

export async function shiftProject(id, direction) {
  id = Number(id);
  const neighbor = direction === 'up' ? 'lag' : direction === 'down' ? 'lead' : null;
  if (!neighbor) {
    if (!await getRowById('projects', id)) throw new Error('Project not found');
    return { changes: 0 };
  }

  const plannedMoves = `
    WITH ranked AS (
      SELECT id, sort_order, ${neighbor}(id) OVER ordering AS adjacent_id,
        ${neighbor}(sort_order) OVER ordering AS adjacent_order
      FROM projects WINDOW ordering AS (ORDER BY sort_order ASC, created_at DESC, id DESC)
    ), pair AS (
      SELECT * FROM ranked WHERE id = ? AND adjacent_id IS NOT NULL
    )
    SELECT id, adjacent_order AS next_order FROM pair
    UNION ALL SELECT adjacent_id, sort_order FROM pair
  `;
  const [result] = await runAuditOperation(getDb(), {
    operation: 'reorder', table: 'projects', action: 'update', entityId: id,
    before: [{ table: 'projects', where: `record.id IN (SELECT id FROM (${plannedMoves}))`, params: [id] }],
    mutations: [prepare(`
      WITH moves AS MATERIALIZED (${plannedMoves})
      UPDATE projects SET sort_order = moves.next_order, updated_at = CURRENT_TIMESTAMP
      FROM moves WHERE projects.id = moves.id
    `, [id])],
    after: (claim) => [{ table: 'projects', where: `record.id IN (${idsInAuditBefore('projects')})`, params: [claim] }],
  });
  if (!result.meta?.changes && !await getRowById('projects', id)) throw new Error('Project not found');
  return { changes: result.meta?.changes || 0 };
}

export async function markRecurringPaid(id, paid = true) {
  const item = await getRowById('recurring', id);
  if (!item) return null;
  const paidDate = paid ? getTodayBeirut() : null;
  // Repeated toggles/retries must not advance another month or duplicate updates.
  if (item.last_paid_date !== paidDate) {
    await updateRow('recurring', id, { last_paid_date: paidDate });
  }
  return getRowById('recurring', id);
}

export async function shiftDatedAccountItem(kind, id, direction) {
  const config = orderedAccountConfig[kind];
  if (!config) {
    throw new Error('Unsupported account list');
  }

  const step = direction === 'earlier' || direction === 'up'
    ? -1
    : direction === 'later' || direction === 'down' ? 1 : 0;

  if (!step) throw new Error('Unsupported direction');

  if (config.valueType === 'timestamp') {
    // Rank and swap inside the batch. Assign distinct timestamps in the new order.
    const plannedMoves = `
      WITH ranked AS MATERIALIZED (
        SELECT id, created_at, row_number() OVER ordering AS position,
          first_value(created_at) OVER ordering AS newest
        FROM current_money WINDOW ordering AS (ORDER BY ${config.orderBy})
      ), moved AS (
        SELECT original.position, adjacent.position AS target
        FROM ranked AS original
        JOIN ranked AS adjacent ON adjacent.position = original.position + ?
        WHERE original.id = ?
      ), reordered AS (
        SELECT ranked.id, ranked.created_at,
          ranked.position IN (moved.position, moved.target) AS swapped,
          datetime(ranked.newest, printf('%+d seconds', 1 - CASE ranked.position
            WHEN moved.position THEN moved.target
            WHEN moved.target THEN moved.position
            ELSE ranked.position
          END)) AS next_timestamp
        FROM ranked CROSS JOIN moved
      )
      SELECT id, next_timestamp FROM reordered WHERE swapped OR created_at IS NOT next_timestamp
    `;
    const params = [step, id];
    const [result] = await runAuditOperation(getDb(), {
      operation: 'reorder', table: config.table, action: 'update', entityId: id,
      before: [{ table: config.table, where: `record.id IN (SELECT id FROM (${plannedMoves}))`, params }],
      mutations: [prepare(`
        WITH changes AS MATERIALIZED (${plannedMoves})
        UPDATE current_money SET created_at = changes.next_timestamp
        FROM changes WHERE current_money.id = changes.id
      `, params)],
      after: (claim) => [{
        table: config.table,
        where: `record.id IN (${idsInAuditBefore(config.table)})`,
        params: [claim],
      }],
    });
    if (result.meta?.changes) return { changes: 1 };
    if (!await getRowById(config.table, id)) throw new Error('Item not found');
    return { changes: 0 };
  }

  const { table, orderField, orderBy } = config;
  const neighbor = step < 0 ? 'lag' : 'lead';
  const shiftDate = prepare(`
    WITH dated AS MATERIALIZED (
      SELECT id, date(COALESCE(${neighbor}(${orderField}) OVER (ORDER BY ${orderBy}), ${orderField}), ?) AS next_date
      FROM ${table}
    )
    UPDATE ${table} SET ${orderField} = dated.next_date
    FROM dated WHERE ${table}.id = dated.id AND dated.id = ?
  `, [step < 0 ? '-1 day' : '+1 day', id]);
  const rows = [{ table, where: 'record.id = ?', params: [id] }];
  if (kind === 'expectedMoney') {
    rows.push({ table: 'savings_plan_items', where: 'record.expected_money_id = ?', params: [id] });
  }
  const [result] = await runAuditOperation(getDb(), {
    operation: 'reorder', table, action: 'update', entityId: id,
    before: rows,
    mutations: (claim) => {
      if (kind !== 'expectedMoney') return [shiftDate];
      return [shiftDate, prepare(`
        UPDATE savings_plan_items SET planned_date = expected_money.expected_date, updated_at = CURRENT_TIMESTAMP
        FROM expected_money
        WHERE savings_plan_items.expected_money_id = expected_money.id
          AND expected_money.id = ?
          AND savings_plan_items.planned_date = (
            SELECT json_extract(before_json, '$.expected_money[0].expected_date') FROM audit_log WHERE source = ?
          )
      `, [id, claim])];
    },
    after: rows,
  });
  if (!result.meta?.changes) throw new Error('Item not found');
  return toWriteResult(result);
}

export async function getMetals() {
  return firstSql('SELECT * FROM metals WHERE id = 1');
}

export async function updateMetals({ gold_24k_grams, gold_21k_grams, silver_kg }) {
  return updateRow('metals', 1, {
    gold_24k_grams,
    gold_21k_grams,
    silver_kg,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function getLongTermSavings() {
  const savings = await firstSql('SELECT * FROM long_term_savings WHERE id = 1');
  if (!savings) return null;

  const locations = parseJsonColumn(savings.cash_savings_locations);
  return {
    ...savings,
    cash_savings_locations: locations ?? (savings.cash_savings_amount > 0
      ? [{ location: 'Unassigned', amount: savings.cash_savings_amount }]
      : []),
  };
}

export async function updateLongTermSavings({ aub_pension_amount, cash_savings_amount, cash_savings_locations }) {
  return updateRow('long_term_savings', 1, {
    aub_pension_amount,
    cash_savings_amount,
    cash_savings_locations: cash_savings_amount === undefined
      ? undefined
      : JSON.stringify(cash_savings_locations) ?? null,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function getSavingsPlan() {
  const items = await allSql(
    `
      SELECT
        savings_plan_items.id,
        savings_plan_items.expected_money_id,
        savings_plan_items.source,
        savings_plan_items.planned_date,
        savings_plan_items.amount,
        savings_plan_items.notes,
        savings_plan_items.created_at,
        savings_plan_items.updated_at,
        expected_money.amount AS expected_amount
      FROM savings_plan_items
      LEFT JOIN expected_money
        ON expected_money.id = savings_plan_items.expected_money_id
      ORDER BY
        CASE WHEN savings_plan_items.planned_date IS NULL THEN 1 ELSE 0 END,
        savings_plan_items.planned_date ASC,
        savings_plan_items.id ASC
    `
  );
  const planned = items.reduce((total, item) => total + (item.amount || 0), 0);

  return {
    items,
    summary: {
      planned,
      item_count: items.length,
    },
  };
}

export async function addSavingsPlanItem({ source, planned_date, amount, notes }) {
  return insertRow('savings_plan_items', {
    expected_money_id: null,
    source,
    planned_date: planned_date || null,
    amount,
    notes: notes || null,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function updateSavingsPlanItem(id, { source, planned_date, amount, notes }) {
  return updateRow('savings_plan_items', Number(id), {
    source,
    planned_date: planned_date || null,
    amount,
    notes: notes || null,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function deleteSavingsPlanItem(id) {
  return deleteRow('savings_plan_items', Number(id));
}

export async function updateMetalPrices({
  gold_24k_price_per_gram,
  gold_21k_price_per_gram,
  silver_price_per_kg,
  fromApi = false,
}) {
  const now = await getCurrentTimestamp();
  return updateRow('metals', 1, {
    gold_24k_price_per_gram,
    gold_21k_price_per_gram,
    silver_price_per_kg,
    prices_fetched_at: fromApi ? now : null,
    updated_at: now,
  });
}

export async function getPrayers() {
  return firstSql('SELECT * FROM prayers WHERE id = 1');
}

export async function updatePrayer(prayer, delta) {
  const validPrayers = ['soboh', 'dohor', 'aaser', 'maghreb', 'ishaa', 'ayaat', 'fasting'];
  if (!validPrayers.includes(prayer)) {
    throw new Error('Invalid prayer name');
  }

  return recordUpdate('prayers', 1, prepare(
    `
      UPDATE prayers
      SET ${prayer} = MAX(0, ${prayer} + ?), updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
    `,
    [delta]
  ));
}

export async function setPrayers(prayers) {
  return updateRow('prayers', 1, {
    soboh: prayers.soboh,
    dohor: prayers.dohor,
    aaser: prayers.aaser,
    maghreb: prayers.maghreb,
    ishaa: prayers.ishaa,
    ayaat: prayers.ayaat,
    fasting: prayers.fasting || 0,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function getAllGymPayments() {
  return allSql('SELECT * FROM gym_payments ORDER BY date DESC, id DESC');
}

export async function addGymPayment({ date, sessions, notes }) {
  return insertRow('gym_payments', { date, sessions, notes });
}

export async function deleteGymPayment(id) {
  return deleteRow('gym_payments', id);
}

export async function getAllGymSessions() {
  return allSql('SELECT * FROM gym_sessions ORDER BY date DESC, id DESC');
}

export async function addGymSession({ date, notes }) {
  return insertRow('gym_sessions', { date, notes });
}

export async function deleteGymSession(id) {
  return deleteRow('gym_sessions', id);
}

export async function getAllReminders() {
  return allSql('SELECT * FROM reminders ORDER BY is_active DESC, next_due_at ASC, id ASC');
}

export async function addReminder({ title, interval_hours }) {
  const intervalHours = Number(interval_hours);
  const now = Date.now();
  const nextDueAt = new Date(now + intervalHours * 60 * 60 * 1000).toISOString();
  return insertRow('reminders', {
    title,
    interval_hours: intervalHours,
    next_due_at: nextDueAt,
    is_active: 1,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function updateReminder(
  id,
  { title, interval_hours, is_active, recalculate_from_now = false }
) {
  const reminder = await getRowById('reminders', id);
  if (!reminder) {
    throw new Error('Reminder not found');
  }

  const intervalHours =
    interval_hours === undefined ? reminder.interval_hours : Number(interval_hours);
  const activeValue =
    is_active === undefined
      ? reminder.is_active
      : is_active === true || is_active === 1 || is_active === '1'
        ? 1
        : 0;

  return updateRow('reminders', id, {
    title: title ?? reminder.title,
    interval_hours: intervalHours,
    is_active: activeValue,
    next_due_at: recalculate_from_now
      ? new Date(Date.now() + intervalHours * 60 * 60 * 1000).toISOString()
      : reminder.next_due_at,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function markReminderDone(id, dueAt) {
  const reminder = await getRowById('reminders', id);
  if (!reminder) {
    throw new Error('Reminder not found');
  }

  const nowIso = new Date().toISOString();
  const nextDueAt = new Date(Date.now() + reminder.interval_hours * 60 * 60 * 1000).toISOString();

  if (dueAt != null) {
    return recordUpdate('reminders', id, prepare(`
      UPDATE reminders SET last_done_at = ?, next_due_at = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND is_active = 1 AND next_due_at = ? AND julianday(next_due_at) <= julianday(?)
    `, [nowIso, nextDueAt, id, dueAt, nowIso]));
  }
  return updateRow('reminders', id, {
    last_done_at: nowIso,
    next_due_at: nextDueAt,
    is_active: 1,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function snoozeReminder(id, dueAt, minutes) {
  const now = Date.now();
  return recordUpdate('reminders', id, prepare(`
    UPDATE reminders SET next_due_at = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND is_active = 1 AND next_due_at = ? AND julianday(next_due_at) <= julianday(?)
  `, [new Date(now + minutes * 60000).toISOString(), id, dueAt, new Date(now).toISOString()]));
}

export async function pauseReminder(id) {
  return updateRow('reminders', id, {
    is_active: 0,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function resumeReminder(id) {
  return updateRow('reminders', id, {
    is_active: 1,
    updated_at: await getCurrentTimestamp(),
  });
}

export async function deleteReminder(id) {
  return deleteRow('reminders', id);
}

export async function getRecentAuditEntries(limit = 20, beforeId = null) {
  const entries = await allSql(
    `
      SELECT *
      FROM audit_log
      ${beforeId === null ? '' : 'WHERE id < ?'}
      ORDER BY id DESC
      LIMIT ?
    `,
    beforeId === null ? [limit] : [beforeId, limit]
  );

  return entries.map((entry) => {
    const undone = entry.source.startsWith(UNDONE_ACCOUNT_SERIES_PREFIX);
    if (!undone && entry.source !== ACCOUNT_SERIES_SOURCE) {
      return { ...entry, ...describeAuditOperation(entry) };
    }

    const after = parseJsonColumn(entry.after_json);
    const items = after?.items ?? [];
    const isExpected = entry.table_name === 'expected_money';
    const dateField = isExpected ? 'expected_date' : 'pay_date';
    const changes = items.flatMap(({ id, date, savings_id }) => {
      const { source, amount, notes, planned_save_amount, expense_group, scope } = after;
      const paymentFields = { id, source, amount, notes, [dateField]: date };
      if (!isExpected) {
        paymentFields.scope = scope ?? 'personal';
        if (paymentFields.scope === 'personal') paymentFields.expense_group = expense_group ?? 'usual';
      }
      const payment = { table_name: entry.table_name, before: null, after: paymentFields };
      if (!savings_id) return [payment];
      const savings = { id: savings_id, source, amount: planned_save_amount, notes, planned_date: date, expected_money_id: id };
      return [payment, { table_name: 'savings_plan_items', before: null, after: savings }];
    });
    return {
      ...entry,
      before: null,
      after,
      series_count: items.length,
      changes,
      undone,
      undoable: !undone && items.length > 0,
    };
  });
}

export async function undoAuditEntry(auditId) {
  const entry = await firstSql('SELECT * FROM audit_log WHERE id = ?', [auditId]);
  if (!entry) {
    return { conflict: 'This history entry is no longer available. Reload recent changes.' };
  }

  if (entry.source.startsWith(UNDONE_ACCOUNT_SERIES_PREFIX)) return { changes: 0 };
  if (entry.source === ACCOUNT_SERIES_SOURCE) return undoAccountSeries(getDb(), entry);
  return undoAuditOperation(getDb(), entry);
}

export async function getDatabaseBackup() {
  const tableNames = [
    'transactions',
    'categories',
    'budgets',
    'current_money',
    'projects',
    'expected_money',
    'payables',
    'recurring',
    'metals',
    'long_term_savings',
    'savings_plan',
    'savings_plan_items',
    'prayers',
    'gym_payments',
    'gym_sessions',
    'reminders',
    'audit_log',
  ];

  const tables = {};
  for (const tableName of tableNames) {
    tables[tableName] = await allSql(`SELECT * FROM ${tableName} ORDER BY id ASC`);
  }

  return {
    format: 'belowyourmeans.d1.json',
    exportedAt: new Date().toISOString(),
    tables,
  };
}
