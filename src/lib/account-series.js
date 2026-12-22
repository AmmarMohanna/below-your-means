import { buildMonthlyDates, buildRepeatDates } from './monthly-series.js';
import { EXPENSE_GROUPS } from './transaction-entry.js';

const TABLES = {
  expectedMoney: { table: 'expected_money', dateField: 'expected_date' },
  payables: { table: 'payables', dateField: 'pay_date' },
};

function nonnegativeAmount(value) {
  const numeric = typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()));
  const amount = numeric ? Number(value) : NaN;
  return Number.isFinite(amount) && amount >= 0 && amount <= Number.MAX_SAFE_INTEGER / 100 ? amount : null;
}

export function validateExpectedPlan(data) {
  const amount = nonnegativeAmount(data.amount);
  const plannedSaveAmount = data.planned_save_amount === '' || data.planned_save_amount === null || data.planned_save_amount === undefined
    ? 0 : nonnegativeAmount(data.planned_save_amount);
  if (amount === null || plannedSaveAmount === null || plannedSaveAmount > amount) return null;
  return { ...data, amount, planned_save_amount: plannedSaveAmount };
}

export function hasRepeatSchedule({ repeat, monthly_repeat }) {
  return repeat != null || monthly_repeat != null;
}

export function isValidPayableExpenseGroup(group) {
  return group == null || EXPENSE_GROUPS.includes(group);
}

export function isValidPayableScope(scope) {
  return scope == null || scope === 'personal' || scope === 'business';
}

export function buildAccountSeriesPlan(table, data, { keepDates = false } = {}) {
  const config = TABLES[table];
  if (!config) throw new Error('Repeat is available for Expected income and Payables only.');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Enter valid payment details.');
  const { repeat, monthly_repeat } = data;
  if (repeat != null && monthly_repeat != null) throw new Error('Choose one repeat schedule.');
  if (typeof data.source !== 'string' || !data.source.trim() || data.source.length > 500) throw new Error('Enter a payment source of up to 500 characters.');
  if (data.notes !== undefined && data.notes !== null && (typeof data.notes !== 'string' || data.notes.length > 2000)) throw new Error('Notes must be text of up to 2000 characters.');
  const amount = nonnegativeAmount(data.amount);
  if (amount === null) throw new Error('Enter a valid nonnegative amount.');
  const expectedPlan = table === 'expectedMoney' ? validateExpectedPlan(data) : null;
  if (table === 'expectedMoney' && !expectedPlan) throw new Error('Planned savings must be between zero and the expected amount.');
  if (table === 'payables' && !isValidPayableExpenseGroup(data.expense_group)) {
    throw new Error('Choose Usual, Luxury, or Charity.');
  }
  if (table === 'payables' && !isValidPayableScope(data.scope)) {
    throw new Error('Choose Personal or Business.');
  }
  const scope = table === 'payables' ? data.scope ?? 'personal' : null;
  const startDate = data[config.dateField];
  let dates = null;
  if (!keepDates || hasRepeatSchedule(data)) {
    dates = repeat == null ? buildMonthlyDates(startDate, monthly_repeat) : buildRepeatDates(startDate, repeat);
  }
  return {
    ...config,
    source: data.source.trim(),
    amount,
    notes: data.notes || null,
    plannedSaveAmount: expectedPlan?.planned_save_amount || 0,
    scope,
    expenseGroup: scope ? (scope === 'business' ? 'usual' : data.expense_group ?? 'usual') : null,
    frequency: repeat?.frequency ?? 'monthly',
    dates,
  };
}

// Keep these audit markers so existing schedules remain undoable.
export const ACCOUNT_SERIES_SOURCE = 'monthly_series';
export const UNDONE_ACCOUNT_SERIES_PREFIX = 'undone_monthly_series:';

