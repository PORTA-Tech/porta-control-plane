# Reporta data migration runbook

This runbook covers offline preparation of a PostgreSQL/filesystem snapshot and a controlled import into an already-migrated staging D1 database. It does not perform production cutover.

## Safety rules

- Export files contain account data, password hashes, session-token hashes, device identifiers, recipient email addresses, and frozen client report pages. Keep the snapshot on encrypted local storage and restrict access.
- Never commit an export, generated SQL, .env file, database URL, Resend/Anthropic key, or signing key to Git.
- signer-private.pem is intentionally excluded. Configure the Cloudflare signing key as a Worker secret separately; never migrate it as a file.
- Run the importer only against a fresh staging D1 database after applying every migration. It uses plain INSERT statements and intentionally fails on duplicate primary keys rather than overwriting data.
- Do not run against production or switch desktop API URLs/DNS as part of this procedure.

## 1. Export PostgreSQL and filesystem audit files

Run locally from the repository root. Supply the database URL through your shell environment or secret manager; do not paste it into chat or a command committed to Git.

~~~bash
PORTA_CONTROL_PLANE_DATABASE_URL="$PORTA_CONTROL_PLANE_DATABASE_URL" node cloudflare/scripts/export-postgres.mjs --out ./migration-export
~~~

The exporter opens a read-only repeatable-read transaction, reads the allowlisted PostgreSQL tables in bounded cursor batches, and writes one JSONL file per table plus a manifest containing row counts, column names, primary keys, and SHA-256 checksums. It also copies the four known .data audit/observability files, policy-engine runtime state, and the public verification key when present. Missing tables/files are recorded explicitly. The private signer key is never copied.

The export is a point-in-time snapshot of PostgreSQL. Quiesce writes or use a final delta/re-export immediately before cutover; do not treat an early snapshot as current production data.

## 2. Verify the local snapshot

~~~bash
node cloudflare/scripts/verify-export.mjs --snapshot ./migration-export
~~~

This recomputes every JSONL and copied-file checksum and row count, then writes reconcile-d1-counts.sql, reconcile-d1-keys-and-reports.sql, and reconcile-d1-expected.json. The expected file includes primary-key hashes and per-report frozen-HTML SHA-256/byte counts plus page tokens. A successful local check proves the export files match their manifest; it does not prove that D1 has been imported correctly.

## 3. Prepare and apply the D1 import

First apply the complete migration set to the staging D1 database using Wrangler. Confirm that cloudflare/wrangler.jsonc has a real staging D1 database ID (not the repository placeholder).

Dry-run mode is the default:

~~~bash
node cloudflare/scripts/import-d1.mjs --snapshot ./migration-export --database reporta-control-plane-staging
~~~

Review the generated SQL under migration-export/d1-import/. Only after confirming the target is the intended empty staging database, apply with:

~~~bash
node cloudflare/scripts/import-d1.mjs --snapshot ./migration-export --database reporta-control-plane-staging --apply --confirm-staging
~~~

The importer batches statements below conservative size/count limits and invokes Wrangler against remote D1 only when --apply is supplied. It validates each JSONL row count against the export manifest. If a batch fails, stop and inspect the target before retrying; do not blindly replay a partially completed import.

## 4. Reconcile target counts

Run the generated migration-export/reconcile-d1-counts.sql against the same staging database:

~~~bash
npx wrangler d1 execute reporta-control-plane-staging --remote --file ./migration-export/reconcile-d1-counts.sql
~~~

Compare every returned table count with manifest.json. The expected counts for both PostgreSQL tables and mapped audit tables are written to reconcile-d1-expected.json. A count match is necessary but not sufficient: the staging rehearsal must also verify key samples, account/device relationships, auth behavior, digest deduplication, report idempotency, and byte-for-byte equality of each sent_reports.page_html and page_token value. Never expose report contents or credentials in logs.

## 5. Desktop integration and staging rehearsal

