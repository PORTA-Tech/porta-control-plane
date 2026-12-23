# Cloudflare migration inventory

This branch is a staging area. The production `main` branch and the existing Render deployment are not changed by this work.

## Current control-plane scope

The existing service is an Express/Node application with 25 mounted route/controller groups, PostgreSQL persistence, file-backed runtime/audit state, and two recurring background workers.

The current PostgreSQL schema defines 20 tables and 39 indexes in `src/store/fleetPersistence.ts`. The tables cover accounts, organizations, memberships, devices and device credentials, consent, machine summaries/actions, authentication users/sessions, growth events, activity days, digest logs/statistics, user history, message rotation, uptime samples, app-category labels, sent reports, scoped RBAC assignments, operator audit/outbox records, config and rollout state, validation reports, and adapter runtime controls.

A schema inventory comparison against the current PostgreSQL DDL confirms that all 20 PostgreSQL table names and all declared columns (including later `ALTER TABLE ADD COLUMN` additions) are represented in `0001_initial_schema.sql`; all 39 named PostgreSQL indexes, including unique indexes, are also present (D1 has additional staging-specific tables and indexes). This structural comparison now runs in the Cloudflare migration workflow whenever either schema changes. It is not proof of data migration, exact constraint/transaction parity, or runtime behavior.

## Cloudflare target

- **Workers**: HTTP API runtime; retain the existing route contracts.
- **D1**: relational persistence, replacing PostgreSQL and the current file-backed stores.
- **Cron Triggers**: replace the in-process `setInterval` digest/category workers.
- **Secrets / environment bindings**: replace `process.env` and local PEM-file configuration.
- **R2**: only if a future object/file workload needs blob storage; frozen report HTML can remain in D1 initially.
- **Resend / Anthropic**: call their HTTP APIs from the Worker runtime, preserving existing send and summarization boundaries.

## Migration constraints

1. Keep report IDs, page tokens, frozen HTML, and send state intact. The report token is the access control for public report pages.
2. Preserve the report claim-before-send idempotency guarantee. A duplicate report ID must never cause a second email.
3. Preserve deletion semantics for sent reports, including recipient data.
4. Preserve auth/session/device credential hashes and revocation history.
5. Preserve audit integrity and durable outbox behavior; do not silently replace these with ephemeral Worker memory.
6. Preserve all fleet, policy, growth, digest, and Operations Console endpoints—not only report routes.
7. Do not delete, truncate, or overwrite Render data. Export, verify, import, and test before any DNS or production cutover.
8. D1 uses SQLite, not PostgreSQL. SQL placeholders, transaction boundaries, JSON handling, date/time handling, uniqueness, and conflict behavior must be ported and tested explicitly.

## Known runtime incompatibilities

- `express` / Node server startup and `app.listen` do not directly constitute a Workers entry point.
- `pg.Pool` and PostgreSQL-specific SQL must be replaced with D1 bindings and SQLite-compatible queries.
- `node:fs` stores and filesystem-based configuration/identity must move to durable D1/R2 storage or Worker bindings/secrets.
- The two in-process recurring workers must become scheduled/background Worker jobs with idempotent execution.
- Node-specific build metadata and crypto/filesystem usage require Worker-runtime review.

## Work sequence

1. Complete route, store, SQL, filesystem, and test inventory.
2. Create and validate the D1 schema/migrations.
3. Introduce a Worker entry point and D1 data-access layer behind tested interfaces.
4. Port stores and file-backed state with behavioral tests.
5. Port routes and scheduled jobs.
6. Export and import a verified production snapshot.
7. Run end-to-end tests against staging, then cut over only after explicit approval.

This inventory is not a claim that the application has already been ported or deployed to Cloudflare.


## Staging Worker scaffold (not production-ready)

The branch contains a Fetch API Worker, a D1 schema migration, D1 data-access modules, and a dedicated GitHub Actions validation workflow. The Worker currently exposes:

