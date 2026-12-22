-- Existing balances already reflect past activity. Only new, linked entries move money.
ALTER TABLE transactions ADD COLUMN account_id INTEGER REFERENCES current_money(id) ON DELETE SET NULL;
CREATE INDEX idx_transactions_account ON transactions(account_id) WHERE account_id IS NOT NULL;
CREATE INDEX idx_transactions_day_order ON transactions(date DESC, created_at DESC, id DESC);
CREATE INDEX idx_transactions_purchase ON transactions(trim(notes) COLLATE NOCASE, date DESC, created_at DESC, id DESC)
  WHERE type = 'expense';