function auditStatement(db, plan, seriesId) {
  const isExpected = plan.table === 'expected_money';
  const savingsJoin = isExpected ? 'LEFT JOIN savings_plan_items AS savings ON savings.expected_money_id = payment.id' : '';
  const savingsId = isExpected ? 'savings.id' : 'NULL';
  // Keep the precise numeric text so SQLite's default JSON rounding cannot cause a conflict.
  return db.prepare(`
    INSERT INTO audit_log (table_name, entity_id, action, after_json, source)
    SELECT ?, MIN(payment.id), 'create',
      json_object('source', ?, 'amount', json(printf('%!.26g', CAST(? AS REAL))), 'notes', ?,
        'planned_save_amount', json(printf('%!.26g', CAST(? AS REAL))), 'frequency', ?, 'expense_group', ?, 'scope', ?, 'series_id', ?,
        'items', json_group_array(json_object(
          'id', payment.id, 'date', payment.${plan.dateField}, 'savings_id', ${savingsId}
        ))),
      ?
    FROM ${plan.table} AS payment
    ${savingsJoin}
    WHERE payment.series_id = ?
  `).bind(plan.table, plan.source, plan.amount, plan.notes, plan.plannedSaveAmount,
    plan.frequency, plan.expenseGroup, plan.scope, seriesId, ACCOUNT_SERIES_SOURCE, seriesId);
}

// The series ID links payment rows, planned savings and history in one batch.
export async function insertAccountSeries(db, table, data) {
  const plan = buildAccountSeriesPlan(table, data);
  const seriesId = crypto.randomUUID();
  const count = plan.dates.length;
  const payableColumns = plan.scope ? ', expense_group, scope' : '';
  const payablePlaceholders = plan.scope ? ', ?, ?' : '';
  const values = [plan.source, plan.amount, plan.notes, seriesId, plan.frequency];
  if (plan.scope) values.push(plan.expenseGroup, plan.scope);
  const statements = [
    db.prepare(`
      INSERT INTO ${plan.table} (source, ${plan.dateField}, amount, notes, series_id, series_frequency${payableColumns})
      SELECT ?, value, ?, ?, ?, ?${payablePlaceholders} FROM json_each(?) ORDER BY key
      RETURNING id
    `).bind(...values, JSON.stringify(plan.dates)),
  ];
  if (table === 'expectedMoney' && plan.plannedSaveAmount > 0) {
    statements.push(
      db.prepare(`
        INSERT INTO savings_plan_items (expected_money_id, source, planned_date, amount, notes, updated_at)
        SELECT id, source, expected_date, ?, notes, CURRENT_TIMESTAMP
        FROM expected_money WHERE series_id = ?
      `).bind(plan.plannedSaveAmount, seriesId),
    );
  }
  statements.push(auditStatement(db, plan, seriesId));
  const results = await db.batch(statements);
  const ids = results?.[0]?.results?.map((row) => row.id);
  if (!Array.isArray(results) || results.some((result) => result.success === false) || ids?.length !== count || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new Error('The schedule save could not be confirmed.');
  }
  return { lastInsertRowid: Math.min(...ids), createdCount: count };
}

