ALTER TABLE transactions
ADD COLUMN expense_group TEXT DEFAULT NULL
CHECK(expense_group IS NULL OR expense_group IN ('usual', 'luxury', 'charity'));

UPDATE transactions SET expense_group = 'usual' WHERE type = 'expense';
