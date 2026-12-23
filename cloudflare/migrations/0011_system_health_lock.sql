CREATE TABLE IF NOT EXISTS system_health_evaluation_lock (
  lock_id TEXT PRIMARY KEY CHECK (lock_id = 'system-health-evaluation'),
  owner_token TEXT NULL,
  lease_until_utc TEXT NULL
);
INSERT OR IGNORE INTO system_health_evaluation_lock (lock_id, owner_token, lease_until_utc)
VALUES ('system-health-evaluation', NULL, NULL);
