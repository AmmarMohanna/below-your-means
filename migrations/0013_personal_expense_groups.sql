-- Expense groups apply only to personal expenses.
UPDATE transactions SET expense_group = NULL
WHERE scope = 'business' OR type <> 'expense';
