ALTER TABLE expected_money ADD COLUMN series_id TEXT;
ALTER TABLE expected_money ADD COLUMN series_frequency TEXT;
ALTER TABLE payables ADD COLUMN series_id TEXT;
ALTER TABLE payables ADD COLUMN series_frequency TEXT;

CREATE INDEX IF NOT EXISTS idx_expected_money_series_id ON expected_money(series_id)
WHERE series_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payables_series_id ON payables(series_id)
WHERE series_id IS NOT NULL;

-- Older schedules have exact occurrence IDs in their active creation audit.
WITH membership AS (
  SELECT json_extract(item.value, '$.id') AS payment_id,
    COALESCE(json_extract(audit.after_json, '$.series_id'), 'legacy:' || audit.id) AS series_id,
    COALESCE(json_extract(audit.after_json, '$.frequency'), 'monthly') AS frequency,
    ROW_NUMBER() OVER (PARTITION BY json_extract(item.value, '$.id') ORDER BY audit.id DESC) AS newest
  FROM audit_log AS audit,
    json_each(CASE WHEN json_valid(audit.after_json) THEN audit.after_json ELSE '{}' END, '$.items') AS item
  WHERE audit.table_name = 'expected_money' AND audit.source = 'monthly_series'
)
UPDATE expected_money
SET series_id = membership.series_id, series_frequency = membership.frequency
FROM membership
WHERE expected_money.id = membership.payment_id AND membership.newest = 1 AND expected_money.series_id IS NULL;

WITH membership AS (
  SELECT json_extract(item.value, '$.id') AS payment_id,
    COALESCE(json_extract(audit.after_json, '$.series_id'), 'legacy:' || audit.id) AS series_id,
    COALESCE(json_extract(audit.after_json, '$.frequency'), 'monthly') AS frequency,
    ROW_NUMBER() OVER (PARTITION BY json_extract(item.value, '$.id') ORDER BY audit.id DESC) AS newest
  FROM audit_log AS audit,
    json_each(CASE WHEN json_valid(audit.after_json) THEN audit.after_json ELSE '{}' END, '$.items') AS item
  WHERE audit.table_name = 'payables' AND audit.source = 'monthly_series'
)
UPDATE payables
SET series_id = membership.series_id, series_frequency = membership.frequency
FROM membership
WHERE payables.id = membership.payment_id AND membership.newest = 1 AND payables.series_id IS NULL;
