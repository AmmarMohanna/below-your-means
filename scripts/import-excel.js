#!/usr/bin/env node
/**
 * Import Excel data into BelowYourMeans SQLite database
 * 
 * Usage: 
 *   node scripts/import-excel.js /path/to/export.xlsx
 * 
 * This script reads the Excel file exported from BelowYourMeans
 * and imports all data into a fresh SQLite database.
 * 
 * Run this LOCALLY on your machine, then copy the database to the server.
 */

const XLSX = require('xlsx');
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { parseCashSavingsLocations } = require('../src/lib/cash-savings.mjs');
const { EXPENSE_GROUPS } = require('../src/lib/transaction-entry.js');
const { readPaymentAccounts, readWorkbookAccountRows } = require('../src/lib/workbook-accounts.mjs');

// Get Excel file path from command line
const excelPath = process.argv[2];
if (!excelPath) {
  console.error('Usage: node scripts/import-excel.js /path/to/export.xlsx');
  process.exit(1);
}

if (!fs.existsSync(excelPath)) {
  console.error(`Error: File not found: ${excelPath}`);
  process.exit(1);
}

// Validate the new field before replacing an existing database.
console.log(`📖 Reading Excel file: ${excelPath}`);
const workbook = XLSX.readFile(excelPath);
const transactions = getSheetData('Transactions');
const currentMoney = readPaymentAccounts(getSheetData('Current Money'), transactions);
for (const item of transactions) {
  const group = item['Expense group'] ?? '';
  if ((item.Type || 'expense') === 'expense' && group !== '' && !EXPENSE_GROUPS.includes(group)) {
    console.error('Expense group must be usual, luxury, or charity.');
    process.exit(1);
  }
}
let accounts;
try {
  accounts = readWorkbookAccountRows({
    expectedRows: getSheetData('Expected Money'),
    payableRows: getSheetData('Payables'),
    savingsRows: getSheetData('Saving Plan'),
  });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const { expectedMoney, payables, independentSavings, hasExplicitSavings } = accounts;
const cashSavingsLocationRows = workbook.SheetNames.includes('Cash Savings Locations')
  ? getSheetData('Cash Savings Locations')
  : [];
const cashSavings = cashSavingsLocationRows.length
  ? parseCashSavingsLocations(cashSavingsLocationRows.map(({ Location, Amount }) => ({ location: Location, amount: Amount })))
  : null;

// Database path
const dbPath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'belowyourmeans.db');

// Ensure data directory exists
const dataDir = path.dirname(dbPath);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Create fresh database
if (fs.existsSync(dbPath)) {
  console.log(`⚠️  Database exists at ${dbPath}`);
  console.log('   Backing up to belowyourmeans.db.bak');
  fs.renameSync(dbPath, dbPath + '.bak');
}

