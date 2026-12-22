import { getTodayBeirut, isValidDateOnly } from './date.js';

export function feedParams(params, today = getTodayBeirut()) {
  const view = params.get('view');
  const date = params.get('date') ?? today;
  const month = params.get('month') || '';
  const before = params.get('before') || '';
  if (!['day', 'history'].includes(view) || !isValidDateOnly(date) || date > today ||
      (month && (!isValidDateOnly(month + '-01') || month.length !== 7 || month > today.slice(0, 7))) ||
      (before && (!isValidDateOnly(before) || before > today)) ||
      (view === 'day' && (month || before))) return null;
  return { view, date, month, before, today };
}

export async function entryFeed(db, { view, date, month, before, today }) {
  const history = view === 'history';
  const summaryMonth = month || date.slice(0, 7);
  const end = (key) => key === today.slice(0, 7) ? today : key + '-31';
  const order = 'ORDER BY date DESC, created_at DESC, id DESC';
  // Page by seven occupied days. Never split one day's entries or totals.
  const entries = history ? db.prepare(`
    WITH days AS (
      SELECT DISTINCT date FROM transactions WHERE date BETWEEN ? AND ? AND date < ?
      ORDER BY date DESC LIMIT 8
    )
    SELECT *, (SELECT count(*) FROM days) AS day_count FROM transactions
    WHERE date IN (SELECT date FROM days ORDER BY date DESC LIMIT 7) ${order}
  `).bind(month ? month + '-01' : '0001-01-01', month ? end(month) : today, before || '9999-12-32')
    : db.prepare(`SELECT * FROM transactions WHERE date = ? ${order}`).bind(date);
  const statements = [entries];
  if (!before) {
    statements.push(db.prepare(`
      SELECT round(total(CASE WHEN type='expense' THEN amount END), 2) AS expense,
             round(total(CASE WHEN type='income' THEN amount END), 2) AS income
      FROM transactions WHERE date BETWEEN ? AND ?
    `).bind(summaryMonth + '-01', end(summaryMonth)),
    db.prepare('SELECT id, location FROM current_money ORDER BY created_at DESC, id DESC'));
    if (history) statements.push(db.prepare(`
      SELECT DISTINCT substr(date, 1, 7) AS month FROM transactions WHERE date <= ? ORDER BY month DESC
    `).bind(today));
  }
  const [page, totals, accounts, months] = await db.batch(statements);
  const rows = page.results;
  return {
    entries: rows.map(({ day_count, ...entry }) => entry),
    next: rows[0]?.day_count === 8 ? rows.at(-1).date : null,
    ...(!before && { totals: totals.results[0], accounts: accounts.results, months: months?.results.map(row => row.month) ?? [] }),
  };
}

export async function expenseSuggestions(db, prefix) {
  // Escape SQL wildcards so typing "%" or "_" matches the literal description.
  const pattern = prefix.replace(/[!%_]/g, '!$&') + '%';
  const result = await db.prepare(`
    SELECT notes, scope, expense_group, amount FROM (
      SELECT trim(notes) AS notes, scope, expense_group, amount, date, created_at, id,
        row_number() OVER (PARTITION BY trim(notes) COLLATE NOCASE ORDER BY date DESC, created_at DESC, id DESC) AS position
      FROM transactions WHERE type = 'expense' AND trim(notes) LIKE ? ESCAPE '!'
        AND length(trim(notes)) BETWEEN 1 AND 500 AND date <= ?
    ) WHERE position = 1 ORDER BY date DESC, created_at DESC, id DESC LIMIT 4
  `).bind(pattern, getTodayBeirut()).all();
  return result.results;
}