The Windows client already reads PORTA_BACKEND_URL and requires an HTTPS base URL. Its ControlPlaneClient sends relative paths, so the staging build can point to the Worker without changing the production endpoint or adding a second API client. Do not change the environment of the production-installed service.

For a separate staging install/build only, set PORTA_BACKEND_URL to the staging Worker URL configured in cloudflare/wrangler.jsonc:

~~~powershell
$env:PORTA_BACKEND_URL = "https://reporta-control-plane-staging.insideporta2.workers.dev"
~~~

Do not set PORTA_TLS_CERT_SHA256_PIN for the Cloudflare staging endpoint unless certificate pinning has been deliberately designed and tested for Cloudflare's certificate lifecycle. The client already enforces HTTPS.

The desktop-to-Worker contract to exercise includes:
- Device identity: POST /api/device/register, /api/device/link-account, /api/device/unlink-account.
- Agent reporting: POST /api/agent/machine-summary, /api/agent/action-events, /api/agent/daily-stats, /api/agent/daily-digest, /api/agent/weekly-digest, /api/agent/narrative, /api/agent/heartbeat, GET /api/agent/presence, POST /api/agent/telemetry, GET /api/agent/user-context, and POST /api/agent/categories/resolve.
- Client reports: GET /api/reports/sender; POST /api/reports/summary, /api/reports/preview, /api/reports/send; DELETE /api/reports/:reportId.
- Public permanent report page: GET /r/:pageToken.

Before desktop tests, run the read-only staging Worker/D1 smoke checks (they perform no writes):

~~~powershell
$env:REPORTA_STAGING_BASE_URL = "https://reporta-control-plane-staging.<your-workers-subdomain>.workers.dev"
node cloudflare/scripts/staging-smoke.mjs
~~~

The smoke test requires HTTPS on a staging-named workers.dev hostname. It checks the Worker's health response, verifies that the operator system-health route rejects unauthenticated access, and makes an intentionally unknown public report-token lookup that must return 404 (not a D1/Worker 503). It does not create data or send email. Do not point it at production.

The rehearsal must use a dedicated test account/device and test recipient email. Verify registration and device credential storage, linked-account ownership, a full daily-stat upload, preview/send idempotency, unknown send outcome handling, delete behavior, permanent-link rendering after a Worker restart, and the same frozen HTML before/after import. Then test the daily server fallback on its configured 20:30 UTC Cron Trigger, including duplicate claims and failure/retry cases. Weekly digests are not a server-scheduled job: the Windows agent assembles task/project details locally and POSTs `/api/agent/weekly-digest`; test that client-driven flow, its idempotency claim, and duplicate/failure responses separately. Record response status, latency, and non-sensitive correlation IDs only.

## 6. Remaining work / explicit limitations

- The importer now maps decision traces, signed intervention commands, alert history, audit metrics, and policy runtime state into their corresponding D1 tables. Before generating any D1 import SQL, the importer verifies every historical Ed25519 decision-trace and intervention-command signature against the exported public key, checks the expected key ID, and recomputes each command's signature-input hash. It fails closed if the public key is missing or any signature/hash is invalid. The public key must still be fingerprint-checked before configuring the Worker. Private signing keys remain outside the data migration.
- This exporter covers the PostgreSQL tables declared by the current fleet persistence layer. It does not export process-memory-only state, machine-local SQLite data, or arbitrary files outside the four audited .data paths.
- Count SQL is generated automatically; exact row/key and frozen-report content reconciliation plus automated D1 result parsing still need to be added.
- An offline fixture test now exercises JSONL verification, SQL generation, frozen report preservation, legacy audit-store mappings, and valid Ed25519 trace/command signature verification in CI. The scripts have not been run against a real production database or a provisioned Cloudflare D1 staging database in this repository workflow.
- Desktop integration, staging Worker smoke tests, scheduled-job rehearsal, final delta sync, rollback rehearsal, and controlled cutover remain release gates.

Keep Render and its PostgreSQL database intact until every release gate passes and cutover is explicitly approved.