- `GET /health`
- `GET /r/:token` for sent reports
- `POST /api/device/register`
- `POST /api/device/link-account`
- `POST /api/device/unlink-account`
- `POST /api/device/issue-credential`
- `POST /api/agent/daily-stats` for D1 daily-stat upserts and best-effort user-history recomputation
- `GET /api/agent/user-context` for account/device-scoped profile and history context
- `POST /api/agent/categories/resolve` for D1-backed coarse app-category lookup and pending queue
- `POST /api/agent/heartbeat`, `POST /api/agent/telemetry`, and `GET /api/agent/presence` for durable D1-backed presence and atomic heartbeat counters
- `POST /api/agent/machine-summary` for validated machine inventory, D1 summary upsert, throttled uptime samples, and trusted machine-install/active-day/activation growth processing (joined operator read surfaces now cover summary/detail/actions, uptime, and daily stats; full DTO parity remains outstanding)
- `POST /api/agent/action-events` for device-authenticated, idempotent action-event writes with per-batch device-profile reconciliation
- `/api/reports/*` for sender lookup, summary, preview, send, and deletion
- `POST /api/auth/login`, `POST /api/auth/register`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/reauth`, `PATCH /api/auth/profile`, `POST /api/auth/change-password`, `POST /api/auth/forgot-password/reset`, and `GET /api/auth/access-help`, plus `GET /api/auth/users`
- Admin-only `POST /api/auth/admin/signup-code`, `POST /api/auth/admin/password-reset-code`, and `GET /api/auth/admin/codes`
- `/v1/me`, `/v1/me/profile`, `/v1/me/organizations`, `/v1/me/devices`, self-service device revoke/unlink, and admin account/device/organization identity reads and device actions
- D1-backed operator reads for `/v1/nodes/snapshot`, machine summary/detail/actions, recent actions, uptime, daily stats, digest logs, growth summary/series/cohort/user-journey analytics, and adapter controls/observability/promotion/replay
- Operator API authentication supports bearer sessions and the existing `x-operator-id` / `x-operator-role` / `x-operator-key` header mode. Configure `PORTA_OPERATOR_KEY` as a Cloudflare secret for staging; the centralized route policy denies unknown routes and enforces role and recent-reauth rules.

Unported endpoints fail closed with HTTP 501. This list is a partial migration, not route parity with Express. Account workspace/legal-consent creation and broader admin user-management routes remain incomplete. Operator header-key authentication and centralized route-level RBAC are now implemented for the `/v1` surface; unported handlers remain fail-closed.

The Wrangler configuration is strict JSON stored with a `.jsonc` extension and is validated in CI. Before a staging deployment, create a D1 database and replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc`; then apply the migration using Wrangler. Configure staging-only secrets before testing email or AI summarization. Do not import production data or route production traffic yet.

The branch-specific workflow runs Cloudflare Vitest tests, TypeScript checking, SQLite schema validation, and Wrangler configuration JSON validation. A green workflow validates those checks only; it does not establish full route parity, successful Cloudflare deployment, or production readiness.


### Authentication persistence port (in progress)

`src/authSessions.ts` now contains the D1-side session operations: create, lookup by SHA-256 token hash, update, single-session revocation, and refresh-family revocation. The D1 implementation uses Web Crypto rather than Node's `node:crypto`, and stores no plaintext bearer token. Tests cover token hashing, lookup, and revocation behaviour.

The Express auth controller equivalents for login, refresh, logout, current-session lookup, reauthentication, profile update, and password change are now wired through the staging Worker. Account activation/growth events, broader admin user-management routes, and full RBAC parity remain incomplete. `src/passwords.ts` now implements the existing `scrypt-v1` format using Workers' native `node:crypto` scrypt support, with the same 16-byte salt, 64-byte derived key, and explicit Node-compatible parameters (N=16384, r=8, p=1). A fixed compatibility test vector and hash/verify tests are included. CI must pass these tests, and the deployed Worker runtime must be exercised before the implementation is considered validated. The login route is wired in the staging Worker, but it is not production-ready: RBAC role resolution, account activation/active-day growth processing, admin user-management, and remaining auth endpoints still need to be ported and tested. The existing scrypt work factor is intentionally not weakened to fit a hosting tier. Cloudflare Workers Free has a 10 ms CPU limit per request, so the native scrypt operation must be measured in a real Worker; authentication may require Workers Paid or a separate authentication runtime if it exceeds that limit.


