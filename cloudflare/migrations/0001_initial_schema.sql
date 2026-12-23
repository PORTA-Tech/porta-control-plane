-- Cloudflare D1 / SQLite schema, ported from src/store/fleetPersistence.ts.
-- Initial schema draft. Validate with D1 migrations and application-level tests before production.

CREATE TABLE IF NOT EXISTS accounts (
      account_id TEXT PRIMARY KEY,
      primary_email TEXT NOT NULL,
      display_name TEXT NOT NULL,
      email_verified INTEGER NOT NULL,
      status TEXT NOT NULL,
      auth_provider TEXT NULL,
      last_login_at TEXT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

CREATE TABLE IF NOT EXISTS organizations (
      org_id TEXT PRIMARY KEY,
      org_name TEXT NOT NULL,
      org_slug TEXT NULL,
      plan_tier TEXT NOT NULL,
      billing_account_id TEXT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

CREATE TABLE IF NOT EXISTS memberships (
      membership_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES accounts (account_id) ON DELETE CASCADE,
      org_id TEXT NOT NULL REFERENCES organizations (org_id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      invited_at TEXT NULL,
      joined_at TEXT NULL,
      invited_by_account_id TEXT NULL REFERENCES accounts (account_id) ON DELETE SET NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (account_id, org_id)
    );

CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY,
      org_id TEXT NULL REFERENCES organizations (org_id) ON DELETE SET NULL,
      machine_name TEXT NOT NULL,
      device_display_name TEXT NOT NULL,
      platform TEXT NOT NULL,
      agent_version TEXT NOT NULL,
      status TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      current_account_id TEXT NULL REFERENCES accounts (account_id) ON DELETE SET NULL,
      revoked_at TEXT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_secret_hash TEXT NULL,
      device_secret_created_at_utc TEXT NULL
    );

CREATE TABLE IF NOT EXISTS device_credential_issuances (
      issuance_id TEXT PRIMARY KEY,
      device_id TEXT NOT NULL,
      account_id TEXT NULL,
      issued_at_utc TEXT NOT NULL,
      source TEXT NOT NULL,
      source_ip TEXT NULL,
      user_agent TEXT NULL,
      replaced_existing INTEGER NOT NULL DEFAULT 0
    );

CREATE TABLE IF NOT EXISTS consent_records (
      consent_id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      account_id TEXT NULL REFERENCES accounts (account_id) ON DELETE SET NULL,
      device_id TEXT NULL REFERENCES devices (device_id) ON DELETE SET NULL,
      org_id TEXT NULL REFERENCES organizations (org_id) ON DELETE SET NULL,
      consent_version TEXT NOT NULL,
      consent_state TEXT NOT NULL,
      telemetry_level TEXT NULL,
      consented_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

CREATE TABLE IF NOT EXISTS machine_summaries (
      machine_id TEXT PRIMARY KEY,
      machine_name TEXT NOT NULL,
      user_name TEXT NOT NULL,
      reported_at_utc TEXT NOT NULL,
      trust_tier TEXT NOT NULL,
      calibration_stage TEXT NOT NULL,
      capture_context TEXT NOT NULL,
      last_activity_utc TEXT NULL,
      payload_json TEXT NOT NULL,
      updated_at_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

CREATE TABLE IF NOT EXISTS machine_action_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      machine_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      intervention_id TEXT NOT NULL,
      action TEXT NOT NULL,
      action_category TEXT NOT NULL,
      decision_state TEXT NOT NULL,
      execution_state TEXT NOT NULL,
      verified_state TEXT NOT NULL,
      timestamp_utc TEXT NOT NULL,
      applied_at_utc TEXT NULL,
      error_code TEXT NULL,
      policy_id TEXT NOT NULL,
      what_changed TEXT NULL,
      how_to_undo TEXT NULL,
      payload_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (machine_id, intervention_id, timestamp_utc, action, execution_state, verified_state)
    );

CREATE TABLE IF NOT EXISTS auth_users (
      account_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_algo TEXT NOT NULL,
      role TEXT NOT NULL,
      source TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT NULL,
      auth_provider TEXT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT NULL
    );

CREATE TABLE IF NOT EXISTS auth_sessions (
      session_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      account_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      display_name TEXT NOT NULL,
      avatar_url TEXT NULL,
      auth_provider TEXT NULL,
      issued_at_utc TEXT NOT NULL,
      expires_at_utc TEXT NOT NULL,
      reauth_expires_at_utc TEXT NOT NULL,
      revoked_at_utc TEXT NULL,
      created_at_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      session_type TEXT NOT NULL DEFAULT 'access',
      refresh_family_id TEXT NULL
    );

CREATE TABLE IF NOT EXISTS auth_access_codes (
      id TEXT PRIMARY KEY,
      code_type TEXT NOT NULL CHECK (code_type IN ('signup', 'password_reset')),
      code TEXT NOT NULL,
      user_id TEXT NULL,
      created_by TEXT NOT NULL,
      created_at_utc TEXT NOT NULL,
      expires_at_utc TEXT NOT NULL,
      used_at_utc TEXT NULL
    );

CREATE INDEX IF NOT EXISTS idx_auth_access_codes_active
      ON auth_access_codes (code_type, code, expires_at_utc)
      WHERE used_at_utc IS NULL;

CREATE TABLE IF NOT EXISTS growth_events (
      event_id TEXT PRIMARY KEY,
      event_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      account_id TEXT NULL,
      user_id TEXT NULL,
      device_id TEXT NULL,
      org_id TEXT NULL,
      machine_id TEXT NULL,
      occurred_at_utc TEXT NOT NULL,
      source TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

CREATE TABLE IF NOT EXISTS account_active_day (
      account_id TEXT NOT NULL,
      activity_date DATE NOT NULL,
      first_activity_at_utc TEXT NOT NULL,
      last_activity_at_utc TEXT NOT NULL,
      last_machine_id TEXT NULL,
      source_count INTEGER NOT NULL CHECK (source_count >= 0),
      updated_at_utc TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (account_id, activity_date)
    );

CREATE TABLE IF NOT EXISTS digest_log (
      machine_id      TEXT        NOT NULL,
      account_id      TEXT,
      date_local      TEXT        NOT NULL,
      tracked_seconds INTEGER     NOT NULL DEFAULT 0,
      fired           INTEGER     NOT NULL DEFAULT 0,
      failure_reason  TEXT,
      sent_at_utc     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (machine_id, date_local)
    );

CREATE TABLE IF NOT EXISTS daily_stats (
      account_id                        TEXT        NOT NULL,
      date_local                        TEXT        NOT NULL,
      day_of_week                       INTEGER     NOT NULL,
      tracked_seconds                   REAL        NOT NULL DEFAULT 0,
      focus_seconds                     REAL        NOT NULL DEFAULT 0,
      focus_pct                         REAL        NOT NULL DEFAULT 0,
      focus_score                       REAL        NOT NULL DEFAULT 0,
      longest_streak_seconds            REAL        NOT NULL DEFAULT 0,
      distraction_seconds               REAL        NOT NULL DEFAULT 0,
      distraction_count                 INTEGER     NOT NULL DEFAULT 0,
      avg_distraction_duration_seconds  REAL        NOT NULL DEFAULT 0,
      context_switch_count              INTEGER     NOT NULL DEFAULT 0,
      overload_events                   INTEGER     NOT NULL DEFAULT 0,
      breaks_taken                      INTEGER     NOT NULL DEFAULT 0,
      breaks_suggested                  INTEGER     NOT NULL DEFAULT 0,
      social_media_loops                INTEGER     NOT NULL DEFAULT 0,
      social_media_seconds              REAL        NOT NULL DEFAULT 0,
      away_seconds                      REAL        NOT NULL DEFAULT 0,
      pressure_avg_pct                  REAL        NOT NULL DEFAULT 0,
      first_focus_utc                   TEXT,
      peak_pressure_utc                 TEXT,
      most_distracted_hour              INTEGER,
      created_at_utc                    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      top_apps TEXT,
      goal TEXT,
      midday_answer TEXT,
      labels_today INTEGER NOT NULL DEFAULT 0,
      labels_this_week INTEGER NOT NULL DEFAULT 0,
      labels_by_target TEXT,
      prompts_shown_today INTEGER NOT NULL DEFAULT 0,
      prompts_answered_today INTEGER NOT NULL DEFAULT 0,
      prompts_shown_week INTEGER NOT NULL DEFAULT 0,
      prompts_answered_week INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (account_id, date_local)
    );

CREATE TABLE IF NOT EXISTS weekly_digest_log (
      machine_id      TEXT        NOT NULL,
      account_id      TEXT,
      week_end_local  TEXT        NOT NULL,
      tracked_seconds INTEGER     NOT NULL DEFAULT 0,
      fired           INTEGER     NOT NULL DEFAULT 0,
      failure_reason  TEXT,
      sent_at_utc     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (machine_id, week_end_local)
    );

CREATE TABLE IF NOT EXISTS user_history (
      account_id              TEXT PRIMARY KEY,
      days_of_data            INTEGER     NOT NULL DEFAULT 0,
      consecutive_streak      INTEGER     NOT NULL DEFAULT 0,
      focus_trend             TEXT        NOT NULL DEFAULT 'stable',
      avg_focus_pct           REAL        NOT NULL DEFAULT 0,
      avg_focus_score         REAL        NOT NULL DEFAULT 0,
      avg_tracked_min         REAL        NOT NULL DEFAULT 0,
      avg_streak_min          REAL        NOT NULL DEFAULT 0,
      avg_pressure_pct        REAL        NOT NULL DEFAULT 0,
      avg_distraction_count   REAL        NOT NULL DEFAULT 0,
      avg_distraction_dur_min REAL        NOT NULL DEFAULT 0,
      avg_context_switches    REAL        NOT NULL DEFAULT 0,
      avg_breaks_taken        REAL        NOT NULL DEFAULT 0,
      avg_breaks_suggested    REAL        NOT NULL DEFAULT 0,
      best_focus_pct          REAL        NOT NULL DEFAULT 0,
      best_focus_score        REAL        NOT NULL DEFAULT 0,
      best_streak_min         REAL        NOT NULL DEFAULT 0,
      best_tracked_min        REAL        NOT NULL DEFAULT 0,
      best_streak_date        TEXT,
      best_focus_score_date   TEXT,
      dow_avg_focus_pct       TEXT        NOT NULL DEFAULT '{}',
      dow_avg_tracked_min     TEXT        NOT NULL DEFAULT '{}',
      dow_avg_focus_score     TEXT        NOT NULL DEFAULT '{}',
      weak_hour               INTEGER,
      strong_window_start          INTEGER,
      strong_window_end            INTEGER,
      avg_focus_episode_dur_min    REAL        NOT NULL DEFAULT 0,
      updated_at_utc               TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

CREATE TABLE IF NOT EXISTS message_rotation (
      account_id    TEXT        NOT NULL,
      message_key   TEXT        NOT NULL,
      shown_at_utc  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (account_id, message_key)
    );

CREATE TABLE IF NOT EXISTS machine_uptime_samples (
      machine_id             TEXT        NOT NULL,
      sampled_at_utc         TEXT NOT NULL,
      agent_running          INTEGER     NOT NULL DEFAULT 0,
      user_session_connected INTEGER     NOT NULL DEFAULT 0,
      activity_detected      INTEGER     NOT NULL DEFAULT 0,
      PRIMARY KEY (machine_id, sampled_at_utc)
    );

CREATE TABLE IF NOT EXISTS app_category_labels (
      token       TEXT        PRIMARY KEY,
      category    TEXT        NOT NULL,
      source      TEXT        NOT NULL,
      model_ver   TEXT        NULL,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

CREATE TABLE IF NOT EXISTS sent_reports (
      report_id         TEXT        PRIMARY KEY,
      account_id        TEXT        NOT NULL,
      device_id         TEXT        NOT NULL,
      machine_id        TEXT        NOT NULL,
      project_name      TEXT        NOT NULL,
      range_start_local TEXT        NOT NULL,
      range_end_local   TEXT        NOT NULL,
      recipient_email   TEXT        NOT NULL,
      recipient_name    TEXT        NOT NULL DEFAULT '',
      from_name         TEXT        NOT NULL DEFAULT '',
      reply_to          TEXT        NOT NULL DEFAULT '',
      total_hours       REAL NOT NULL DEFAULT 0,
      days_worked       INTEGER     NOT NULL DEFAULT 0,
      tasks_completed   INTEGER     NOT NULL DEFAULT 0,
      tasks_total       INTEGER     NOT NULL DEFAULT 0,
      lines_json        TEXT       NOT NULL,
      daily_json        TEXT       NOT NULL,
      requested_at_utc  TEXT NOT NULL,
      sent_at_utc       TEXT NULL,
      send_state        TEXT        NOT NULL DEFAULT 'pending',
      send_error        TEXT        NOT NULL DEFAULT '',
      page_token         TEXT        NULL,
      page_html          TEXT        NOT NULL DEFAULT '',
      summary            TEXT        NOT NULL DEFAULT ''
    );

CREATE UNIQUE INDEX IF NOT EXISTS idx_accounts_primary_email
      ON accounts (primary_email);

CREATE UNIQUE INDEX IF NOT EXISTS idx_organizations_org_slug
      ON organizations (org_slug)
      WHERE org_slug IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_memberships_account_id
      ON memberships (account_id);

CREATE INDEX IF NOT EXISTS idx_memberships_org_id
      ON memberships (org_id);

CREATE INDEX IF NOT EXISTS idx_devices_org_id
      ON devices (org_id);

CREATE INDEX IF NOT EXISTS idx_devices_current_account_id
      ON devices (current_account_id);

CREATE INDEX IF NOT EXISTS idx_devices_last_seen_at
      ON devices (last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_device_credential_issuances_device_id
      ON device_credential_issuances (device_id, issued_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_consent_records_account_id
      ON consent_records (account_id);

CREATE INDEX IF NOT EXISTS idx_consent_records_device_id
      ON consent_records (device_id);

CREATE INDEX IF NOT EXISTS idx_consent_records_org_id
      ON consent_records (org_id);

CREATE INDEX IF NOT EXISTS idx_machine_summaries_reported_at
      ON machine_summaries (reported_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_machine_summaries_trust_calibration
      ON machine_summaries (trust_tier, calibration_stage);

CREATE INDEX IF NOT EXISTS idx_machine_summaries_capture_context
      ON machine_summaries (capture_context);

CREATE INDEX IF NOT EXISTS idx_machine_action_events_machine_ts
      ON machine_action_events (machine_id, timestamp_utc DESC);

CREATE INDEX IF NOT EXISTS idx_machine_action_events_execution
      ON machine_action_events (execution_state, verified_state, timestamp_utc DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_users_user_id_lower
      ON auth_users (LOWER(user_id));

CREATE INDEX IF NOT EXISTS idx_auth_users_source_status
      ON auth_users (source, status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_sessions_token_hash
      ON auth_sessions (token_hash);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_account_id
      ON auth_sessions (account_id, expires_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user_id
      ON auth_sessions (LOWER(user_id), expires_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_active_expiry
      ON auth_sessions (expires_at_utc ASC, reauth_expires_at_utc ASC)
      WHERE revoked_at_utc IS NULL;

CREATE INDEX IF NOT EXISTS idx_auth_sessions_refresh_family
      ON auth_sessions (refresh_family_id)
      WHERE refresh_family_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_events_event_key
      ON growth_events (event_key);

CREATE INDEX IF NOT EXISTS idx_growth_events_account_ts
      ON growth_events (account_id, occurred_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_growth_events_user_ts
      ON growth_events (LOWER(user_id), occurred_at_utc DESC)
      WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_growth_events_type_ts
      ON growth_events (event_type, occurred_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_account_active_day_date
      ON account_active_day (activity_date DESC);

CREATE INDEX IF NOT EXISTS idx_account_active_day_last_activity
      ON account_active_day (last_activity_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_daily_stats_account_date
      ON daily_stats (account_id, date_local DESC);

CREATE INDEX IF NOT EXISTS idx_daily_stats_account_dow
      ON daily_stats (account_id, day_of_week);

CREATE INDEX IF NOT EXISTS idx_daily_stats_date
      ON daily_stats (date_local);

CREATE INDEX IF NOT EXISTS idx_digest_log_account_date
      ON digest_log (account_id, date_local);

CREATE INDEX IF NOT EXISTS idx_weekly_digest_log_account_week
      ON weekly_digest_log (account_id, week_end_local);

CREATE INDEX IF NOT EXISTS idx_message_rotation_account
      ON message_rotation (account_id, shown_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_uptime_machine_time
      ON machine_uptime_samples (machine_id, sampled_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_app_category_labels_source
      ON app_category_labels (source);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sent_reports_page_token
      ON sent_reports (page_token) WHERE page_token IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sent_reports_account
      ON sent_reports (account_id, requested_at_utc DESC);


CREATE TABLE IF NOT EXISTS app_category_worker_state (
  state_key TEXT PRIMARY KEY,
  day_key TEXT NOT NULL,
  calls_today INTEGER NOT NULL DEFAULT 0 CHECK (calls_today >= 0)
);

CREATE TABLE IF NOT EXISTS narrative_daily_budget (
  account_id TEXT NOT NULL,
  date_local TEXT NOT NULL,
  calls_count INTEGER NOT NULL DEFAULT 0 CHECK (calls_count >= 0),
  PRIMARY KEY (account_id, date_local)
);

CREATE TABLE IF NOT EXISTS narrative_line_cache (
  account_id TEXT NOT NULL,
  date_local TEXT NOT NULL,
  kind TEXT NOT NULL,
  line TEXT NOT NULL,
  created_at_utc TEXT NOT NULL,
  PRIMARY KEY (account_id, date_local, kind)
);

CREATE TABLE IF NOT EXISTS agent_presence (
  agent_id TEXT PRIMARY KEY,
  last_heartbeat_utc TEXT NOT NULL,
  heartbeat_count INTEGER NOT NULL DEFAULT 0 CHECK (heartbeat_count >= 0),
  last_note TEXT NULL,
  config_seq INTEGER NOT NULL DEFAULT 0,
  config_version TEXT NOT NULL DEFAULT '',
  signature_validity INTEGER NOT NULL DEFAULT 0,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_presence_heartbeat ON agent_presence(last_heartbeat_utc DESC);

CREATE TABLE IF NOT EXISTS weekly_digest_claims (
  account_id TEXT NOT NULL,
  week_end_local TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','sent','failed')),
  claimed_at_utc TEXT NOT NULL,
  sent_at_utc TEXT NULL,
  failure_reason TEXT NULL,
  PRIMARY KEY (account_id, week_end_local)
);

CREATE TABLE IF NOT EXISTS daily_digest_claims (
  account_id TEXT NOT NULL,
  date_local TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','sent','failed')),
  claimed_at_utc TEXT NOT NULL,
  sent_at_utc TEXT NULL,
  failure_reason TEXT NULL,
  PRIMARY KEY (account_id, date_local)
);
