CREATE TABLE IF NOT EXISTS policy_engine_execution_lock (
  lock_id TEXT PRIMARY KEY CHECK (lock_id = 'policy-engine'),
  owner_token TEXT,
  lease_until_utc TEXT
);
INSERT OR IGNORE INTO policy_engine_execution_lock (lock_id, owner_token, lease_until_utc)
VALUES ('policy-engine', NULL, NULL);
