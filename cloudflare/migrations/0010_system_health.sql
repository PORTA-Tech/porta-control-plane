CREATE TABLE IF NOT EXISTS system_api_samples (
  sample_id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp_ms INTEGER NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  duration_ms REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_system_api_samples_time ON system_api_samples(timestamp_ms);

CREATE TABLE IF NOT EXISTS system_ui_samples (
  sample_id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp_ms INTEGER NOT NULL,
  render_latency_ms_p95 REAL NULL,
  chart_render_failures REAL NULL,
  refresh_total REAL NULL,
  refresh_failed REAL NULL,
  last_refresh_duration_ms REAL NULL,
  data_coverage_pct REAL NULL,
  memory_usage_mb REAL NULL
);
CREATE INDEX IF NOT EXISTS idx_system_ui_samples_time ON system_ui_samples(timestamp_ms);

CREATE TABLE IF NOT EXISTS system_stream_transitions (
  transition_id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp_ms INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('drop','reconnect'))
);
CREATE INDEX IF NOT EXISTS idx_system_stream_transitions_time ON system_stream_transitions(timestamp_ms);

CREATE TABLE IF NOT EXISTS system_stream_age_samples (
  sample_id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp_ms INTEGER NOT NULL,
  age_seconds REAL NULL
);
CREATE INDEX IF NOT EXISTS idx_system_stream_age_samples_time ON system_stream_age_samples(timestamp_ms);

CREATE TABLE IF NOT EXISTS system_stream_state (
  state_id TEXT PRIMARY KEY CHECK (state_id='current'),
  last_state TEXT NOT NULL CHECK (last_state IN ('CONNECTED','STALE','DISCONNECTED')),
  updated_at_ms INTEGER NOT NULL
);
