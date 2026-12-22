const OPERATION_PREFIX = 'operation:';
const UNDONE_PREFIX = 'undone:';

const auditTables = new Set([
  'transactions', 'categories', 'budgets', 'current_money', 'projects', 'expected_money',
  'payables', 'recurring', 'metals', 'long_term_savings', 'savings_plan', 'savings_plan_items',
  'prayers', 'gym_payments', 'gym_sessions', 'reminders',
]);

async function getColumns(db, table) {
  if (!auditTables.has(table)) throw new Error('Unsupported audit table');
  const result = await db.prepare(`PRAGMA table_info(${table})`).all();
  return result.results.map(({ name }) => name);
}

function snapshotSelect(selectors, columns) {
  const values = [];
  const params = [];
  for (const { table, where = '1', params: bindings = [] } of selectors) {
    const fields = columns.get(table).map((column) => {
      const value = `record.${column}`;
      // Keep REAL values precise in the snapshot, including values with more than 15 digits.
      return `'${column}', json(CASE typeof(${value})
        WHEN 'real' THEN printf('%!.26g', ${value}) ELSE json_quote(${value}) END)`;
    });
    values.push(`'${table}', json((SELECT json_group_array(json(snapshot)) FROM (
      SELECT json_object(${fields.join(', ')}) AS snapshot
      FROM ${table} AS record WHERE ${where}
      ORDER BY record.id
    )))`);
    params.push(...bindings);
  }
  return { sql: `json_object(${values.join(', ')})`, params };
}

// Snapshot and mutate in one batch so the audit always describes the committed change.
export async function runAuditOperation(db, {
  operation = 'change', table, action, entityId = null, before = [], mutations, after = [],
  guard = { where: '1', params: [] },
}) {
  const claim = `${OPERATION_PREFIX}${operation}:${crypto.randomUUID()}`;
  const afterSelectors = typeof after === 'function' ? after(claim) : after;
  const mutate = typeof mutations === 'function' ? mutations(claim) : mutations;
  const tables = [...new Set([...before, ...afterSelectors].map((selector) => selector.table))];
  const columns = new Map(await Promise.all(tables.map(async (name) => [name, await getColumns(db, name)])));
  const initial = snapshotSelect(before, columns);
  const final = snapshotSelect(afterSelectors, columns);
  const results = await db.batch([
    db.prepare(`
      INSERT INTO audit_log (table_name, entity_id, action, before_json, source)
      SELECT ?, ?, ?, ${initial.sql}, ? WHERE ${guard.where}
    `).bind(table, entityId, action, ...initial.params, claim, ...guard.params),
    ...mutate,
    db.prepare(`
      UPDATE audit_log SET (after_json, entity_id) = (
        SELECT snapshot, COALESCE(audit_log.entity_id, json_extract(snapshot, ?), json_extract(audit_log.before_json, ?))
        FROM (SELECT ${final.sql} AS snapshot)
      ) WHERE source = ?
    `).bind(`$.${table}[0].id`, `$.${table}[0].id`, ...final.params, claim),
    db.prepare(`
      DELETE FROM audit_log WHERE source = ?
        AND (before_json = after_json OR (
          NOT EXISTS (SELECT 1 FROM json_each(before_json) WHERE json_array_length(value) > 0)
          AND NOT EXISTS (SELECT 1 FROM json_each(after_json) WHERE json_array_length(value) > 0)
        ))
    `).bind(claim),
  ]);
  return results.slice(1, 1 + mutate.length);
}

