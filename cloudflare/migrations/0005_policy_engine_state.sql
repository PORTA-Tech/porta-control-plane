CREATE TABLE IF NOT EXISTS policy_engine_runtime_state (
  state_id TEXT PRIMARY KEY CHECK (state_id = 'current'),
  state_json TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS signed_intervention_commands (
  command_id TEXT PRIMARY KEY,
  policy_id TEXT NOT NULL,
  target_service TEXT NOT NULL,
  action TEXT NOT NULL,
  parameters_json TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  state_version INTEGER NOT NULL,
  signature_input_hash TEXT NOT NULL,
  signature_json TEXT NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signed_intervention_commands_service_issued
  ON signed_intervention_commands (target_service, issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_signed_intervention_commands_policy_issued
  ON signed_intervention_commands (policy_id, issued_at DESC);
