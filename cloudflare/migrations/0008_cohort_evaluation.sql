CREATE TABLE IF NOT EXISTS cohort_trend_samples (
  sample_id TEXT PRIMARY KEY,
  cohort_id TEXT NOT NULL,
  sampled_at_ms INTEGER NOT NULL,
  error_rate_pct REAL NOT NULL,
  p99_latency_ms REAL NOT NULL,
  degradation_rate_pct REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cohort_trend_samples_cohort_time
  ON cohort_trend_samples (cohort_id, sampled_at_ms);
CREATE TABLE IF NOT EXISTS cohort_regression_events (
  event_id TEXT PRIMARY KEY,
  active_key TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  type TEXT NOT NULL,
  cohort_id TEXT NOT NULL,
  baseline_cohort_id TEXT NOT NULL,
  metric TEXT NOT NULL,
  delta REAL NOT NULL,
  threshold REAL NOT NULL,
  severity TEXT NOT NULL,
  confidence TEXT NOT NULL,
  machine_count INTEGER NOT NULL,
  window TEXT NOT NULL,
  triggered_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT NOT NULL,
  resolved_at TEXT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cohort_active_event_key
  ON cohort_regression_events (active_key) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS idx_cohort_regression_recent
  ON cohort_regression_events (last_seen_at DESC);

CREATE TABLE IF NOT EXISTS cohort_evaluation_lock (
  lock_id TEXT PRIMARY KEY CHECK (lock_id = 'cohort-evaluation'),
  owner_token TEXT,
  lease_until_utc TEXT
);
INSERT OR IGNORE INTO cohort_evaluation_lock (lock_id, owner_token, lease_until_utc)
VALUES ('cohort-evaluation', NULL, NULL);
