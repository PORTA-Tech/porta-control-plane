CREATE TABLE IF NOT EXISTS slo_metric_samples (
  sample_id TEXT PRIMARY KEY,
  cohort_id TEXT NOT NULL,
  sampled_at_ms INTEGER NOT NULL,
  window_start_utc TEXT NOT NULL,
  window_end_utc TEXT NOT NULL,
  metrics_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_slo_metric_samples_cohort_time
  ON slo_metric_samples (cohort_id, sampled_at_ms);
CREATE TABLE IF NOT EXISTS slo_gate_state (
  cohort_id TEXT PRIMARY KEY,
  tripped INTEGER NOT NULL,
  healthy_since_ms INTEGER NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS slo_evaluation_lock (
  lock_id TEXT PRIMARY KEY CHECK (lock_id = 'slo-evaluation'),
  owner_token TEXT,
  lease_until_utc TEXT
);
INSERT OR IGNORE INTO slo_evaluation_lock (lock_id, owner_token, lease_until_utc)
VALUES ('slo-evaluation', NULL, NULL);
