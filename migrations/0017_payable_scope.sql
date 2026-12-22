ALTER TABLE payables
ADD COLUMN scope TEXT NOT NULL DEFAULT 'personal'
CHECK(scope IN ('personal', 'business'));