The D1 user-record module (`src/authUsers.ts`) now ports user lookup, listing, create, profile/status update, and password-hash update operations. It deliberately accepts an already-derived password hash instead of hashing passwords itself. That separation prevents accidentally replacing the existing `scrypt-v1` password format with an incompatible algorithm during the database migration. The D1 auth routes now cover login, registration, refresh rotation, logout, current-session lookup, reauthentication, profile update, password change, password reset, signup/password-reset code generation and consumption, and admin-only code listing. Login/registration also create the account's personal starter workspace, owner membership, and account-legal consent record, matching the existing identity materialization flow. Password hashes retain the existing `scrypt-v1` format; bearer and device tokens are stored only as SHA-256 hashes. Tests cover the route and persistence behavior. Full auth lifecycle parity is still incomplete: growth events/account activation, role assignment resolution, rate limiting, and admin user-management remain to be ported and tested.


### Device storage port (in progress)

The D1 branch now includes:

- `src/deviceCredentials.ts`: cryptographically random 256-bit base64url device secrets, SHA-256 hashing and verification using Web Crypto, credential rotation/revocation, and best-effort issuance audit logging.
- `src/devices.ts`: D1 device profile upsert, lookup, account/organization listing, and deletion.
- `src/deviceCredentials.test.ts`: tests secret format, SHA-256 verification and malformed-hash rejection.

These modules are not yet wired into the Worker authentication routes. The API controllers still need to be ported, including the exact bootstrap/account-session authorization checks and the one-time plaintext-secret response. Tests are authored but not run here.


The device-auth policy layer is now ported in `src/deviceAuth.ts`. It preserves the existing rollout behaviour: `PORTA_DEVICE_AUTH_MODE` defaults to `log` (missing credentials do not lock out existing agents), while `enforce` rejects requests without a valid device credential. Account access checks also verify that the authenticated device is linked to the requested account. Tests cover log/enforce behaviour and the missing-credential account-access case.

The Worker still does not expose the production device endpoints. Porting the middleware logic is not equivalent to completing controller routes, bootstrap credential issuance, account linking, request validation, and all route-specific authorization.


### Device registration endpoint (partial route port)

The Worker now exposes `POST /api/device/register` using the D1 device profile and credential modules. It preserves the important boot-time behaviour: registration does not require a signed-in user, an existing device link is retained, and a plaintext credential is returned only once for a linked, non-revoked device on a credential-capable agent version (or an explicit capability flag). Existing credentials are not rotated by a reboot/registration call. Credential issuance audit records are best-effort, matching the current service.

The route is intentionally only a partial port of the Express controller. Device capture-consent synchronization and its lifecycle growth events are not yet wired into this Worker route. The account-session routes (`link-account`, `unlink-account`, and `issue-credential`) are also not exposed: they require the remaining account, organization, membership, consent, and session middleware/controller behaviour to be ported first. Do not treat device identity migration as complete.


### Account-scoped device identity routes (in progress)

The Worker now also exposes the following session-protected routes:

- `POST /api/device/link-account`: requires a valid bearer session, requires the body account ID to equal the session account, and checks that the account and organization exist and that the account has an active membership.
- `POST /api/device/unlink-account`: requires a valid bearer session and always scopes the unlink to the session account, even if the caller omits `accountId`.
- `POST /api/device/issue-credential`: requires a valid bearer session, checks device ownership and revoked state, rotates the credential, and records issuance history.

The D1 identity store now covers account/organization lookup, membership lookup/upsert, and consent persistence. Device registration also synchronizes a device-capture consent record when the supplied account/org matches the existing device link and the membership is active.

Remaining identity work includes full account-auth lifecycle routes (registration/login/refresh/password reset/profile), account materialization and workspace provisioning, lifecycle growth events, device revoke routes, admin identity views, and the full consent/growth audit semantics. The session endpoint uses the already-ported session hash store, but login cannot be enabled until the existing scrypt password format is ported and verified.

### Automated validation setup

A branch-specific GitHub Actions workflow now runs the Cloudflare Vitest suite, TypeScript checking, and SQLite execution of the D1 schema migration. This workflow is a validation gate; no successful run is claimed until GitHub reports it green. The Worker is still a migration scaffold, not a complete replacement for the existing Express control plane.


