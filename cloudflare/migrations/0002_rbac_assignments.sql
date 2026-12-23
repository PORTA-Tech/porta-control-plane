CREATE TABLE IF NOT EXISTS rbac_assignments (
  assignment_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'auditor', 'developer', 'viewer')),
  scope TEXT NOT NULL CHECK (scope IN ('fleet', 'agent')),
  scope_id TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  assigned_by TEXT NOT NULL,
  expires_at TEXT,
  reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_rbac_assignments_user_scope
  ON rbac_assignments(user_id, scope, assigned_at DESC);
CREATE INDEX IF NOT EXISTS idx_rbac_assignments_expiry
  ON rbac_assignments(expires_at);