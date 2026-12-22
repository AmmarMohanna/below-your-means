import * as XLSX from 'xlsx';
import { parseCashSavingsLocations } from './cash-savings.mjs';
import { isValidDateOnly } from './date.js';
import { EXPENSE_GROUPS } from './transaction-entry.js';
import { readPaymentAccounts, readWorkbookAccountRows } from './workbook-accounts.mjs';

import { normalizeExpenseGroup, normalizeScope, runSql, runWithoutAudit } from './db.js';

function getSheetData(workbook, sheetName) {
  if (!workbook.SheetNames.includes(sheetName)) {
    return [];
  }

  const sheet = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  if (rows.length <= 1) {
    return [];
  }

  const headers = rows[0];
  return rows
    .slice(1)
    .map((row) => {
      const record = {};
      headers.forEach((header, index) => {
        record[header] = row[index];
      });
      return record;
    })
    .filter((row) => Object.values(row).some((value) => value !== undefined && value !== ''));
}

async function resetImportTarget() {
  // Keep audit IDs increasing so an old Settings tab cannot undo a new action.
  const statements = [
    'DELETE FROM audit_log',
    'DELETE FROM budgets',
    'DELETE FROM categories',
    'DELETE FROM current_money',
    'DELETE FROM projects',
    'DELETE FROM savings_plan_items',
    'DELETE FROM expected_money',
    'DELETE FROM payables',
    'DELETE FROM recurring',
    'DELETE FROM gym_payments',
    'DELETE FROM gym_sessions',
    'DELETE FROM reminders',
    'DELETE FROM transactions',
    'DELETE FROM savings_plan',
    'DELETE FROM metals',
    'DELETE FROM long_term_savings',
    'DELETE FROM prayers',
    `
      INSERT OR REPLACE INTO metals (
        id,
        gold_24k_grams,
        gold_21k_grams,
        silver_kg,
        gold_24k_price_per_gram,
        gold_21k_price_per_gram,
        silver_price_per_kg,
        prices_fetched_at,
        updated_at
      )
      VALUES (1, 0, 0, 0, 85, 74.4, 950, NULL, CURRENT_TIMESTAMP)
    `,
    `
      INSERT OR REPLACE INTO long_term_savings (
        id,
        aub_pension_amount,
        cash_savings_amount,
        updated_at
      )
      VALUES (1, 0, 0, CURRENT_TIMESTAMP)
    `,
    `
      INSERT OR REPLACE INTO savings_plan (
        id,
        target_amount,
        target_date,
        updated_at
      )
      VALUES (1, 0, NULL, CURRENT_TIMESTAMP)
    `,
    `
      INSERT OR REPLACE INTO prayers (
        id,
        soboh,
        dohor,
        aaser,
        maghreb,
        ishaa,
        ayaat,
        fasting,
        updated_at
      )
      VALUES (1, 0, 0, 0, 0, 0, 0, 0, CURRENT_TIMESTAMP)
    `,
    `
      DELETE FROM sqlite_sequence
      WHERE name IN (
        'transactions',
        'budgets',
        'categories',
        'current_money',
        'projects',
        'savings_plan_items',
        'expected_money',
        'payables',
        'recurring',
        'gym_payments',
        'gym_sessions',
        'reminders'
      )
    `,
  ];

  for (const statement of statements) {
    await runSql(statement);
  }
}

