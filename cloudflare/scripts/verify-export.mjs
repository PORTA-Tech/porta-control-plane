#!/usr/bin/env node
/** Verify local export hashes/row counts and generate target-D1 count checks. */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

const snapshotArg = process.argv.indexOf('--snapshot');
const snapshot = path.resolve(snapshotArg >= 0 ? process.argv[snapshotArg + 1] : './migration-export');
const manifest = JSON.parse(await readFile(path.join(snapshot, 'manifest.json'), 'utf8'));
if (manifest.format !== 'reporta-postgres-export-v1') throw new Error('Unsupported export manifest.');
const digest = () => createHash('sha256');
const failures = [];
const countSql = [];
const expectedD1Counts = {};\nconst expectedPrimaryKeyHashes = {};\nconst reportHtmlHashes = {};
for (const [table, info] of Object.entries(manifest.tables)) {
  if (!info.present) continue;
  const hash = digest();
  let rows = 0;
  const lines = createInterface({ input: createReadStream(path.join(snapshot, `${table}.jsonl`)), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    hash.update(line + '\n');
    rows += 1;
  }
  const actualHash = hash.digest('hex');
  if (rows !== info.rowCount) failures.push(`${table}: row count ${rows} != ${info.rowCount}`);
  if (actualHash !== info.sha256) failures.push(`${table}: SHA-256 mismatch`);
  countSql.push(`SELECT '${table}' AS table_name, COUNT(*) AS row_count FROM "${table}"`);
  expectedD1Counts[table] = info.rowCount;\n  if (Array.isArray(info.primaryKey) && info.primaryKey.length) {\n    expectedPrimaryKeyHashes[table] = { columns: info.primaryKey, sha256: primaryKeyHash.digest('hex') };\n    const keyColumns = info.primaryKey.map(column => `\"${column}\"`).join(', ');\n    countSql.push(`SELECT '${table}:keys' AS table_name, COUNT(*) AS row_count FROM \"${table}\"`);\n  }
}
for (const [relative, info] of Object.entries(manifest.files)) {
  if (!info.present) continue;
  const bytes = await readFile(path.join(snapshot, 'filesystem', path.basename(relative)));
  if (bytes.length !== info.bytes || digest().update(bytes).digest('hex') !== info.sha256) {
    failures.push(`${relative}: filesystem checksum/size mismatch`);
  }
}
for (const [relative, targetTable] of [
  ['.data/audit-decision-traces.ndjson', 'audit_decision_traces'],
  ['.data/signed-intervention-commands.ndjson', 'signed_intervention_commands'],
  ['.data/audit-alerts.ndjson', 'audit_alert_history']
]) {
  const info = manifest.files[relative];
  if (!info?.present) continue;
  const content = await readFile(path.join(snapshot, 'filesystem', path.basename(relative)), 'utf8');
  const rows = content.split('\n').filter(line => line.trim()).length;
  expectedD1Counts[targetTable] = rows;
  countSql.push(`SELECT '${targetTable}' AS table_name, COUNT(*) AS row_count FROM "${targetTable}"`);
}
if (manifest.files['.data/audit-observability-metrics.json']?.present) {
  const metrics = JSON.parse(await readFile(path.join(snapshot, 'filesystem', 'audit-observability-metrics.json'), 'utf8'));
  expectedD1Counts.audit_metrics = metrics.length;
  countSql.push(`SELECT 'audit_metrics' AS table_name, COUNT(*) AS row_count FROM "audit_metrics"`);
}
if (manifest.files['.data/policy-engine-state.json']?.present) {
  expectedD1Counts.policy_engine_runtime_state = 1;
  countSql.push(`SELECT 'policy_engine_runtime_state' AS table_name, COUNT(*) AS row_count FROM "policy_engine_runtime_state"`);
}
const sql = countSql.join('\nUNION ALL\n') + ';\n';
await writeFile(path.join(snapshot, 'reconcile-d1-counts.sql'), sql);
await writeFile(path.join(snapshot, 'reconcile-d1-expected.json'), JSON.stringify(expectedD1Counts, null, 2) + '\n');
if (failures.length) {
  process.stderr.write(failures.join('\n') + '\n');
  process.exitCode = 1;
} else {
  process.stdout.write('Local export verification passed.\n');
  process.stdout.write(`Tables checked: ${Object.keys(manifest.tables).length}; filesystem entries checked: ${Object.keys(manifest.files).length}.\n`);
  process.stdout.write(`D1 count query generated: ${path.join(snapshot, 'reconcile-d1-counts.sql')}\nExpected D1 counts: ${path.join(snapshot, 'reconcile-d1-expected.json')}\n`);
  process.stdout.write('Run that SQL against the imported staging D1 database and compare each row_count with manifest.json.\n');
}
