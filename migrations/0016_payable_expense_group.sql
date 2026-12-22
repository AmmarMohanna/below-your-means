ALTER TABLE payables
ADD COLUMN expense_group TEXT NOT NULL DEFAULT 'usual'
CHECK(expense_group IN ('usual', 'luxury', 'charity'));