### Reporta report API port (partial)

The Worker now routes `/api/reports/*` through a Cloudflare-compatible handler for sender identity lookup, preview rendering, report sending, and owner-scoped deletion. It reuses the existing report HTML renderer and carrier-email template, writes the frozen page before attempting delivery, claims the report ID before sending to preserve idempotency, and calls Resend and Anthropic over HTTPS using Worker secrets.

Staging bindings in `wrangler.jsonc` point report links at the staging Worker hostname. Configure `RESEND_API_KEY` and `ANTHROPIC_API_KEY` as Worker secrets only when ready to test delivery; do not use production keys for an unverified staging deployment. The public report page reads only rows with `send_state='sent'`.

This port still needs parity tests against the existing Express report-controller tests, including sender-invalid reason codes, HTML output snapshots, Resend rejection/crash behaviour, and deletion semantics. Do not send real client reports through staging until those checks pass.


The report handler includes the four user-facing report operations (sender, summary, preview, send, plus DELETE) but is still awaiting full controller parity and CI validation. No staging delivery should be enabled until the branch checks pass.


### Machine-summary ingestion (partial)

The Worker now accepts `POST /api/agent/machine-summary`. It validates the required machine/runtime fields, normalizes canonical focus-episode fields and their legacy continuity aliases, and upserts the complete normalized report into `machine_summaries.payload_json`. Reports without a valid device credential remain visible as anonymous inventory; supplied account and organization IDs are discarded. A valid credential only authenticates its own device ID. The D1 device profile is refreshed without allowing an anonymous report to link a device to an account.

This is not yet full parity with the Express route. The machine-summary operator read surfaces and full parity coverage for all optional DTO fields still need to be ported. CI tests cover the validator/normalizer; passing CI is not evidence of full endpoint parity.


### Agent heartbeat and telemetry (partial)

The Worker now exposes `POST /api/agent/heartbeat` and `POST /api/agent/telemetry` with the existing agent-ID validation, timestamp normalization, heartbeat counter, telemetry casing compatibility, and response fields. Presence is stored in D1 with an atomic per-agent heartbeat increment, so it is shared across Worker isolates and survives restarts. Runtime config metadata still defaults to the scaffold values (sequence 0, empty version, invalid signature) until the config/policy subsystem is ported.


### Daily statistics ingestion (partial)

The Worker now exposes `POST /api/agent/daily-stats`. It preserves the existing account/date validation, computes focus percentage and focus score from the agent payload, stores coarse app labels and label-target counts as JSON, and retains previously stored goal/midday-answer values when a later upload omits them. Goal text is trimmed and capped; midday answers are restricted to the existing closed set.

The D1 upsert and user-history recomputation are covered by unit tests. The history read APIs and full parity for optional fields remain outstanding, so this endpoint is not yet full parity.


### User-history recomputation (partial)

After a daily-stats write, the Worker now recomputes the account's `user_history` row from D1 daily stats. It ports the source calculations for consecutive qualifying-day streak, focus trend, 30-day averages, all-time bests, day-of-week averages, weak hour, strong focus window, and average focus-episode duration. As in the source service, a history refresh failure does not reject an otherwise successful daily-stats upload.

The D1 recomputation has unit coverage. The history read APIs and comparison/parity tests against a populated production snapshot are still required.


### Agent user context (partial)

The Worker now exposes `GET /api/agent/user-context?accountId=...`. It uses the same device-account access policy as the source route: in log mode a missing/mismatched device credential does not break existing clients, while enforce mode requires the authenticated device to be linked to the requested account. The response reads the account's first name and the D1 user-history fields used by the agent check-in UI.

The response route is ported; full parity still depends on accurate imported account payloads and user-history backfill.


### Agent app-category resolution (partial)

The Worker now exposes `POST /api/agent/categories/resolve`. It validates the agent ID, caps the request to 100 tokens, accepts only coarse lowercase alphanumeric/hyphen tokens (never raw URLs or window titles), returns known non-pending mappings, and idempotently queues previously unseen tokens in D1. The D1 store preserves operator overrides against later LLM/curated writes.

