from pathlib import Path
import re
import sqlite3

root = Path(__file__).resolve().parents[2]
migrations_dir = root / "cloudflare" / "migrations"
initial_migration = migrations_dir / "0001_initial_schema.sql"
postgres_schema = root / "src" / "store" / "fleetPersistence.ts"
sql = initial_migration.read_text(encoding="utf-8")
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
for migration_file in sorted(migrations_dir.glob("*.sql")):
    db.executescript(migration_file.read_text(encoding="utf-8"))
tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
expected = {
    "accounts", "organizations", "memberships", "devices",
    "device_credential_issuances", "consent_records", "machine_summaries",
    "machine_action_events", "auth_users", "auth_sessions", "auth_access_codes", "growth_events",
    "account_active_day", "digest_log", "daily_stats", "weekly_digest_log",
    "user_history", "message_rotation", "machine_uptime_samples",
    "app_category_labels", "sent_reports", "rbac_assignments", "operator_audit_events",
    "audit_outbox", "audit_dispatch_log", "security_sensitive_policy", "audit_alert_history",
    "audit_decision_traces", "audit_metrics", "config_ledger", "config_runtime_state",
    "rollout_runtime_state", "rollout_transitions", "rollout_validation_reports", "adapter_runtime_state",
    "policy_engine_runtime_state", "signed_intervention_commands", "policy_engine_execution_lock",
    "slo_metric_samples", "slo_gate_state", "slo_evaluation_lock",
    "cohort_trend_samples", "cohort_regression_events", "cohort_evaluation_lock",
    "experiments", "experiment_lifecycle_events", "experiment_evaluation_lock",
    "system_api_samples", "system_ui_samples", "system_stream_transitions",
    "system_stream_age_samples", "system_stream_state", "system_health_evaluation_lock"
}
missing = expected - tables
if missing:
    raise SystemExit(f"Missing D1 tables: {sorted(missing)}")


def parse_ddl(source: str):
    parsed = {}
    table_pattern = re.compile(
        r"CREATE TABLE IF NOT EXISTS\s+([a-z_][a-z0-9_]*)\s*\(([\s\S]*?)\n\s*\);",
        re.IGNORECASE,
    )
    for match in table_pattern.finditer(source):
        table_name, body = match.group(1).lower(), match.group(2)
        columns = set()
        for line in body.splitlines():
            line = line.strip().rstrip(",")
            column = re.match(r"([a-z_][a-z0-9_]*)\s+", line, re.IGNORECASE)
            if not column:
                continue
            name = column.group(1).lower()
            if name.upper() not in {"PRIMARY", "FOREIGN", "UNIQUE", "CHECK", "CONSTRAINT"}:
                columns.add(name)
        parsed[table_name] = columns
    for table_name, column_name in re.findall(
        r"ALTER TABLE\s+([a-z_][a-z0-9_]*)[\s\S]*?ADD COLUMN(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)",
        source,
        re.IGNORECASE,
    ):
        parsed.setdefault(table_name.lower(), set()).add(column_name.lower())
    indexes = set(re.findall(
        r"CREATE (?:UNIQUE )?INDEX IF NOT EXISTS\s+([a-z_][a-z0-9_]*)",
        source,
        re.IGNORECASE,
    ))
    return parsed, indexes


postgres_sql = postgres_schema.read_text(encoding="utf-8")
pg_tables, pg_indexes = parse_ddl(postgres_sql)
d1_tables, d1_indexes = parse_ddl(sql)
missing_tables = set(pg_tables) - set(d1_tables)
missing_columns = {
    table: sorted(columns - d1_tables.get(table, set()))
    for table, columns in pg_tables.items()
    if columns - d1_tables.get(table, set())
}
missing_indexes = pg_indexes - d1_indexes
if missing_tables or missing_columns or missing_indexes:
    raise SystemExit(
        "Postgres-to-D1 structural schema parity failed: "
        f"missing tables={sorted(missing_tables)}, "
        f"missing columns={missing_columns}, "
        f"missing indexes={sorted(missing_indexes)}"
    )

print(
    f"SQLite migration OK: {len(expected)} expected D1 tables created; "
    f"Postgres parity OK: {len(pg_tables)} tables, "
    f"{sum(len(columns) for columns in pg_tables.values())} columns, "
    f"{len(pg_indexes)} indexes represented."
)