console.log(`📂 Creating database at: ${dbPath}`);
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Initialize schema
console.log('📋 Creating tables...');
db.exec(`
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    amount REAL NOT NULL,
    category TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('income', 'expense')),
    scope TEXT NOT NULL DEFAULT 'personal' CHECK(scope IN ('personal', 'business')),
    expense_group TEXT DEFAULT NULL CHECK(expense_group IS NULL OR expense_group IN ('usual', 'luxury', 'charity')),
    account_id INTEGER REFERENCES current_money(id) ON DELETE SET NULL,
    notes TEXT,
    date TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS current_money (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location TEXT NOT NULL,
    amount REAL NOT NULL,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS expected_money (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    expected_date TEXT NOT NULL,
    amount REAL NOT NULL,
    planned_save_amount REAL NOT NULL DEFAULT 0 CHECK(planned_save_amount >= 0 AND planned_save_amount <= amount),
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    series_id TEXT,
    series_frequency TEXT
  );

  CREATE TABLE IF NOT EXISTS payables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    pay_date TEXT NOT NULL,
    amount REAL NOT NULL,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expense_group TEXT NOT NULL DEFAULT 'usual' CHECK(expense_group IN ('usual', 'luxury', 'charity')),
    scope TEXT NOT NULL DEFAULT 'personal' CHECK(scope IN ('personal', 'business')),
    series_id TEXT,
    series_frequency TEXT
  );

  CREATE TABLE IF NOT EXISTS recurring (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('Family', 'Home', 'Personal', 'Subscription', 'Donations')),
    amount REAL NOT NULL,
    last_paid_date TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL CHECK(length(trim(description)) > 0),
    estimated_amount REAL NOT NULL CHECK(estimated_amount >= 0),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    target_date TEXT DEFAULT NULL,
    sort_order INTEGER
  );

  CREATE TABLE IF NOT EXISTS metals (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    gold_24k_grams REAL DEFAULT 0,
    gold_21k_grams REAL DEFAULT 0,
    silver_kg REAL DEFAULT 0,
    gold_24k_price_per_gram REAL DEFAULT 85,
    gold_21k_price_per_gram REAL DEFAULT 74.4,
    silver_price_per_kg REAL DEFAULT 950,
    prices_fetched_at DATETIME DEFAULT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  
  INSERT OR IGNORE INTO metals (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS long_term_savings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    aub_pension_amount REAL NOT NULL DEFAULT 0,
    cash_savings_amount REAL NOT NULL DEFAULT 0,
    cash_savings_locations TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  INSERT OR IGNORE INTO long_term_savings (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS savings_plan (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    target_amount REAL NOT NULL DEFAULT 0 CHECK(target_amount >= 0),
    target_date TEXT DEFAULT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  INSERT OR IGNORE INTO savings_plan (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS savings_plan_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    expected_money_id INTEGER DEFAULT NULL,
    source TEXT NOT NULL CHECK(length(trim(source)) > 0),
    planned_date TEXT DEFAULT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    notes TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (expected_money_id) REFERENCES expected_money(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS prayers (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    soboh INTEGER DEFAULT 0,
    dohor INTEGER DEFAULT 0,
    aaser INTEGER DEFAULT 0,
    maghreb INTEGER DEFAULT 0,
    ishaa INTEGER DEFAULT 0,
    ayaat INTEGER DEFAULT 0,
    fasting INTEGER DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  
  INSERT OR IGNORE INTO prayers (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS gym_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS gym_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
  CREATE INDEX IF NOT EXISTS idx_transactions_scope ON transactions(scope);
  CREATE INDEX IF NOT EXISTS idx_expected_money_planned_savings
    ON expected_money(expected_date, planned_save_amount);
  CREATE INDEX IF NOT EXISTS idx_expected_money_series_id
    ON expected_money(series_id) WHERE series_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_payables_series_id
    ON payables(series_id) WHERE series_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_savings_plan_items_expected_money
    ON savings_plan_items(expected_money_id);
  CREATE INDEX IF NOT EXISTS idx_savings_plan_items_date
    ON savings_plan_items(planned_date, id);
`);

const longTermSavingsColumns = db.prepare('PRAGMA table_info(long_term_savings)').all();
if (!longTermSavingsColumns.some((column) => column.name === 'cash_savings_amount')) {
  db.exec(`
    ALTER TABLE long_term_savings
    ADD COLUMN cash_savings_amount REAL NOT NULL DEFAULT 0 CHECK(cash_savings_amount >= 0)
  `);
}

// Helper to get sheet data as array of objects
function getSheetData(sheetName) {
  if (!workbook.SheetNames.includes(sheetName)) {
    console.log(`   ⏭️  Sheet "${sheetName}" not found, skipping`);
    return [];
  }
  const sheet = workbook.Sheets[sheetName];
  const data = XLSX.utils.sheet_to_json(sheet, { header: 1 });
  if (data.length <= 1) return []; // Only header or empty
  
  const headers = data[0];
  return data.slice(1).map(row => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = row[i];
    });
    return obj;
  }).filter(row => Object.values(row).some(v => v !== undefined && v !== ''));
}

// Import Current Money
if (currentMoney.length > 0) {
  console.log(`💵 Importing ${currentMoney.length} current money entries...`);
  const insertCM = db.prepare(`
    INSERT INTO current_money (id, location, amount, notes) VALUES (?, ?, ?, ?)
  `);
  for (const m of currentMoney) {
    insertCM.run(
      m.accountId, m['Location'] || 'Unknown',
      parseFloat(m['Amount']) || 0,
      m['Notes'] || null
    );
  }
}