export async function undoAccountSeries(db, entry) {
  const config = Object.values(TABLES).find(({ table }) => table === entry.table_name);
  if (!config) throw new Error('Invalid series table');

  const isExpected = entry.table_name === 'expected_money';
  const savingsJoin = isExpected ? 'LEFT JOIN savings_plan_items AS savings ON savings.expected_money_id = payment.id' : '';
  const savingsChanged = isExpected ? `
    OR savings.id IS NOT json_extract(item.value, '$.savings_id')
    OR (savings.id IS NOT NULL AND (
      printf('%!.26g', savings.amount) IS NOT (audit_log.after_json -> '$.planned_save_amount')
      OR savings.source IS NOT payment.source
      OR savings.planned_date IS NOT payment.${config.dateField}
      OR savings.notes IS NOT payment.notes
    ))
  ` : '';
  const groupChanged = isExpected ? '' : `
    OR payment.expense_group IS NOT COALESCE(json_extract(audit_log.after_json, '$.expense_group'), 'usual')
    OR payment.scope IS NOT COALESCE(json_extract(audit_log.after_json, '$.scope'), 'personal')
  `;
  const seriesId = "COALESCE(json_extract(audit_log.after_json, '$.series_id'), 'legacy:' || audit_log.id)";
  const undoSource = `${UNDONE_ACCOUNT_SERIES_PREFIX}${crypto.randomUUID()}`;

  // The batch claims the undo only if every occurrence and linked savings row still match.
  // A unique claim keeps retries from deleting rows after an earlier undo.
  const statements = [db.prepare(`
    UPDATE audit_log SET source = ?
    WHERE id = ? AND source = ?
      AND json_array_length(after_json, '$.items') > 0
      AND (SELECT COUNT(*) FROM ${config.table} WHERE series_id = ${seriesId}) = json_array_length(after_json, '$.items')
      AND NOT EXISTS (
        SELECT 1 FROM json_each(audit_log.after_json, '$.items') AS item
        LEFT JOIN ${config.table} AS payment ON payment.id = json_extract(item.value, '$.id')
        ${savingsJoin}
        WHERE payment.id IS NULL
          OR payment.series_id IS NOT ${seriesId}
          OR payment.series_frequency IS NOT COALESCE(json_extract(audit_log.after_json, '$.frequency'), 'monthly')
          OR payment.${config.dateField} IS NOT json_extract(item.value, '$.date')
          OR payment.source IS NOT json_extract(audit_log.after_json, '$.source')
          OR printf('%!.26g', payment.amount) IS NOT (audit_log.after_json -> '$.amount')
          OR payment.notes IS NOT json_extract(audit_log.after_json, '$.notes')
          ${savingsChanged}
          ${groupChanged}
      )
  `).bind(undoSource, entry.id, ACCOUNT_SERIES_SOURCE)];

  const claimedItems = `
    FROM audit_log, json_each(audit_log.after_json, '$.items') AS item
    WHERE audit_log.id = ? AND audit_log.source = ?
  `;
  if (isExpected) {
    statements.push(db.prepare(`
      DELETE FROM savings_plan_items WHERE id IN (
        SELECT json_extract(item.value, '$.savings_id') ${claimedItems}
      )
    `).bind(entry.id, undoSource));
  }
  statements.push(db.prepare(`
    DELETE FROM ${config.table} WHERE id IN (
      SELECT json_extract(item.value, '$.id') ${claimedItems}
    )
  `).bind(entry.id, undoSource));

  const results = await db.batch(statements);
  if (results[0].meta.changes) return { changes: results.at(-1).meta.changes };

  const latest = await db.prepare('SELECT source FROM audit_log WHERE id = ?').bind(entry.id).first();
  if (latest?.source.startsWith(UNDONE_ACCOUNT_SERIES_PREFIX)) return { changes: 0 };
  return { conflict: 'One or more items in this series changed. Review the items in Money.' };
}

function response(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function createAccountsPost({ isAuthenticated, addAccountSeries, addCurrentMoney, addExpectedMoney, addPayable, addRecurring, addProject }) {
  const addOne = { currentMoney: addCurrentMoney, expectedMoney: addExpectedMoney, payables: addPayable, recurring: addRecurring, projects: addProject };
  return async function POST(request) {
    if (!(await isAuthenticated())) return response({ error: 'Unauthorized' }, 401);
    let body;
    try { body = await request.json(); }
    catch { return response({ error: 'Enter valid payment details.' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return response({ error: 'Enter valid payment details.' }, 400);
    const { table, ...data } = body;
    if (!Object.hasOwn(addOne, table)) return response({ error: 'Invalid table' }, 400);
    if (table === 'payables' && !isValidPayableExpenseGroup(data.expense_group)) {
      return response({ error: 'Choose Usual, Luxury, or Charity.' }, 400);
    }
    if (table === 'payables' && !isValidPayableScope(data.scope)) {
      return response({ error: 'Choose Personal or Business.' }, 400);
    }
    const repeating = hasRepeatSchedule(data);
    if (repeating) {
      try { buildAccountSeriesPlan(table, data); }
      catch (error) { return response({ error: error.message }, 400); }
    }
    const normalized = table === 'expectedMoney' ? validateExpectedPlan(data) : data;
    if (!normalized) return response({ error: 'Planned savings must be between zero and the expected amount' }, 400);
    try {
      const result = repeating ? await addAccountSeries(table, normalized) : await addOne[table](normalized);
      return response({ success: true, id: result.lastInsertRowid, created_count: result.createdCount || 1 });
    } catch {
      // A lost response can follow a successful atomic commit. Do not suggest an
      // automatic retry, which could duplicate the entire schedule.
      return response({ error: 'The save could not be confirmed. Check your entries before adding them again.', uncertain: true }, 500);
    }
  };
}
