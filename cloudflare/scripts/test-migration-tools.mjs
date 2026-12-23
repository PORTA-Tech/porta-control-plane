#!/usr/bin/env node
/** Offline fixture test for export verification and D1 import generation. */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as signPayload } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = await mkdtemp(path.join(os.tmpdir(), 'reporta-migration-tools-'));
const snapshot = path.join(root, 'snapshot');
const files = path.join(snapshot, 'filesystem');
await mkdir(files, { recursive: true });
const hash = value => createHash('sha256').update(value).digest('hex');
const account = { account_id: 'acct-test', primary_email: 'test@example.invalid', display_name: 'Test', email_verified: 1, status: 'active', auth_provider: null, last_login_at: null, payload_json: '{}', created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };
const report = { report_id: 'report-test', account_id: 'acct-test', device_id: 'device-test', machine_id: 'machine-test', project_name: 'Fixture', range_start_local: '2026-01-01', range_end_local: '2026-01-01', recipient_email: 'client@example.invalid', recipient_name: 'Client', from_name: 'Consultant', reply_to: '', total_hours: 1, days_worked: 1, tasks_completed: 1, tasks_total: 1, lines_json: '[]', daily_json: '[]', requested_at_utc: '2026-01-01T12:00:00.000Z', sent_at_utc: '2026-01-01T12:01:00.000Z', send_state: 'sent', send_error: '', page_token: 'opaque-token', page_html: '<html>frozen fixture</html>', summary: 'Done' };
const tables = { accounts: [account], sent_reports: [report] };
const tableManifest = {};
for (const [table, rows] of Object.entries(tables)) {
  const jsonl = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  await writeFile(path.join(snapshot, `${table}.jsonl`), jsonl);
  tableManifest[table] = { present: true, rowCount: rows.length, columns: Object.keys(rows[0]), primaryKey: [table === 'accounts' ? 'account_id' : 'report_id'], sha256: hash(jsonl) };
}
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const canonicalize = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`).join(',')}}`;
};
const sign = payload => {
  const digest = hash(canonicalize(payload));
  return { digest, signature: signPayload(null, Buffer.from(digest, 'utf8'), privateKey).toString('base64') };
};
const tracePayload = { trace_id: 'trace-test', correlation_id: 'corr-test', timestamp: '2026-01-01T00:00:00.000Z', policy_id: 'policy-test', state_version: 1, target_service: 'svc', metrics_snapshot: { cpu: 90 }, condition_result: true, action_decision: 'intervene', action_parameters: { scale: 2 }, confidence_score: 0.9, triggered_by: 'fixture' };
const traceSigned = sign(tracePayload);
const trace = { ...tracePayload, signature: { algorithm: 'Ed25519', key_id: 'cp-root-key-01', signature: traceSigned.signature } };
const commandBase = { command_id: 'cmd-test', policy_id: 'policy-test', target_service: 'svc', action: 'scale_horizontal', parameters: { replicas: 2 }, issued_at: '2026-01-01T00:00:00.000Z', expires_at: '2026-01-01T00:05:00.000Z', state_version: 1 };
const commandSigned = sign(commandBase);
const command = { ...commandBase, signature_input_hash: commandSigned.digest, signature: { algorithm: 'Ed25519', key_id: 'cp-root-key-01', signature: commandSigned.signature } };
const fixtureFiles = {
  '.data/audit-decision-traces.ndjson': JSON.stringify(trace) + '\n',
  '.data/signed-intervention-commands.ndjson': JSON.stringify(command) + '\n',
  '.data/audit-observability-metrics.json': JSON.stringify([{ metric_name: 'audit_traces_written_total', value: 1, labels: { target_service: 'svc' } }]),
  '.data/audit-alerts.ndjson': JSON.stringify({ alert_id: 'alert-test', alert_type: 'latency_breach', severity: 'warning', status: 'active', first_seen_at: '2026-01-01T00:00:00.000Z', last_seen_at: '2026-01-01T00:00:00.000Z', target_service: 'svc', correlation_id: 'corr-test', threshold: '2s', reason: 'fixture' }) + '\n',
  '.data/policy-engine-state.json': JSON.stringify({ version: 1 }),
  'signer-public.pem': publicKey.export({ type: 'spki', format: 'pem' }).toString()
};
const fileManifest = {};
for (const [relative, content] of Object.entries(fixtureFiles)) {
  const name = path.basename(relative);
  await writeFile(path.join(files, name), content);
  fileManifest[relative] = { present: true, bytes: Buffer.byteLength(content), sha256: hash(content) };
}
await writeFile(path.join(snapshot, 'manifest.json'), JSON.stringify({ format: 'reporta-postgres-export-v1', createdAt: '2026-01-01T00:00:00.000Z', tables: tableManifest, files: fileManifest }));
try {
  const verify = spawnSync(process.execPath, ['cloudflare/scripts/verify-export.mjs', '--snapshot', snapshot], { encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  const expected = JSON.parse(await readFile(path.join(snapshot, 'reconcile-d1-expected.json'), 'utf8'));
  assert.equal(expected.counts.sent_reports, 1);
  assert.equal(expected.sentReports['report-test'].pageToken, 'opaque-token');
  const unsafeSmoke = spawnSync(process.execPath, ['cloudflare/scripts/staging-smoke.mjs'], {
    encoding: 'utf8',
    env: { ...process.env, REPORTA_STAGING_BASE_URL: 'https://reporta-control-plane-production.workers.dev' }
  });
  assert.notEqual(unsafeSmoke.status, 0);
  assert.match(unsafeSmoke.stderr, /clearly named staging/);
  const unsafeApply = spawnSync(process.execPath, ['cloudflare/scripts/import-d1.mjs', '--snapshot', snapshot, '--database', 'reporta-control-plane-staging', '--apply'], { encoding: 'utf8' });
  assert.notEqual(unsafeApply.status, 0);
  assert.match(unsafeApply.stderr, /--confirm-staging/);
  const unsafeProduction = spawnSync(process.execPath, ['cloudflare/scripts/import-d1.mjs', '--snapshot', snapshot, '--database', 'reporta-control-plane', '--apply', '--confirm-staging'], { encoding: 'utf8' });
  assert.notEqual(unsafeProduction.status, 0);
  assert.match(unsafeProduction.stderr, /staging database/);
  const imported = spawnSync(process.execPath, ['cloudflare/scripts/import-d1.mjs', '--snapshot', snapshot, '--database', 'fixture-database'], { encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr || imported.stdout);
  const sqlDir = path.join(snapshot, 'd1-import');
  const reportSql = await readFile(path.join(sqlDir, 'sent_reports-0001.sql'), 'utf8');
  assert.match(reportSql, /opaque-token/);
  assert.match(reportSql, /frozen fixture/);
  const traceSql = await readFile(path.join(sqlDir, 'audit-decision-traces-0001.sql'), 'utf8');
  assert.match(traceSql, /trace-test/);
  assert.match(traceSql, /"algorithm":"Ed25519"/);
  const commandSql = await readFile(path.join(sqlDir, 'signed-commands-0001.sql'), 'utf8');
  assert.match(commandSql, /cmd-test/);
  assert.ok(commandSql.endsWith('\n'));
  assert.equal((await readFile(path.join(sqlDir, 'audit-alert-history-0001.sql'), 'utf8')).includes('alert-test'), true);
  process.stdout.write('Migration tool fixture tests passed.\n');
} finally {
  await rm(root, { recursive: true, force: true });
}