// Import Transactions
if (transactions.length > 0) {
  console.log(`💳 Importing ${transactions.length} transactions...`);
  const insertTx = db.prepare(`
    INSERT INTO transactions (date, category, type, scope, expense_group, amount, notes, account_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const t of transactions) {
    try {
      const type = t['Type'] || 'expense';
      const amount = parseFloat(t['Amount']) || 0;

      insertTx.run(
        t['Date'] || new Date().toISOString().split('T')[0],
        t['Category'] || 'Other',
        type,
        t['Scope'] === 'business' ? 'business' : 'personal',
        type === 'expense' ? t['Expense group'] || 'usual' : null,
        amount,
        t['Notes'] || null, t.accountId
      );
    } catch (e) {
      console.log(`   ⚠️  Skipped invalid transaction: ${e.message}`);
    }
  }
}

const insertSavingsPlan = db.prepare(`
  INSERT INTO savings_plan_items (expected_money_id, source, planned_date, amount, notes)
  VALUES (?, ?, ?, ?, ?)
`);
for (const { source, plannedDate, amount, notes } of independentSavings) {
  insertSavingsPlan.run(null, source, plannedDate, amount, notes);
}

// Import Expected Money
if (expectedMoney.length > 0) {
  console.log(`📈 Importing ${expectedMoney.length} expected money entries...`);
  const insertEM = db.prepare(`
    INSERT INTO expected_money (source, expected_date, amount, notes, series_id, series_frequency)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const { item, seriesId, seriesFrequency, linkedSavings } of expectedMoney) {
    const amount = parseFloat(item.Amount) || 0;
    const source = item.Source || 'Unknown';
    const date = item['Expected Date'] || new Date().toISOString().split('T')[0];
    const notes = item.Notes || null;
    const result = insertEM.run(source, date, amount, notes, seriesId, seriesFrequency);
    const plannedSaveAmount = Number(item['Planned Save']);
    const savings = linkedSavings ?? (!hasExplicitSavings && Number.isFinite(plannedSaveAmount) && plannedSaveAmount > 0 && plannedSaveAmount <= amount
      ? { source, plannedDate: date, amount: plannedSaveAmount, notes }
      : null);
    if (savings) {
      insertSavingsPlan.run(
        result.lastInsertRowid,
        savings.source,
        savings.plannedDate,
        savings.amount,
        savings.notes
      );
    }
  }
}