function parseSnapshot(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function getSnapshots(entry) {
  const source = entry.source.startsWith(UNDONE_PREFIX) ? entry.source.slice(UNDONE_PREFIX.length) : entry.source;
  const operation = source.startsWith(OPERATION_PREFIX) ? source.split(':')[1] : null;
  const before = parseSnapshot(entry.before_json);
  const after = parseSnapshot(entry.after_json);
  return {
    operation,
    before: operation ? before ?? {} : { [entry.table_name]: before ? [before] : [] },
    after: operation ? after ?? {} : { [entry.table_name]: after ? [after] : [] },
  };
}

function canUndo(entry, { operation, before, after }, changes) {
  if (['completion', 'undo'].includes(entry.source) || !changes.length) return false;
  if (changes.some(({ table_name, before: oldRow, after: newRow }) =>
    !auditTables.has(table_name) || !Number.isSafeInteger((newRow ?? oldRow).id))) return false;
  if (operation) return true;
  const hasBefore = before[entry.table_name]?.length > 0;
  const hasAfter = after[entry.table_name]?.length > 0;
  return (entry.action === 'create' && hasAfter)
    || (entry.action === 'delete' && hasBefore)
    || (entry.action === 'update' && hasBefore && hasAfter);
}

function getChanges(before, after) {
  const changes = [];
  for (const table of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const previous = new Map((before[table] ?? []).map((row) => [row.id, row]));
    const next = new Map((after[table] ?? []).map((row) => [row.id, row]));
    for (const id of new Set([...previous.keys(), ...next.keys()])) {
      const oldRow = previous.get(id) ?? null;
      const newRow = next.get(id) ?? null;
      if (JSON.stringify(oldRow) !== JSON.stringify(newRow)) {
        changes.push({ table_name: table, before: oldRow, after: newRow });
      }
    }
  }
  return changes;
}

export function describeAuditOperation(entry) {
  const { operation, before, after } = getSnapshots(entry);
  const changes = getChanges(before, after);
  const undone = entry.source.startsWith(UNDONE_PREFIX);
  const previous = before[entry.table_name] ?? [];
  const next = after[entry.table_name] ?? [];
  const listOrder = operation === 'reorder' && ['current_money', 'projects'].includes(entry.table_name);
  return {
    before: previous.find((row) => row.id === entry.entity_id) ?? previous[0] ?? null,
    after: next.find((row) => row.id === entry.entity_id) ?? next[0] ?? null,
    undone,
    undoable: !undone && canUndo(entry, { operation, before, after }, changes),
    ...(operation && operation !== 'change' ? {
      operation,
      item_count: changes.filter((change) => change.table_name === entry.table_name).length,
      changes,
    } : {}),
    ...(listOrder ? { order_before: previous, order_after: next } : {}),
  };
}

function snapshotRows(phase, table, grouped) {
  const column = `audit_log.${phase}_json`;
  return grouped ? `json_each(${column}, '$.${table}')` : `json_each(json_array(json(${column})))`;
}

function property(alias, name) {
  return `json_extract(${alias}.value, '$.${name}')`;
}

const seriesTables = ['expected_money', 'payables'];
const seriesColumns = ['series_id', 'series_frequency'];

function seriesMembershipMatches(table) {
  const members = snapshotRows('after', table, true);
  return `NOT EXISTS (
    SELECT 1 FROM ${table} AS record
    WHERE record.series_id = (
      SELECT ${property('saved', 'series_id')} FROM ${members} AS saved LIMIT 1
    )
    AND NOT EXISTS (
      SELECT 1 FROM ${members} AS saved WHERE ${property('saved', 'id')} = record.id
    )
  )`;
}

function originalSeriesValue(table, column) {
  const value = column === 'series_id'
    ? "COALESCE(json_extract(creation.after_json, '$.series_id'), 'legacy:' || creation.id)"
    : "COALESCE(json_extract(creation.after_json, '$.frequency'), 'monthly')";
  return `(
    SELECT ${value}
    FROM audit_log AS creation,
      json_each(CASE WHEN json_valid(creation.after_json) THEN creation.after_json ELSE '{}' END, '$.items') AS item
    WHERE creation.table_name = '${table}' AND creation.source = 'monthly_series'
      AND ${property('item', 'id')} = ${property('saved', 'id')}
    ORDER BY creation.id DESC LIMIT 1
  )`;
}

function normalizedExpenseGroup(type, scope, group) {
  return `(CASE WHEN ${type} = 'expense' AND ${scope} IS NOT 'business'
    THEN COALESCE(${group}, 'usual') ELSE NULL END)`;
}

function snapshotExpenseGroup(alias) {
  return normalizedExpenseGroup(property(alias, 'type'), property(alias, 'scope'), property(alias, 'expense_group'));
}

function liveMatches(table, previous, next, columns, grouped) {
  const afterRows = snapshotRows('after', table, grouped);
  const beforeRows = snapshotRows('before', table, grouped);
  const fields = columns.filter((column) => column !== 'id' && Object.hasOwn(next[0] ?? {}, column));
  const mismatches = fields.map((column) => {
    if (grouped) return `(CASE typeof(record.${column}) WHEN 'real'
        THEN printf('%!.26g', record.${column}) IS NOT (saved.value -> '$.${column}')
        ELSE record.${column} IS NOT ${property('saved', column)} END)`;
    if (table === 'transactions' && column === 'expense_group') {
      return `${normalizedExpenseGroup('record.type', 'record.scope', 'record.expense_group')}
        IS NOT ${snapshotExpenseGroup('saved')}`;
    }
    return `record.${column} IS NOT ${property('saved', column)}`;
  });
  const conditions = [];
  if (next.length) {
    if (table === 'payables' && columns.includes('expense_group') && !fields.includes('expense_group')) {
      mismatches.push("record.expense_group IS NOT 'usual'");
    }
    if (table === 'payables' && columns.includes('scope') && !fields.includes('scope')) {
      mismatches.push("record.scope IS NOT 'personal'");
    }
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM ${afterRows} AS saved
      LEFT JOIN ${table} AS record ON record.id = ${property('saved', 'id')}
      WHERE ${['record.id IS NULL', ...mismatches].join(' OR ')}
    )`);
  }
  if (previous.length) {
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM ${beforeRows} AS saved
      JOIN ${table} AS record ON record.id = ${property('saved', 'id')}
      WHERE NOT EXISTS (SELECT 1 FROM ${afterRows} AS next WHERE ${property('next', 'id')} = record.id)
    )`);
  }
  return conditions;
}

