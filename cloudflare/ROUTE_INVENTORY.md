# API and runtime migration inventory

This inventory is based on the current `src/app.ts` and `src/main.ts` on the migration branch. It is a porting checklist, not a claim that these routes are implemented on Workers.

## Public and product routes

| Existing mount / route | Purpose | Migration notes |
|---|---|---|
| `GET /health` | Build and process health | Replace build metadata with Worker deployment metadata. |
| `GET /launch` | Desktop launch / mobile information page | Port as a static HTML response; preserve route-specific CSP. |
| `/auth/*` | Account authentication | Port all controller routes and session semantics; review password hashing/runtime compatibility. |
| `/api/agent/*` | Agent API | High priority; device-authenticated; preserve request/response contracts. |
| `/api/reports/*` | Report preview, send, delete | Critical: preserve device authentication, report ID idempotency, record-before-send, sender identity resolution, and no automatic resend. |
| `GET /r/:token` | Permanent client report page | Public token-only access; only sent reports resolve; uniform 404; frozen HTML; no expiry; restrictive CSP and noindex headers. |
| `/api/device/*` | Device identity / credentials | Preserve issuance audit and credential hash-only storage. |
| `/api/client-release/*` | Client release metadata | Port response and compatibility rules. |
| `/api/download-request/*` | Website download request | Preserve CORS and validation. |

## Operator API

All `/v1/*` routes are protected by `requireAuthenticatedOperator` and `enforceRbacPolicy` before their controllers. Do not expose any of these routes before the Worker implementation has equivalent authentication and policy enforcement.

| Mount | Controller |
|---|---|
| `/v1/config` | config |
| `/v1/rollout` | rollout |
| `/v1/slo` | SLO |
| `/v1` | identity |
| `/v1/nodes` | nodes |
| `/v1/machines` | machines |
| `/v1/actions` | actions |
| `/v1/growth` | growth |
| `/v1/digest` | digest |
| `/v1/cohorts` | cohorts |
| `/v1/experiments` | experiments |
| `/v1/adapter` | adapter |
| `/v1/audit` | audit |
| `/v1/policy` | policy |
| `/v1/security` | security |
| `/v1/rbac` | RBAC |
| `/v1/system` | system health |
| `/v1/categories` | app categories |

## Current Worker implementation status

Implemented and covered by the Cloudflare migration test workflow:

- /health and public GET /r/:token.
- /api/reports/* sender lookup, summary, preview, send, and delete.
- /api/device/* device registration/link/unlink and credential flows.
- POST /api/agent/action-events with device-auth-mode enforcement, per-batch device-profile reconciliation, and idempotent D1 persistence.
- POST /api/agent/machine-summary ingestion with required-field validation, canonical focus/continuity aliases, D1 upsert, anonymous-inventory handling, and device-credential-to-device matching. Operator reads now include joined machine summary/detail, per-machine and recent action events, uptime samples, and per-machine daily stats from D1; full parity tests against the existing agent DTO are still required.
- POST /api/agent/heartbeat and POST /api/agent/telemetry with matching request validation and response shapes, backed by durable D1 presence rows and atomic heartbeat counters.
- POST /api/agent/daily-stats with D1 upsert, focus/score derivation, coarse top-app and label normalization, goal/midday-answer preservation, and best-effort user-history recomputation to D1.
- GET /api/agent/user-context with account/device authorization parity and D1-backed first-name/history context.
- POST /api/agent/categories/resolve with coarse-token validation, D1 known-label lookup, and idempotent pending-label queueing.
- POST /api/agent/narrative with device-auth checks, validated narrative kinds/task facts, fail-soft Anthropic generation, D1 cache, and per-account/day call cap.
- /api/auth/* login, registration, refresh rotation, logout, current-session lookup, reauthentication, profile/password updates, reset-code consumption, signup/reset code administration, access-help, and auth-user listing.
- /v1/me, profile, organizations, devices, device revoke/unlink, plus admin account/device/organization identity reads and device actions.
- D1 fleet-scoped RBAC assignment persistence and effective-role resolution; `/v1/rbac/assignments`, `/v1/rbac/assign`, `/v1/rbac/revoke`, and `/v1/rbac/effective-permissions` with role checks and recent re-authentication for sensitive session writes.
- `/v1/security/roles`, scoped `/v1/security/permissions-matrix`, `/v1/security/events`, `/v1/security/device-credential-issuances`, and D1-backed `/v1/security/sensitive-policy` read/update routes; sensitive policy updates require admin plus recent re-authentication.
- D1 configuration audit ledger with SHA-256 record hashing and chain-integrity verification primitives; operator-only `/v1/config/submit` validates Ed25519/ECDSA-P256 signatures, issuer trust, expiry, clock skew and monotonic sequence, then atomically writes runtime state plus the D1 ledger; admin/operator `/v1/config/ledger` and `/v1/config/current`, viewer/operator/admin `/v1/config/diff-preview` and `/v1/config/integrity-active`, and admin-only `/v1/audit/events` read the D1 configuration ledger.
- D1 operator audit event persistence with atomic audit/outbox enqueue; admin-only `/v1/audit/events`, `/v1/audit/rollout-events`, `/v1/audit/ledger-view`, `/v1/audit/outbox/status`, and idempotent `/v1/audit/outbox/dispatch` routes. Outbox dispatch and delivery state are persisted in D1.
- D1 audit alert history, active-alert projection, and append-only resolution via `/v1/audit/alerts` and `/v1/audit/alerts/:alertId/resolve`.
- D1 decision-trace reads and Ed25519 replay verification via `/v1/audit/decision-traces` and `/v1/audit/replay/verify`; verification requires the configured public signing-key binding and fails closed when it is absent.
- D1 audit metric aggregation/read projection via `/v1/audit/metrics`.
- D1 policy engine routes: `POST /v1/policy/evaluate` and `GET /v1/policy/state/:environment/:service`, with configured policies, cooldowns/caps, Ed25519 command and decision-trace signatures, runtime state, command persistence, and audit metrics. Evaluations are serialized across Worker isolates by a durable leased D1 lock; concurrent requests fail closed and crashed locks expire. Policy routes accept active bearer sessions with current D1 account/user status and effective RBAC role, or the existing operator-key header mode. Ed25519 PEM parsing and deterministic command/trace identifiers now match the source engine; tests verify the generated signature cryptographically. Actual Cloudflare Workerd/D1 staging verification and populated-state parity replay remain release gates.
- D1 SLO evaluation: `POST /v1/slo/evaluate` now persists rolling metric samples and per-cohort trip/recovery state, enforces the source trigger/recovery thresholds and recovery hold, serializes evaluations with a durable lock, records operator audit events, clears elapsed rollout cooldowns, and executes the source halt/rollback/cooldown sequence when a first breach occurs during PROMOTING or MONITORING. Unit/integration-style D1 tests cover trip-once behavior and automatic rollback; live Worker/D1 validation remains a release gate.
- D1 cohort evaluation: `GET /v1/cohorts/evaluate` now derives stable/canary/internal/experimental cohort health from D1 agent presence, persists 24-hour trend samples, computes the source latency/error/degradation deltas and confidence, tracks active/resolved regression events, and writes audit events. Evaluation is serialized across Worker isolates by a durable lock. D1 tests cover cohort aggregation, trend persistence, and regression detection; parity against the full original fixture set remains to be completed.
- D1 experiment evaluation: `POST /v1/experiments/evaluate`, `GET /v1/experiments/events`, and `POST /v1/experiments/:experimentId/stop` now use the original experiment scoring, data-quality, confidence, guardrail and verdict logic, with durable experiment definitions and lifecycle events in D1. Evaluation and stop operations are serialized by a durable lock; routes enforce the source viewer/operator/admin role split. Unit tests cover persistence, lifecycle events and lock contention; full parity fixtures and live Worker/D1 checks remain release gates.
- D1 system health: `GET /v1/system/health` and `POST /v1/system/ui-metrics` now use D1-backed API/UI telemetry, stream transitions and stream freshness history, plus D1 agent presence. The Worker records API status and latency samples. Health evaluation is serialized by a durable lock and preserves the source verdict, trigger and series calculations. RBAC matches the source viewer/developer/operator/admin/auditor matrix; live Worker/D1 checks remain a release gate.
- D1 account workspace/membership and account-legal-consent provisioning, plus idempotent registration and membership growth events.

Still unported or incomplete:

- Operator authentication now supports bearer sessions and the `x-operator-id` / `x-operator-role` / `x-operator-key` header mode. A centralized route-policy table enforces the source role matrix, fails closed on unknown routes, and applies recent re-authentication to sensitive session writes. Route handlers still remain incomplete across several controller groups.
- Remaining agent parity: DTO edge cases not covered by current tests and complete end-to-end verification of heartbeat/telemetry, machine summaries, daily/weekly digests, narrative and user-context flows. `GET /api/agent/presence` now reads D1 presence rows.
- Remaining /v1 work: parity and operational completeness for SLO, cohort evaluation, experiments, and policy, plus rollout evaluation/evidence packs/automatic rollback/full cooldown controls. The experiment and system-health controllers now have D1-backed routes. Adapter controls, observability, promotion path, and replay-log now use D1 state and audit events. `/v1/nodes/snapshot`, machine summary/detail/actions, recent actions, uptime, daily stats, `/v1/digest/log`, and growth summary/series/cohort/journey reads now use D1. Config now has signed submission and D1 ledger/runtime reads; rollout has D1 state/transition routes, dry-run preview, and validation-gate report reads/writes; evaluation, evidence packs, automatic rollback and full cooldown controls remain. Audit, security, and RBAC have partial D1-backed route coverage; decision-trace writes, full ledger integrity/import, metrics producers and remaining endpoints still need parity work.
- Remaining operator controller handlers: none of the experiment or system-health routes are now missing; both are D1-backed. Their live Worker/D1 verification and broader parity fixtures remain release gates. Cohort evaluation and SLO evaluation also still need live Worker/D1 verification and broader parity fixtures. Policy execution still needs live Worker/D1 cryptographic validation and a populated production-data parity rehearsal. The centralized route policy blocks access where a handler is not yet ported.
- Identity edge cases and complete admin user-management.
- Growth active-day tracking and account activation processing.
- Scheduled jobs, durable job state, and complete data import/cutover rehearsal.

The listed implemented endpoints are staging code only. Passing tests do not establish production readiness; the release gate below still applies.

## Runtime work that cannot be copied unchanged

- Express middleware and `Router` controllers use Node request/response APIs. Port to Fetch API handlers (or a Worker-native router) while retaining exact paths, status codes, payloads, headers, and auth boundaries.
- PostgreSQL access through `pg.Pool` must become D1 prepared statements. SQL placeholders, JSON serialization, date handling, transactions, row-count checks, and conflict semantics all need explicit conversion.
- `.data` filesystem stores must move to durable D1/R2 storage or Worker environment configuration. Do not replace durable audit records with process memory.
- The two `setInterval` jobs in `src/main.ts` must become Cloudflare scheduled handlers. The app-category categorizer now has a two-minute staging Cron and durable daily call budget. The daily digest schedule, durable deduplication, and retry/failure semantics are still outstanding.
- Runtime secrets/configuration (Resend, Anthropic, signing keys, public URL, CORS origins) must use Worker bindings/secrets, never source-code literals for credentials.

## Porting order

1. D1 schema and SQL compatibility checks.
2. Worker entry point, shared response/security/CORS helpers, and health route.
3. D1 repository adapter and tests for report storage semantics.
4. Permanent report page route.
5. Device authentication and report preview/send/delete.
6. Agent and device identity routes.
7. Auth and operator authentication/RBAC.
8. Remaining operator route groups.
9. Scheduled jobs and durable job state.
10. Data export/import rehearsal, parity tests, and controlled cutover.

## Release gate

A Worker build or a passing health route is not production readiness. Do not switch DNS, desktop app API URLs, or Render traffic until route parity, auth tests, report idempotency, email delivery, permanent-link behavior, scheduled-job deduplication, and a verified data import have passed. Keep Render and its database intact until then.


### Weekly digest delivery
- `POST /api/agent/weekly-digest` is now ported with device-auth enforcement, account ownership checks, strict date validation, the production weekly email template, Resend delivery, a dedicated weekly log, and an atomic account/week send claim.
- Daily digest delivery and server-side fallback remain outstanding.


### Daily digest delivery
- `POST /api/agent/daily-digest` is now ported with device-auth enforcement, account access checks, Dubai send-window/future-date guards, the production daily email renderer, Ari narrative generation, Resend delivery, account/date atomic send claims, low-activity handling, D1 daily-stat upserts, and user-history recomputation.
- Duplicate sends are suppressed account-wide while stats refreshes remain independent of email delivery.
- The server-side fallback runs at 20:30 UTC from qualifying D1 daily stats for machines that were offline at send time; it checks account-level send state and uses the same atomic claim.
