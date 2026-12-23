-- Durable operator audit events and transactional outbox for Cloudflare D1.
CREATE TABLE IF NOT EXISTS operator_audit_events (
  event_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  occurred_at_utc TEXT NOT NULL,
  metadata_json TEXT NULL,
  created_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_operator_audit_events_time
  ON operator_audit_events (occurred_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_operator_audit_events_actor
  ON operator_audit_events (actor_id, occurred_at_utc DESC);

CREATE TABLE IF NOT EXISTS audit_outbox (
  outbox_id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  topic TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  delivered_at_utc TEXT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_outbox_pending
  ON audit_outbox (created_at_utc)
  WHERE delivered_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS audit_dispatch_log (
  dispatch_id TEXT PRIMARY KEY,
  outbox_id TEXT NOT NULL UNIQUE,
  dedupe_key TEXT NOT NULL UNIQUE,
  topic TEXT NOT NULL,
  dispatched_at_utc TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_dispatch_log_time
  ON audit_dispatch_log (dispatched_at_utc DESC);

CREATE TABLE IF NOT EXISTS security_sensitive_policy (
  policy_id TEXT PRIMARY KEY CHECK (policy_id = 'global'),
  reauth_window_minutes INTEGER NOT NULL CHECK (reauth_window_minutes >= 1),
  require_2fa_override INTEGER NOT NULL DEFAULT 0,
  sensitive_actions_json TEXT NOT NULL,
  updated_at_utc TEXT NULL
);

CREATE TABLE IF NOT EXISTS audit_alert_history (
  history_id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL,
  alert_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
  status TEXT NOT NULL CHECK (status IN ('active', 'resolved')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  target_service TEXT NOT NULL,
  correlation_id TEXT NOT NULL,
  threshold TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_alert_history_alert
  ON audit_alert_history (alert_id, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS audit_decision_traces (
  trace_id TEXT PRIMARY KEY,
  correlation_id TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  state_version INTEGER NOT NULL,
  target_service TEXT NOT NULL,
  metrics_snapshot_json TEXT NOT NULL,
  condition_result INTEGER NOT NULL,
  action_decision TEXT NOT NULL,
  action_parameters_json TEXT NOT NULL,
  confidence_score REAL NOT NULL,
  triggered_by TEXT NOT NULL,
  signature_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_decision_traces_time
  ON audit_decision_traces (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_decision_traces_correlation
  ON audit_decision_traces (correlation_id);

CREATE TABLE IF NOT EXISTS audit_metrics (
  metric_key TEXT PRIMARY KEY,
  metric_name TEXT NOT NULL,
  value REAL NOT NULL,
  labels_json TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_metrics_name
  ON audit_metrics (metric_name);

CREATE TABLE IF NOT EXISTS config_ledger (
  ledger_id TEXT PRIMARY KEY,
  config_seq INTEGER NOT NULL,
  record_json TEXT NOT NULL,
  hash TEXT NOT NULL,
  applied_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_config_ledger_applied
  ON config_ledger (applied_at_utc, ledger_id);
CREATE INDEX IF NOT EXISTS idx_config_ledger_seq
  ON config_ledger (config_seq);

CREATE TABLE IF NOT EXISTS config_runtime_state (
  state_id TEXT PRIMARY KEY CHECK (state_id = 'current'),
  current_config_seq INTEGER NOT NULL,
  current_config_version TEXT NOT NULL,
  previous_config_seq INTEGER NULL,
  previous_config_version TEXT NULL,
  current_config_issuer_id TEXT NULL,
  current_config_expires_at_utc TEXT NULL,
  current_config_signature_valid INTEGER NOT NULL DEFAULT 0,
  applied_at_utc TEXT NULL
);

CREATE TABLE IF NOT EXISTS rollout_runtime_state (
  state_id TEXT PRIMARY KEY CHECK (state_id = 'current'),
  rollout_state TEXT NOT NULL CHECK (rollout_state IN ('IDLE','PROMOTING','MONITORING','HALTED','ROLLED_BACK','COOLDOWN')),
  cooldown_until_utc TEXT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rollout_transitions (
  transition_id TEXT PRIMARY KEY,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  at_utc TEXT NOT NULL,
  changed INTEGER NOT NULL,
  idempotent INTEGER NOT NULL,
  accepted INTEGER NOT NULL,
  error_code TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_rollout_transitions_time
  ON rollout_transitions (at_utc DESC);

CREATE TABLE IF NOT EXISTS rollout_validation_reports (
  report_id TEXT PRIMARY KEY CHECK (report_id = 'current'),
  report_json TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