// Import Payables
if (payables.length > 0) {
  console.log(`📉 Importing ${payables.length} payables...`);
  const insertPay = db.prepare(`
    INSERT INTO payables (source, pay_date, amount, notes, expense_group, scope, series_id, series_frequency)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const { item, expenseGroup, scope, seriesId, seriesFrequency } of payables) {
    insertPay.run(
      item['Pay To'] || 'Unknown',
      item['Due Date'] || new Date().toISOString().split('T')[0],
      parseFloat(item.Amount) || 0,
      item.Notes || null,
      expenseGroup,
      scope,
      seriesId,
      seriesFrequency
    );
  }
}

// Import Recurring
const recurring = getSheetData('Recurring Monthly');
if (recurring.length > 0) {
  console.log(`🔄 Importing ${recurring.length} recurring payments...`);
  const insertRec = db.prepare(`
    INSERT INTO recurring (target, type, amount, last_paid_date) VALUES (?, ?, ?, ?)
  `);
  for (const r of recurring) {
    const type = r['Type'];
    if (!['Family', 'Home', 'Personal', 'Subscription', 'Donations'].includes(type)) {
      console.log(`   ⚠️  Skipped recurring with invalid type: ${type}`);
      continue;
    }
    insertRec.run(
      r['Target'] || 'Unknown',
      type,
      parseFloat(r['Amount']) || 0,
      /^\d{4}-\d{2}-\d{2}$/.test(r['Last Paid'] || '') ? r['Last Paid'] : null
    );
  }
}

// Import Projects
const projects = getSheetData('Projects');
if (projects.length > 0) {
  console.log(`Importing ${projects.length} projects...`);
  const insertProject = db.prepare(`
    INSERT INTO projects (description, estimated_amount, target_date, sort_order)
    VALUES (?, ?, ?, ?)
  `);
  for (const [index, project] of projects.entries()) {
    const description = String(project['Description'] || '').trim();
    const estimatedAmount = Number(project['Estimated Amount']);
    const targetDate = project['Date'] ? String(project['Date']) : null;
    const rank = Number(project['Rank']);

    if (!description || !Number.isFinite(estimatedAmount) || estimatedAmount < 0) {
      continue;
    }

    insertProject.run(
      description,
      estimatedAmount,
      targetDate,
      Number.isFinite(rank) ? rank : index
    );
  }
}

// Import Metals (single row)
const metalsSheet = getSheetData('Metals');
if (metalsSheet.length > 0) {
  console.log(`🥇 Importing metals data...`);
  let gold24k = 0, gold21k = 0, silver = 0;
  let gold24kPrice = 85, gold21kPrice = 74.4, silverPrice = 950;
  
  for (const row of metalsSheet) {
    const metal = row['Metal'];
    const qty = parseFloat(row['Quantity']) || 0;
    const priceStr = row['Price Per Unit']?.toString().replace('$', '') || '0';
    const price = parseFloat(priceStr) || 0;
    
    if (metal === 'Gold 24K') {
      gold24k = qty;
      gold24kPrice = price || 85;
    } else if (metal === 'Gold 21K') {
      gold21k = qty;
      gold21kPrice = price || 74.4;
    } else if (metal === 'Silver') {
      silver = qty;
      silverPrice = price || 950;
    }
  }
  
  db.prepare(`
    UPDATE metals SET 
      gold_24k_grams = ?, 
      gold_21k_grams = ?, 
      silver_kg = ?,
      gold_24k_price_per_gram = ?,
      gold_21k_price_per_gram = ?,
      silver_price_per_kg = ?
    WHERE id = 1
  `).run(gold24k, gold21k, silver, gold24kPrice, gold21kPrice, silverPrice);
}

const longTermSavingsSheet = [
  ...getSheetData('Savings'),
  ...getSheetData('Long-term Savings'),
];
const aubPensionRow = longTermSavingsSheet.find((row) => row['Account'] === 'AUB Pension');
const cashSavingsRow = longTermSavingsSheet.find((row) =>
  ['Current cash savings', 'Cash savings'].includes(row['Account'])
);
if (aubPensionRow || cashSavingsRow || cashSavings) {
  console.log(`🏦 Importing current savings data...`);
  db.prepare(`
    UPDATE long_term_savings
    SET aub_pension_amount = ?,
        cash_savings_amount = ?,
        cash_savings_locations = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = 1
  `).run(
    parseFloat(aubPensionRow?.['Amount']) || 0,
    cashSavings?.total ?? (parseFloat(cashSavingsRow?.['Amount']) || 0),
    cashSavings ? JSON.stringify(cashSavings.locations) : null
  );
}

// Import Prayers (single row)
const prayersSheet = getSheetData('Prayers');
if (prayersSheet.length > 0) {
  console.log(`🕌 Importing prayers data...`);
  let soboh = 0, dohor = 0, aaser = 0, maghreb = 0, ishaa = 0, ayaat = 0, fasting = 0;
  
  for (const row of prayersSheet) {
    const prayer = row['Prayer'];
    const count = parseInt(row['Missed Count']) || 0;
    
    if (prayer?.includes('Soboh')) soboh = count;
    else if (prayer?.includes('Dohor')) dohor = count;
    else if (prayer?.includes('Aaser')) aaser = count;
    else if (prayer?.includes('Maghreb')) maghreb = count;
    else if (prayer?.includes('Ishaa')) ishaa = count;
    else if (prayer?.includes('Ayaat')) ayaat = count;
    else if (prayer?.includes('Fasting')) fasting = count;
  }
  
  db.prepare(`
    UPDATE prayers SET soboh = ?, dohor = ?, aaser = ?, maghreb = ?, ishaa = ?, ayaat = ?, fasting = ?
    WHERE id = 1
  `).run(soboh, dohor, aaser, maghreb, ishaa, ayaat, fasting);
}

// Import Gym Payments
const gymPayments = getSheetData('Gym Payments');
if (gymPayments.length > 0) {
  console.log(`💪 Importing ${gymPayments.length} gym payments...`);
  const insertGP = db.prepare(`
    INSERT INTO gym_payments (date, sessions, notes) VALUES (?, ?, ?)
  `);
  for (const p of gymPayments) {
    insertGP.run(
      p['Date'] || new Date().toISOString().split('T')[0],
      parseInt(p['Sessions']) || 0,
      p['Notes'] || null
    );
  }
}

// Import Gym Sessions
const gymSessions = getSheetData('Gym Sessions');
if (gymSessions.length > 0) {
  console.log(`🏋️ Importing ${gymSessions.length} gym sessions...`);
  const insertGS = db.prepare(`
    INSERT INTO gym_sessions (date, notes) VALUES (?, ?)
  `);
  for (const s of gymSessions) {
    insertGS.run(
      s['Date'] || new Date().toISOString().split('T')[0],
      s['Notes'] || null
    );
  }
}

db.close();

console.log('');
console.log('✅ Import complete!');
console.log(`📁 Database created at: ${dbPath}`);
console.log('');
console.log('Next steps:');
console.log('1. Generate D1-compatible SQL:');
console.log('   npm run d1:export-sql');
console.log('');
console.log('2. Import into local D1 for testing:');
console.log('   npm run d1:import:local');
console.log('');
console.log('3. Import into remote D1 only when intentionally replacing remote data:');
console.log('   npm run d1:import:remote');