The agent-facing lookup/queue path is ported and tested. The operator category list/override APIs and scheduled categorization worker are not yet ported; they remain unavailable rather than being exposed without the full operator RBAC boundary.


### Machine-summary growth and uptime

The trusted machine-summary path now records idempotent `machine_installed` growth events, samples machine uptime no more frequently than every five minutes per Worker isolate, and records account active days only when the linked device is active and the report meets the source agent-version/activity-trust rule. It also evaluates the existing activation prerequisites: eligible account, active membership, linked active device, accepted device-capture consent, and an active day. These events are persisted in D1 with stable event keys.

Uptime sampling is best-effort and isolate-throttled, matching the source service's in-process throttle model. The remaining operator machine read surfaces and full populated-data parity checks are still required.


### Fleet machine read models (not exposed yet)

The D1 read layer now joins stored machine summaries to account, organization, membership, and device identity; derives online/recent/offline presence, input-data quality, self-test state, and outdated-agent status; and provides uptime and account daily-stat queries. These functions are intentionally not routed under `/v1/machines` yet. The existing Express machine controller is protected by global operator authentication and RBAC, and exposing the Worker read routes before that shared authorization layer is ported would create an access-control gap.


### Scheduled app-category classifier

The staging Worker now has a two-minute Cron Trigger that drains up to 50 pending coarse app tokens per pass and classifies them through Anthropic Haiku. Results are validated against the closed eight-category set and written as `source='llm'`; D1 upserts never overwrite an operator override. A D1 state row enforces the source worker's 200-call-per-UTC-day ceiling across isolates and restarts. Failed model calls leave tokens pending for a later pass.

The Cron is staging configuration only. The daily digest fallback Cron and email/deduplication pipeline are documented in the daily digest section below.


### Agent narrative endpoint

The Worker now exposes `POST /api/agent/narrative` for the six morning/midday/end-of-day and reply moments. It validates the account UUID, narrative kind, and user-authored task facts; grounds the prompt in supplied measurements plus D1 history; uses the configured Anthropic key; and preserves the source service's fail-soft `{ line: null }` behavior when the model is unavailable or returns unusable output.

Unlike the source's isolate-local cache and daily counter, the Worker uses D1 for a cross-isolate per-account/day budget of 16 calls and cached check-in lines. This prevents retries and multiple isolates from multiplying model spend. The endpoint remains device-auth guarded; full enforce-mode ownership parity must be validated before production use.


### Daily and weekly digest log persistence

The D1 layer now ports the separate daily and weekly digest logs, including upsert semantics, account-level sent checks, and bounded recent-log reads. Daily and weekly deduplication remain separate so a weekly message can never suppress a daily one. The actual daily and weekly send routes, email builders, and daily fallback Cron are now ported. The legacy message-template selector remains outside the live daily task-grounded narrative path.


### Weekly digest delivery

The Worker now ports the production weekly email builder and authenticated `POST /api/agent/weekly-digest` route. It validates the account and week dates, checks device/account access, uses a separate weekly log, reserves one send per account/week with a D1 claim (including stale-claim recovery), sends through Resend, and records the outcome. The weekly email builder is covered by the original production regression tests copied into the Cloudflare test suite.

The daily digest route and server-side fallback Cron are now ported separately. Message-template rotation remains stored in D1 but is not used by the live task-grounded daily email path.


### Daily digest delivery

The Worker now ports the production daily digest email renderer and authenticated `POST /api/agent/daily-digest` route. It preserves the production Dubai send-window and future-date guards, the one-hour minimum activity threshold, account-wide duplicate suppression, the daily email layout, Ari's task-grounded narrative call, and the D1 daily-stats/history update. A D1 account/date claim prevents concurrent sends and allows stale/failed claims to be recovered without weakening the duplicate-send guard.

A dedicated 20:30 UTC Cron now finds accounts with at least one hour of tracked time in the previous Dubai calendar day, skips accounts whose agent already sent, claims one account/date send, builds the server-fallback version of the daily email, sends through Resend, and records the result. The fallback is scheduled separately from the two-minute category job. Message-template rotation is stored in D1, but the live daily email path uses the current task-grounded narrative rather than the legacy template selector.


### Operator RBAC, audit and configuration port (in progress)

