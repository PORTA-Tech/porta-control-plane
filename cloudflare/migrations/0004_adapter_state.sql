CREATE TABLE IF NOT EXISTS adapter_runtime_state (
  state_id TEXT PRIMARY KEY CHECK (state_id = 'current'),
  controls_json TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
