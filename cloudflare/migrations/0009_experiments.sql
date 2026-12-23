CREATE TABLE IF NOT EXISTS experiments (
  experiment_id TEXT PRIMARY KEY,
  runtime_key TEXT NOT NULL UNIQUE,
  definition_json TEXT NOT NULL,
  last_verdict TEXT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'stop_recommended', 'stopped')),
  events_json TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiments_state_updated
  ON experiments (state, updated_at_utc DESC);

CREATE TABLE IF NOT EXISTS experiment_lifecycle_events (
  event_id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('ExperimentStarted', 'ExperimentUpdated', 'ExperimentVerdictChanged', 'ExperimentStopped')),
  occurred_at_utc TEXT NOT NULL,
  message TEXT NOT NULL,
  verdict TEXT NULL,
  actor_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiment_events_experiment_time
  ON experiment_lifecycle_events (experiment_id, occurred_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_experiment_events_time
  ON experiment_lifecycle_events (occurred_at_utc DESC);

CREATE TABLE IF NOT EXISTS experiment_evaluation_lock (
  lock_id TEXT PRIMARY KEY CHECK (lock_id = 'experiment-evaluation'),
  owner_token TEXT NULL,
  lease_until_utc TEXT NULL
);
INSERT OR IGNORE INTO experiment_evaluation_lock (lock_id, owner_token, lease_until_utc)
VALUES ('experiment-evaluation', NULL, NULL);
