#!/usr/bin/env node
/**
 * Build (and optionally apply) a D1 import from export-postgres.mjs output.
 *
 * Default is DRY RUN: writes bounded SQL batches under <snapshot>/d1-import.
 * Add --apply to execute them against the named REMOTE D1 database.
 * Run only against a fresh staging database after applying all migrations.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const snapshot = path.resolve(arg('--snapshot', './migration-export'));
const database = arg('--database', 'reporta-control-plane-staging');
const apply = args.includes('--apply');
const manifest = JSON.parse(await readFile(path.join(snapshot, 'manifest.json'), 'utf8'));
if (manifest.format !== 'reporta-postgres-export-v1') throw new Error('Unsupported export manifest.');
const outDir = path.join(snapshot, 'd1-import');
await mkdir(outDir, { recursive: true });

function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Non-finite numeric value in export.');
    return String(value);
  }
  const textValue = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return "'" + textValue.replaceAll("'", "''") + "'";
}
function statement(table, columns, row) {
  const values = columns.map(column => {
    if (!Object.hasOwn(row, column)) throw new Error(`Missing ${table}.${column} in exported row`);
    return sqlValue(row[column]);
  });
  return `INSERT INTO "${table}" (${columns.map(c => `"${c}"`).join(', ')}) VALUES (${values.join(', ')});`;
}
async function readNdjson(relative) {
  const file = path.join(snapshot, 'filesystem', path.basename(relative));
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  const rows = [];
  for await (const line of lines) if (line.trim()) rows.push(JSON.parse(line));
  return rows;
}
async function emitMappedStatements(group, statements) {
  let batch = [];
  let bytes = 0;
  let batchNo = 0;
  const flush = async () => {
    if (!batch.length) return;
    batchNo += 1;
    const file = path.join(outDir, `${group}-${String(batchNo).padStart(4, '0')}.sql`);
    await writeFile(file, batch.join('\\n') + '\\n');
    if (apply) {
      const result = spawnSync('npx', ['wrangler', 'd1', 'execute', database, '--remote', '--file', file], {
        stdio: 'inherit', shell: process.platform === 'win32'
      });
      if (result.status !== 0) throw new Error(`Wrangler import failed for ${group}, batch ${batchNo}`);
    }
    batch = [];
    bytes = 0;
  };
  for (const sql of statements) {
    const size = Buffer.byteLength(sql, 'utf8') + 1;
    if (size > 450_000) throw new Error(`Single mapped record in ${group} exceeds safe D1 batch size`);
    if (batch.length >= 75 || bytes + size > 450_000) await flush();
    batch.push(sql);
    bytes += size;
  }
  await flush();
  return batchNo;
}
const summary = { format: 'reporta-d1-import-v1', database, dryRun: !apply, tables: {}, filesystem: {} };
for (const [table, info] of Object.entries(manifest.tables)) {
  if (!info.present || info.rowCount === 0) {
    summary.tables[table] = { sourceRows: info.rowCount, batches: 0 };
    continue;
  }
  if (!Array.isArray(info.columns) || info.columns.length === 0) throw new Error(`No column metadata for ${table}`);
  const input = path.join(snapshot, `${table}.jsonl`);
  const lines = createInterface({ input: createReadStream(input), crlfDelay: Infinity });
  let batch = [];
  let bytes = 0;
  let batchNo = 0;
  const flush = async () => {
    if (!batch.length) return;
    batchNo += 1;
    const file = path.join(outDir, `${table}-${String(batchNo).padStart(4, '0')}.sql`);
    await writeFile(file, batch.join('\n') + '\n');
    if (apply) {
      const result = spawnSync('npx', ['wrangler', 'd1', 'execute', database, '--remote', '--file', file], {
        stdio: 'inherit', shell: process.platform === 'win32'
      });
      if (result.status !== 0) throw new Error(`Wrangler import failed for ${table}, batch ${batchNo}`);
    }
    batch = [];
    bytes = 0;
  };
  let readRows = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const sql = statement(table, info.columns, row);
    const size = Buffer.byteLength(sql, 'utf8') + 1;
    if (size > 450_000) throw new Error(`Single row in ${table} exceeds safe D1 batch size`);
    if (batch.length >= 75 || bytes + size > 450_000) await flush();
    batch.push(sql);
    bytes += size;
    readRows += 1;
  }
  await flush();
  if (readRows !== info.rowCount) throw new Error(`Row count mismatch in export file for ${table}: expected ${info.rowCount}, read ${readRows}`);
  summary.tables[table] = { sourceRows: readRows, batches: batchNo };
  process.stdout.write(`${apply ? 'Imported' : 'Prepared'} ${table}: ${readRows} rows in ${batchNo} batch(es)\\n`);
}
// Map the legacy file stores into their matching durable D1 tables. The private
// signing key is never read or imported. Historical signatures are preserved verbatim;
// signature replay against the configured public key is a separate staging gate.
const tracePath = '.data/audit-decision-traces.ndjson';
if (manifest.files[tracePath]?.present) {
  const rows = await readNdjson(tracePath);
  const sql = rows.map(row => statement('audit_decision_traces', [
    'trace_id','correlation_id','timestamp','policy_id','state_version','target_service',
    'metrics_snapshot_json','condition_result','action_decision','action_parameters_json',
    'confidence_score','triggered_by','signature_json'
  ], {
    trace_id: row.trace_id, correlation_id: row.correlation_id, timestamp: row.timestamp,
    policy_id: row.policy_id, state_version: row.state_version, target_service: row.target_service,
    metrics_snapshot_json: row.metrics_snapshot, condition_result: row.condition_result,
    action_decision: row.action_decision, action_parameters_json: row.action_parameters,
    confidence_score: row.confidence_score, triggered_by: row.triggered_by, signature_json: row.signature
  }));
  summary.filesystem.decisionTraces = { rows: rows.length, batches: await emitMappedStatements('audit-decision-traces', sql) };
}
const commandPath = '.data/signed-intervention-commands.ndjson';
if (manifest.files[commandPath]?.present) {
  const rows = await readNdjson(commandPath);
  const sql = rows.map(row => statement('signed_intervention_commands', [
    'command_id','policy_id','target_service','action','parameters_json','issued_at','expires_at',
    'state_version','signature_input_hash','signature_json','payload_json'
  ], {
    command_id: row.command_id, policy_id: row.policy_id, target_service: row.target_service,
    action: row.action, parameters_json: row.parameters, issued_at: row.issued_at,
    expires_at: row.expires_at, state_version: row.state_version,
    signature_input_hash: row.signature_input_hash, signature_json: row.signature,
    payload_json: row
  }));
  summary.filesystem.signedCommands = { rows: rows.length, batches: await emitMappedStatements('signed-commands', sql) };
}
const metricsPath = '.data/audit-observability-metrics.json';
if (manifest.files[metricsPath]?.present) {
  const rows = JSON.parse(await readFile(path.join(snapshot, 'filesystem', path.basename(metricsPath)), 'utf8'));
  const sql = rows.map(row => {
    const labels = Object.fromEntries(Object.entries(row.labels || {}).sort(([a], [b]) => a.localeCompare(b)));
    const labelsJson = JSON.stringify(labels);
    return statement('audit_metrics', ['metric_key','metric_name','value','labels_json','updated_at_utc'], {
      metric_key: `${row.metric_name}:${labelsJson}`, metric_name: row.metric_name,
      value: row.value, labels_json: labels, updated_at_utc: manifest.createdAt
    });
  });
  summary.filesystem.metrics = { rows: rows.length, batches: await emitMappedStatements('audit-metrics', sql) };
}
const alertsPath = '.data/audit-alerts.ndjson';
if (manifest.files[alertsPath]?.present) {
  const rows = await readNdjson(alertsPath);
  const sql = rows.map((row, index) => statement('audit_alert_history', [
    'history_id','alert_id','alert_type','severity','status','first_seen_at','last_seen_at',
    'target_service','correlation_id','threshold','reason','created_at_utc'
  ], {
    history_id: createHash('sha256').update(`${index}:${JSON.stringify(row)}`).digest('hex'),
    alert_id: row.alert_id, alert_type: row.alert_type, severity: row.severity,
    status: row.status, first_seen_at: row.first_seen_at, last_seen_at: row.last_seen_at,
    target_service: row.target_service, correlation_id: row.correlation_id,
    threshold: row.threshold, reason: row.reason, created_at_utc: manifest.createdAt
  }));
  summary.filesystem.alertHistory = { rows: rows.length, batches: await emitMappedStatements('audit-alert-history', sql) };
}
const runtimePath = '.data/policy-engine-state.json';
if (manifest.files[runtimePath]?.present) {
  const state = JSON.parse(await readFile(path.join(snapshot, 'filesystem', path.basename(runtimePath)), 'utf8'));
  const sql = statement('policy_engine_runtime_state',
    ['state_id','state_json','updated_at_utc'],
    { state_id: 'current', state_json: state, updated_at_utc: manifest.createdAt });
  summary.filesystem.policyRuntimeState = { rows: 1, batches: await emitMappedStatements('policy-runtime-state', [sql]) };
}
summary.filesystem.publicVerificationKey = manifest.files['signer-public.pem']?.present
  ? 'exported separately; configure as a Worker verification-key binding after verifying its fingerprint'
  : 'not present in source export';
await writeFile(path.join(outDir, 'import-manifest.json'), JSON.stringify(summary, null, 2) + '\n');
process.stdout.write(`${apply ? 'D1 import finished' : 'Dry run finished'}. SQL batches: ${outDir}\\n`);
if (!apply) process.stdout.write('Review the SQL and target schema, then rerun with --apply to write to REMOTE D1.\\n');
