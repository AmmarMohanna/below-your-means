export function parseCashSavingsLocations(rows) {
  if (!Array.isArray(rows)) {
    throw new Error('Send a list of cash savings locations.');
  }

  const names = new Set();
  let totalCents = 0;
  const locations = rows.map((row) => {
    const location = typeof row?.location === 'string' ? row.location.trim() : '';
    if (!location) throw new Error('Enter a name for each location.');

    const name = location.toLowerCase();
    if (names.has(name)) throw new Error('Use each location name once.');
    names.add(name);

    const amount = row.amount;
    const cents = typeof amount === 'number' ? Math.round(amount * 100) : NaN;
    if (!Number.isSafeInteger(cents) || amount < 0 || amount !== cents / 100) {
      throw new Error('Enter an amount of zero or more with up to two decimal places.');
    }

    totalCents += cents;
    return { location, amount };
  });

  if (!Number.isSafeInteger(totalCents)) throw new Error('The cash savings total is too large.');
  return { locations, total: totalCents / 100 };
}
