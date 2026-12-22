import { runAuditOperation } from './audit-operation.js';

function previousRows(table) {
  return `json_each((SELECT before_json FROM audit_log WHERE source = ?), '$.${table}')`;
}

function capturedMembers(table) {
  return `EXISTS (SELECT 1 FROM ${previousRows(table)})`;
}

function updateDetails(db, plan, claim) {
  const { table, dateField, dates } = plan;
  const assignments = ['source = ?', 'amount = ?', 'notes = ?'];
  const details = [plan.source, plan.amount, plan.notes];
  if (table === 'expected_money') {
    assignments.push('planned_save_amount = CASE WHEN planned_save_amount > ? THEN 0 ELSE planned_save_amount END');
    details.push(plan.amount);
  } else {
    assignments.push('scope = ?', 'expense_group = ?');
    details.push(plan.scope, plan.expenseGroup);
  }

  if (!dates) {
    return db.prepare(`
      UPDATE ${table} SET ${assignments.join(', ')} WHERE id IN (
        SELECT json_extract(value, '$.id') FROM ${previousRows(table)}
      )
    `).bind(...details, claim);
  }

  return db.prepare(`
    WITH previous AS (
      SELECT json_extract(value, '$.id') AS id,
        ROW_NUMBER() OVER (ORDER BY json_extract(value, '$.${dateField}'), json_extract(value, '$.id')) - 1 AS position
      FROM ${previousRows(table)}
    )
    UPDATE ${table} SET ${assignments.join(', ')}, ${dateField} = next.value, series_frequency = ?
    FROM previous JOIN json_each(?) AS next ON next.key = previous.position
    WHERE ${table}.id = previous.id
  `).bind(claim, ...details, plan.frequency, JSON.stringify(dates));
}

function resizeSeries(db, plan, claim, seriesId) {
  const { table, dateField, dates } = plan;
  const expected = table === 'expected_money';
  const removedIds = `
    SELECT json_extract(value, '$.id') FROM ${previousRows(table)}
    ORDER BY json_extract(value, '$.${dateField}'), json_extract(value, '$.id')
    LIMIT -1 OFFSET ?
  `;
  const changes = [];
  if (expected) {
    changes.push(db.prepare(`
      DELETE FROM savings_plan_items WHERE expected_money_id IN (${removedIds})
    `).bind(claim, dates.length));
  }
  changes.push(db.prepare(`DELETE FROM ${table} WHERE id IN (${removedIds})`).bind(claim, dates.length));

  const newColumns = ['source', dateField, 'amount', 'notes', 'series_id', 'series_frequency'];
  const newValues = ['?', 'value', '?', '?', '?', '?'];
  const details = [plan.source, plan.amount, plan.notes, seriesId, plan.frequency];
  if (!expected) {
    newColumns.push('scope', 'expense_group');
    newValues.push('?', '?');
    details.push(plan.scope, plan.expenseGroup);
  }
  changes.push(db.prepare(`
    INSERT INTO ${table} (${newColumns.join(', ')})
    SELECT ${newValues.join(', ')} FROM json_each(?)
    WHERE key >= (
      SELECT NULLIF(json_array_length(before_json, '$.${table}'), 0)
      FROM audit_log WHERE source = ?
    )
    ORDER BY key
  `).bind(...details, JSON.stringify(dates), claim));
  return changes;
}

function updateLinkedSavings(db, seriesId, claim, amount) {
  if (!amount) {
    return db.prepare(`
      DELETE FROM savings_plan_items WHERE expected_money_id IN (
        SELECT id FROM expected_money WHERE series_id = ?
      ) AND ${capturedMembers('expected_money')}
    `).bind(seriesId, claim);
  }
  // Keep a custom savings date. Move a date that followed the old expected date.
  return db.prepare(`
    INSERT INTO savings_plan_items (expected_money_id, source, planned_date, amount, notes, updated_at)
    SELECT payment.id, payment.source,
      CASE WHEN savings.id IS NOT NULL AND savings.planned_date IS NOT json_extract(previous.value, '$.expected_date')
        THEN savings.planned_date ELSE payment.expected_date END,
      ?, payment.notes, CURRENT_TIMESTAMP
    FROM expected_money AS payment
    LEFT JOIN savings_plan_items AS savings ON savings.expected_money_id = payment.id
    LEFT JOIN ${previousRows('expected_money')} AS previous ON json_extract(previous.value, '$.id') = payment.id
    WHERE payment.series_id = ? AND ${capturedMembers('expected_money')}
    ON CONFLICT (expected_money_id) DO UPDATE SET
      source = excluded.source,
      planned_date = excluded.planned_date,
      amount = excluded.amount,
      notes = excluded.notes,
      updated_at = excluded.updated_at
    WHERE savings_plan_items.source IS NOT excluded.source
      OR savings_plan_items.planned_date IS NOT excluded.planned_date
      OR savings_plan_items.amount IS NOT excluded.amount
      OR savings_plan_items.notes IS NOT excluded.notes
  `).bind(amount, claim, seriesId, claim);
}

export async function updateAccountSeries(db, seriesId, plan, expectedIds) {
  const { table, dates } = plan;
  if (table !== 'expected_money' && table !== 'payables') throw new Error('Invalid series table');
  const expected = table === 'expected_money';
  const selectors = [{ table, where: 'record.series_id = ?', params: [seriesId] }];
  if (expected) {
    selectors.push({
      table: 'savings_plan_items',
      where: 'record.expected_money_id IN (SELECT id FROM expected_money WHERE series_id = ?)',
      params: [seriesId],
    });
  }
  const requestedIds = expectedIds ? JSON.stringify([...expectedIds].sort((left, right) => left - right)) : null;
  const guard = requestedIds === null ? undefined : {
    where: `(
      SELECT json_group_array(id) FROM (SELECT id FROM ${table} WHERE series_id = ? ORDER BY id)
    ) = ?`,
    params: [seriesId, requestedIds],
  };
  const [initial] = await runAuditOperation(db, {
    operation: 'series_edit',
    table,
    action: 'update',
    before: selectors,
    guard,
    mutations: (claim) => [
      db.prepare(`SELECT id FROM ${table} WHERE series_id = ? ORDER BY id`).bind(seriesId),
      updateDetails(db, plan, claim),
      ...(dates ? resizeSeries(db, plan, claim, seriesId) : []),
      ...(expected ? [updateLinkedSavings(db, seriesId, claim, plan.plannedSaveAmount)] : []),
    ],
    after: (claim) => selectors.map(({ where, params, ...selector }) => ({
      ...selector,
      where: `${where} AND ${capturedMembers(table)}`,
      params: [...params, claim],
    })),
  });
  const liveIds = initial.results.map(({ id }) => id);
  if (requestedIds !== null && JSON.stringify(liveIds) !== requestedIds) {
    return { conflict: 'The scheduled items changed. Reload the series before trying again.' };
  }
  const beforeCount = liveIds.length;
  if (!beforeCount) return null;
  const afterCount = dates?.length ?? beforeCount;
  return {
    updatedCount: Math.min(beforeCount, afterCount),
    createdCount: Math.max(0, afterCount - beforeCount),
    removedCount: Math.max(0, beforeCount - afterCount),
  };
}