function savingsLinksMatch({ before, after, operation }) {
  const grouped = Boolean(operation);
  const conditions = [];
  const expectedBefore = snapshotRows('before', 'expected_money', grouped);
  const expectedAfter = snapshotRows('after', 'expected_money', grouped);
  const savingsBefore = snapshotRows('before', 'savings_plan_items', grouped);
  const savingsAfter = snapshotRows('after', 'savings_plan_items', grouped);
  const unexpectedSavings = grouped ? `AND NOT EXISTS (
    SELECT 1 FROM ${savingsAfter} AS saved WHERE ${property('saved', 'id')} = savings.id
  )` : '';
  if (after.expected_money?.length) {
    const onlyRemovedParents = grouped && Object.hasOwn(after, 'savings_plan_items') ? '' : `AND NOT EXISTS (
      SELECT 1 FROM ${expectedBefore} AS saved WHERE ${property('saved', 'id')} = ${property('current', 'id')}
    )`;
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM ${expectedAfter} AS current
      JOIN savings_plan_items AS savings ON savings.expected_money_id = ${property('current', 'id')}
      WHERE 1 ${onlyRemovedParents} ${unexpectedSavings}
    )`);
  }
  if (before.savings_plan_items?.length) {
    const parent = property('saved', 'expected_money_id');
    const parentBeingRestored = grouped ? `AND NOT EXISTS (
      SELECT 1 FROM ${expectedBefore} AS expected WHERE ${property('expected', 'id')} = ${parent}
    )` : '';
    conditions.push(`NOT EXISTS (
      SELECT 1 FROM ${savingsBefore} AS saved
      WHERE ${parent} IS NOT NULL AND (
        (NOT EXISTS (SELECT 1 FROM expected_money WHERE id = ${parent}) ${parentBeingRestored})
        OR EXISTS (
          SELECT 1 FROM savings_plan_items AS savings
          WHERE savings.expected_money_id = ${parent} AND savings.id != ${property('saved', 'id')}
          ${unexpectedSavings}
        )
      )
    )`);
  }
  return conditions;
}

function removeNewRows(db, { table, grouped, auditId, claim }) {
  return db.prepare(`
    DELETE FROM ${table} WHERE id IN (
      SELECT ${property('saved', 'id')}
      FROM audit_log, ${snapshotRows('after', table, grouped)} AS saved
      WHERE audit_log.id = ? AND audit_log.source = ? AND NOT EXISTS (
        SELECT 1 FROM ${snapshotRows('before', table, grouped)} AS previous
        WHERE ${property('previous', 'id')} = ${property('saved', 'id')}
      )
    )
  `).bind(auditId, claim);
}

function restorePreviousRows(db, { table, grouped, auditId, claim, columns, previous }) {
  const legacyTransaction = !grouped && table === 'transactions';
  const recoverSeries = seriesTables.includes(table) && !Object.hasOwn(previous, 'series_id');
  const fields = columns.filter((column) => Object.hasOwn(previous, column)
    || (legacyTransaction && column === 'expense_group')
    || (recoverSeries && seriesColumns.includes(column)));
  const values = fields.map((field) => {
    if (legacyTransaction && field === 'expense_group') return snapshotExpenseGroup('saved');
    if (recoverSeries && seriesColumns.includes(field)) return originalSeriesValue(table, field);
    return property('saved', field);
  });
  const update = fields.filter((column) => column !== 'id' && (!recoverSeries || !seriesColumns.includes(column)))
    .map((column) => `${column} = excluded.${column}`);
  return db.prepare(`
    INSERT INTO ${table} (${fields.join(', ')})
    SELECT ${values.join(', ')}
    FROM audit_log, ${snapshotRows('before', table, grouped)} AS saved
    WHERE audit_log.id = ? AND audit_log.source = ?
    ON CONFLICT (id) DO ${update.length ? `UPDATE SET ${update.join(', ')}` : 'NOTHING'}
  `).bind(auditId, claim);
}

export async function undoAuditOperation(db, entry) {
  if (entry.source.startsWith(UNDONE_PREFIX)) return { changes: 0 };
  const { operation, before, after } = getSnapshots(entry);
  const changes = getChanges(before, after);
  if (!canUndo(entry, { operation, before, after }, changes)) {
    return { conflict: 'Undo is unavailable for this history entry.' };
  }

  const tables = [...new Set(changes.map(({ table_name }) => table_name))];
  const checkedTables = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const grouped = Boolean(operation);
  const columns = new Map(await Promise.all(checkedTables.map(async (table) => [table, await getColumns(db, table)])));
  const conditions = checkedTables.flatMap((table) => liveMatches(
    table, before[table] ?? [], after[table] ?? [], columns.get(table), grouped,
  ));
  conditions.push(...savingsLinksMatch({ before, after, operation }));
  // Equal deposits and expenses can leave the opening balance unchanged.
  // Undo must not detach these newer entries when removing a new account.
  for (const change of changes) {
    if (change.table_name === 'current_money' && !change.before) {
      conditions.push(`NOT EXISTS (SELECT 1 FROM transactions WHERE account_id = ${change.after.id})`);
    }
  }
  if (operation === 'series_edit' && seriesTables.includes(entry.table_name)) {
    conditions.push(seriesMembershipMatches(entry.table_name));
  }
  const claim = `${UNDONE_PREFIX}${entry.source}:${crypto.randomUUID()}`;
  const statements = [db.prepare(`
    UPDATE audit_log SET source = ?
    WHERE id = ? AND source = ? AND ${conditions.join(' AND ')}
  `).bind(claim, entry.id, entry.source)];

  // Update in place with UPSERT. Delete dependent rows before their parent and restore parents first.
  const parentFirst = [...tables.filter((table) => table !== 'savings_plan_items'), ...tables.filter((table) => table === 'savings_plan_items')];
  for (const table of [...parentFirst].reverse()) {
    if (changes.some((change) => change.table_name === table && !change.before)) {
      statements.push(removeNewRows(db, { table, grouped, auditId: entry.id, claim }));
    }
  }
  for (const table of parentFirst) {
    if (before[table]?.length) {
      statements.push(restorePreviousRows(db, {
        table, grouped, auditId: entry.id, claim, columns: columns.get(table), previous: before[table][0],
      }));
    }
  }

  const results = await db.batch(statements);
  if (results[0].meta.changes) return { changes: changes.length };
  const current = await db.prepare('SELECT source FROM audit_log WHERE id = ?').bind(entry.id).first();
  if (current?.source.startsWith(UNDONE_PREFIX)) return { changes: 0 };
  return { conflict: 'An item changed after this action. Review the current values before undoing it.' };
}
