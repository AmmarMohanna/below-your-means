export function mockFeed(request, rows = [], accounts = []) {
  const params = new URL(request.url()).searchParams;
  if (!params.has('view')) return rows;
  const day = params.get('date');
  const month = params.get('month') || '';
  const before = params.get('before');
  const totals = { expense: 0, income: 0 };
  for (const row of rows) if (row.date.startsWith(month || day.slice(0, 7))) totals[row.type] += row.amount;
  const dates = [...new Set(rows.map(row => row.date))].sort().reverse();
  const range = dates.filter(date => date.startsWith(month) && (!before || date < before));
  const history = params.get('view') === 'history';
  return {
    entries: rows.filter(row => history ? range.slice(0, 7).includes(row.date) : row.date === day),
    next: history && range.length > 7 ? range[6] : null, accounts, totals,
    months: [...new Set(dates.map(date => date.slice(0, 7)))],
  };
}