The Cloudflare branch now contains additional D1-backed operator infrastructure:

- Scoped RBAC assignments with active-role resolution applied to identity authorization and auth-session responses.
- Session-protected RBAC assignment/list/revoke and effective-permission routes. Sensitive writes require an admin role and recent re-authentication.
- Role definitions, scoped permissions-matrix visibility, security-event reads, device-credential issuance history, and D1 sensitive-policy reads/updates.
- D1 operator audit events, durable audit outbox enqueue/dispatch state, append-only alert history and resolution, decision-trace reads, Ed25519 replay verification, and audit metric aggregation.
- D1 configuration ledger with SHA-256 hash-chain verification, runtime config state, current/diff/integrity reads, and signed config submission using Ed25519 or ECDSA P-256 verification.
- D1 adapter controls, observability, guarded promotion-stage advancement, and cohort-filtered replay-log reads.
- D1 fleet operator reads for node snapshots, joined machine summary/detail/action views, uptime, daily stats, and recent actions; plus growth summary, series, cohort retention, and user-journey analytics.
- Bearer-session and `x-operator-id` / `x-operator-role` / `x-operator-key` authentication with a centralized fail-closed route-policy table and recent re-authentication enforcement.

The corresponding D1 tables are in migration `0003_operator_audit_outbox.sql`. The D1 configuration ledger deliberately uses a separate append ID from `config_seq`, because rejected or non-monotonic submissions must still be recorded even when the same config sequence appears more than once.

Before staging operator and config-signature tests, configure these Worker bindings from the existing control-plane trust configuration:

- `PORTA_OPERATOR_KEY`: secret used by the `x-operator-key` authentication mode; store it as a Cloudflare secret, never in source control.
- `CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED`: adapter rollout feature gate; keep false until explicitly approved.
- `ROLLOUT_MIN_SAMPLE_MACHINES`: minimum cohort sample size for adapter observability; defaults to `20`.
- `CONTROL_PLANE_PUBLIC_KEY_PEM`: trusted public key used to verify signed config envelopes.
- `CONTROL_PLANE_SIGNING_PUBLIC_KEY_PEM`: public key used to verify Ed25519 decision-trace signatures.
- `CONTROL_PLANE_TRUSTED_ISSUERS`: comma-separated issuer allowlist; defaults to `control-plane` when unset.
- `CONTROL_PLANE_CLOCK_SKEW_MS`: permitted clock skew; defaults to `30000`.

The private signing key must never be placed in source control or chat. These endpoints are still a partial port: decision-trace writes, the full SLO/cohort/experiment/policy/system-health controller set, and the complete hash-chain import/reconciliation workflow are not yet implemented. Configure `PORTA_OPERATOR_KEY` as a Cloudflare secret to enable the operator header-key mode in staging. A successful CI run does not prove the signature algorithms against the production keys or establish runtime CPU/performance behaviour.


### Policy execution engine (initial D1 port)

The Worker now exposes `POST /v1/policy/evaluate` and `GET /v1/policy/state/:environment/:service`. The D1 implementation carries over the three configured production policies, priority ordering, metric matching, condition operators, kill switch, cooldowns, per-policy hourly trigger caps, global hourly intervention cap, scale-per-10-minute cap, traffic-shift-per-hour cap, service version increments, five-minute command expiry, and the existing Ed25519 command-signing input format and key ID. Runtime state, signed command payloads, decision traces, and audit metrics are persisted in D1. Commands and decision traces fail closed when the signing private key is not configured.

Configure `CONTROL_PLANE_SIGNING_PRIVATE_KEY_PEM` as a Cloudflare secret using the existing trusted control-plane signing key; never commit it or paste it into chat. Configure `PORTA_OPERATOR_KEY` separately as a Worker secret. The current policy Worker endpoints use the existing operator header-key mode and role allowlist; bearer-session policy auth and the full centralized middleware parity still need to be wired through these handlers.

This is an initial port, not a production cutover approval. The policy engine still needs multi-request concurrency/atomicity hardening, populated D1 parity tests against the source engine, verification of the deployed Worker's Ed25519 Web Crypto support and CPU behavior, and staging end-to-end checks before it can be considered production-ready.