export async function importWorkbookBuffer(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const cashSavingsLocationRows = getSheetData(workbook, 'Cash Savings Locations');
  const cashSavings = cashSavingsLocationRows.length
    ? parseCashSavingsLocations(cashSavingsLocationRows.map(({ Location, Amount }) => ({ location: Location, amount: Amount })))
    : null;
  const transactions = getSheetData(workbook, 'Transactions');
  const currentMoney = readPaymentAccounts(getSheetData(workbook, 'Current Money'), transactions);
  for (const item of transactions) {
    const group = item['Expense group'] ?? '';
    if ((item.Type || 'expense') === 'expense' && normalizeScope(item.Scope) === 'personal' && group !== '' && !EXPENSE_GROUPS.includes(group)) {
      throw new Error('Expense group must be usual, luxury, or charity.');
    }
  }
  const { expectedMoney, payables, independentSavings, hasExplicitSavings } = readWorkbookAccountRows({
    expectedRows: getSheetData(workbook, 'Expected Money'),
    payableRows: getSheetData(workbook, 'Payables'),
    savingsRows: getSheetData(workbook, 'Saving Plan'),
  });

  const summary = {
    backupPath: null,
    backupLabel: 'Use Cloudflare D1 Time Travel or a pre-import export if rollback is needed.',
    imported: {
      transactions: 0,
      currentMoney: 0,
      projects: 0,
      expectedMoney: 0,
      savingsPlan: 0,
      payables: 0,
      recurring: 0,
      gymPayments: 0,
      gymSessions: 0,
      reminders: 0,
    },
  };

  await runWithoutAudit(async () => {
    await resetImportTarget();

    for (const item of currentMoney) {
      await runSql(
        `
          INSERT INTO current_money (id, location, amount, notes)
          VALUES (?, ?, ?, ?)
        `,
        [item.accountId, item.Location || 'Unknown', parseFloat(item.Amount) || 0, item.Notes || null]
      );
    }
    summary.imported.currentMoney = currentMoney.length;

    for (const item of transactions) {
      const type = item.Type || 'expense';
      const amount = parseFloat(item.Amount) || 0;

      await runSql(
        `
          INSERT INTO transactions (date, category, type, scope, expense_group, amount, notes, account_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          item.Date || new Date().toISOString().slice(0, 10),
          item.Category || (type === 'income' ? 'Income' : 'Other'),
          type,
          normalizeScope(item.Scope),
          normalizeExpenseGroup(type, item['Expense group'] || undefined, item.Scope),
          amount,
          item.Notes || null,
          item.accountId,
        ]
      );
    }
    summary.imported.transactions = transactions.length;

    for (const { source, plannedDate, amount, notes } of independentSavings) {
      await runSql(
        `
          INSERT INTO savings_plan_items (source, planned_date, amount, notes)
          VALUES (?, ?, ?, ?)
        `,
        [source, plannedDate, amount, notes]
      );
      summary.imported.savingsPlan += 1;
    }

    const projects = getSheetData(workbook, 'Projects');
    for (const [index, item] of projects.entries()) {
      const description = String(item.Description || '').trim();
      const estimatedAmount = Number(item['Estimated Amount']);
      const targetDate = item.Date ? String(item.Date) : null;
      const rank = Number(item.Rank);
      const sortOrder = Number.isFinite(rank) ? rank : index;

      if (!description || !Number.isFinite(estimatedAmount) || estimatedAmount < 0) {
        continue;
      }

      await runSql(
        `
          INSERT INTO projects (description, estimated_amount, target_date, sort_order)
          VALUES (?, ?, ?, ?)
        `,
        [description, estimatedAmount, targetDate, sortOrder]
      );
      summary.imported.projects += 1;
    }

    for (const { item, seriesId, seriesFrequency, linkedSavings } of expectedMoney) {
      const amount = parseFloat(item.Amount) || 0;
      const source = item.Source || 'Unknown';
      const date = item['Expected Date'] || new Date().toISOString().slice(0, 10);
      const notes = item.Notes || null;
      const plannedSaveAmount = Number(item['Planned Save']);
      const expectedResult = await runSql(
        `
          INSERT INTO expected_money (source, expected_date, amount, notes, series_id, series_frequency)
          VALUES (?, ?, ?, ?, ?, ?)
        `,
        [source, date, amount, notes, seriesId, seriesFrequency]
      );

      const savings = linkedSavings ?? (!hasExplicitSavings && Number.isFinite(plannedSaveAmount) && plannedSaveAmount > 0 && plannedSaveAmount <= amount
        ? { source, plannedDate: date, amount: plannedSaveAmount, notes }
        : null);
      if (savings) {
        await runSql(
          `
            INSERT INTO savings_plan_items (
              expected_money_id,
              source,
              planned_date,
              amount,
              notes
            )
            VALUES (?, ?, ?, ?, ?)
          `,
          [
            expectedResult.lastInsertRowid,
            savings.source,
            savings.plannedDate,
            savings.amount,
            savings.notes,
          ]
        );
        summary.imported.savingsPlan += 1;
      }
    }
    summary.imported.expectedMoney = expectedMoney.length;

    for (const { item, expenseGroup, scope, seriesId, seriesFrequency } of payables) {
      await runSql(
        `
          INSERT INTO payables (source, pay_date, amount, notes, expense_group, scope, series_id, series_frequency)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          item['Pay To'] || 'Unknown',
          item['Due Date'] || new Date().toISOString().slice(0, 10),
          parseFloat(item.Amount) || 0,
          item.Notes || null,
          expenseGroup,
          scope,
          seriesId,
          seriesFrequency,
        ]
      );
    }
    summary.imported.payables = payables.length;

    const recurring = getSheetData(workbook, 'Recurring Monthly');
    for (const item of recurring) {
      const type = item.Type;
      if (!['Family', 'Home', 'Personal', 'Subscription', 'Donations'].includes(type)) {
        continue;
      }

      await runSql(
        `
          INSERT INTO recurring (target, type, amount, last_paid_date)
          VALUES (?, ?, ?, ?)
        `,
        [item.Target || 'Unknown', type, parseFloat(item.Amount) || 0,
          isValidDateOnly(item['Last Paid']) ? item['Last Paid'] : null]
      );
    }
    summary.imported.recurring = recurring.length;

    const metalsRows = getSheetData(workbook, 'Metals');
    if (metalsRows.length > 0) {
      let gold24k = 0;
      let gold21k = 0;
      let silverKg = 0;
      let gold24kPrice = 85;
      let gold21kPrice = 74.4;
      let silverPrice = 950;

      for (const row of metalsRows) {
        const price = parseFloat(String(row['Price Per Unit'] || '').replace('$', '')) || 0;
        const quantity = parseFloat(row.Quantity) || 0;

        if (row.Metal === 'Gold 24K') {
          gold24k = quantity;
          gold24kPrice = price || gold24kPrice;
        } else if (row.Metal === 'Gold 21K') {
          gold21k = quantity;
          gold21kPrice = price || gold21kPrice;
        } else if (row.Metal === 'Silver') {
          silverKg = quantity;
          silverPrice = price || silverPrice;
        }
      }

      await runSql(
        `
          UPDATE metals
          SET gold_24k_grams = ?,
              gold_21k_grams = ?,
              silver_kg = ?,
              gold_24k_price_per_gram = ?,
              gold_21k_price_per_gram = ?,
              silver_price_per_kg = ?,
              prices_fetched_at = NULL,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `,
        [gold24k, gold21k, silverKg, gold24kPrice, gold21kPrice, silverPrice]
      );
    }

    const longTermSavingsRows = [
      ...getSheetData(workbook, 'Savings'),
      ...getSheetData(workbook, 'Long-term Savings'),
    ];
    const aubPensionRow = longTermSavingsRows.find((row) => row.Account === 'AUB Pension');
    const cashSavingsRow = longTermSavingsRows.find((row) =>
      ['Current cash savings', 'Cash savings'].includes(row.Account)
    );
    if (aubPensionRow || cashSavingsRow || cashSavings) {
      await runSql(
        `
          UPDATE long_term_savings
          SET aub_pension_amount = ?,
              cash_savings_amount = ?,
              cash_savings_locations = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `,
        [
          parseFloat(aubPensionRow?.Amount) || 0,
          cashSavings?.total ?? (parseFloat(cashSavingsRow?.Amount) || 0),
          cashSavings ? JSON.stringify(cashSavings.locations) : null,
        ]
      );
    }

    const prayersRows = getSheetData(workbook, 'Prayers');
    if (prayersRows.length > 0) {
      const prayers = {
        soboh: 0,
        dohor: 0,
        aaser: 0,
        maghreb: 0,
        ishaa: 0,
        ayaat: 0,
        fasting: 0,
      };

      for (const row of prayersRows) {
        const count = parseInt(row['Missed Count'], 10) || 0;
        const prayer = String(row.Prayer || '');
        if (prayer.includes('Soboh')) prayers.soboh = count;
        else if (prayer.includes('Dohor')) prayers.dohor = count;
        else if (prayer.includes('Aaser')) prayers.aaser = count;
        else if (prayer.includes('Maghreb')) prayers.maghreb = count;
        else if (prayer.includes('Ishaa')) prayers.ishaa = count;
        else if (prayer.includes('Ayaat')) prayers.ayaat = count;
        else if (prayer.includes('Fasting')) prayers.fasting = count;
      }

      await runSql(
        `
          UPDATE prayers
          SET soboh = ?,
              dohor = ?,
              aaser = ?,
              maghreb = ?,
              ishaa = ?,
              ayaat = ?,
              fasting = ?,
              updated_at = CURRENT_TIMESTAMP
          WHERE id = 1
        `,
        [
          prayers.soboh,
          prayers.dohor,
          prayers.aaser,
          prayers.maghreb,
          prayers.ishaa,
          prayers.ayaat,
          prayers.fasting,
        ]
      );
    }

    const gymPayments = getSheetData(workbook, 'Gym Payments');
    for (const item of gymPayments) {
      await runSql(
        `
          INSERT INTO gym_payments (date, sessions, notes)
          VALUES (?, ?, ?)
        `,
        [
          item.Date || new Date().toISOString().slice(0, 10),
          parseInt(item.Sessions, 10) || 0,
          item.Notes || null,
        ]
      );
    }
    summary.imported.gymPayments = gymPayments.length;

    const gymSessions = getSheetData(workbook, 'Gym Sessions');
    for (const item of gymSessions) {
      await runSql(
        `
          INSERT INTO gym_sessions (date, notes)
          VALUES (?, ?)
        `,
        [item.Date || new Date().toISOString().slice(0, 10), item.Notes || null]
      );
    }
    summary.imported.gymSessions = gymSessions.length;

    const reminders = getSheetData(workbook, 'Reminders');
    for (const item of reminders) {
      const activeText = String(item.Active || '').toLowerCase();
      const isActive = activeText === 'no' || activeText === 'false' || activeText === '0' ? 0 : 1;
      const intervalHours = parseInt(item['Interval (hours)'], 10) || 24;

      await runSql(
        `
          INSERT INTO reminders (
            title,
            interval_hours,
            next_due_at,
            last_done_at,
            is_active,
            updated_at
          )
          VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `,
        [
          item.Title || 'Reminder',
          intervalHours,
          item['Next Due At'] || new Date(Date.now() + intervalHours * 60 * 60 * 1000).toISOString(),
          item['Last Done At'] || null,
          isActive,
        ]
      );
    }
    summary.imported.reminders = reminders.length;
  });

  return summary;
}

export function ensureBackupDirectory() {
  return null;
}
