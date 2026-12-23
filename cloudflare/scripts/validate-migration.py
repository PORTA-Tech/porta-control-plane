from pathlib import Path
import sqlite3

migration = Path(__file__).resolve().parents[1] / "migrations" / "0001_initial_schema.sql"
sql = migration.read_text(encoding="utf-8")
db = sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys = ON")
db.executescript(sql)
tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
expected = {
    "accounts", "organizations", "memberships", "devices",
    "device_credential_issuances", "consent_records", "machine_summaries",
    "machine_action_events", "auth_users", "auth_sessions", "auth_access_codes", "growth_events",
    "account_active_day", "digest_log", "daily_stats", "weekly_digest_log",
    "user_history", "message_rotation", "machine_uptime_samples",
    "app_category_labels", "sent_reports"
}
missing = expected - tables
if missing:
    raise SystemExit(f"Missing D1 tables: {sorted(missing)}")
print(f"SQLite migration OK: {len(expected)} expected tables created.")
