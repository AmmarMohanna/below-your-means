-- Device credentials stay local to each deployment and are not part of exports.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  auth_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_test_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS push_deliveries (
  subscription_id INTEGER NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  reminder_id INTEGER NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  claim_token TEXT,
  last_status INTEGER,
  PRIMARY KEY (subscription_id, reminder_id, due_at)
);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_retry
  ON push_deliveries(sent_at, next_attempt_at, lease_until);
