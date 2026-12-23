#!/usr/bin/env node
/** Verify local export hashes and prepare D1 count/key/frozen-report checks. */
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
const keySql = [];
const expected = { counts: {}, primaryKeys: {}, sentReports: {} };

for (const [table, info] of Object.entries(manifest.tables)) {
  if (!info.present) continue;
  const hash = digest();
  const keyHash = digest();
  let rows = 0;
  const lines = createInterface({ input: createReadStream(path.join(snapshot, `${table}.jsonl`)), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    hash.update(line + '\n');
    if (Array.isArray(info.primaryKey) && info.primaryKey.length) {
      keyHash.update(JSON.stringify(info.primaryKey.map(column => row[column])) + '\n');
    }
    if (table === 'sent_reports') {
      expected.sentReports[row.report_id] = {
        pageToken: row.page_token ?? null,
        pageHtmlSha256: digest().update(String(row.page_html ?? '')).digest('hex'),
        pageHtmlBytes: Buffer.byteLength(String(row.page_html ?? ''), 'utf8')
      };
    }
    rows += 1;
  }
  if (rows !== info.rowCount) failures.push(`${table}: row count ${rows} != ${info.rowCount}`);
  if (hash.digest('hex') !== info.sha256) failures.push(`${table}: SHA-256 mismatch`);
  countSql.push(`SELECT '${table}' AS table_name, COUNT(*) AS row_count FROM "${table}"`);
  expected.counts[table] = info.rowCount;
  if (Array.isArray(info.primaryKey) && info.primaryKey.length) {
    expected.primaryKeys[table] = { columns: info.primaryKey, sha256: keyHash.digest('hex') };
    const columns = info.primaryKey.map(column => `"${column}"`).join(', ');
    keySql.push(`SELECT '${table}' AS table_name, ${columns} FROM "${table}" ORDER BY ${columns}`);
  }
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
  expected.counts[targetTable] = rows;
  countSql.push(`SELECT '${targetTable}' AS table_name, COUNT(*) AS row_count FROM "${targetTable}"`);
}
if (manifest.files['.data/audit-observability-metrics.json']?.present) {
  const metrics = JSON.parse(await readFile(path.join(snapshot, 'filesystem', 'audit-observability-metrics.json'), 'utf8'));
  expected.counts.audit_metrics = metrics.length;
  countSql.push(`SELECT 'audit_metrics' AS table_name, COUNT(*) AS row_count FROM "audit_metrics"`);
}
if (manifest.files['.data/policy-engine-state.json']?.present) {
  expected.counts.policy_engine_runtime_state = 1;
  countSql.push(`SELECT 'policy_engine_runtime_state' AS table_name, COUNT(*) AS row_count FROM "policy_engine_runtime_state"`);
}
const reportsInfo = manifest.tables.sent_reports;
if (reportsInfo?.present) {
  keySql.push('SELECT report_id, page_token, length(page_html) AS page_html_chars, hex(CAST(page_html AS BLOB)) AS page_html_hex FROM sent_reports ORDER BY report_id');
}
await writeFile(path.join(snapshot, 'reconcile-d1-counts.sql'), countSql.join('\nUNION ALL\n') + ';\n');
await writeFile(path.join(snapshot, 'reconcile-d1-keys-and-reports.sql'), keySql.join(';\n') + (keySql.length ? ';\n' : ''));
await writeFile(path.join(snapshot, 'reconcile-d1-expected.json'), JSON.stringify(expected, null, 2) + '\n');

if (failures.length) {
  process.stderr.write(failures.join('\n') + '\n');
  process.exitCode = 1;
} else {
  process.stdout.write('Local export verification passed.\n');
  process.stdout.write(`Tables checked: ${Object.keys(manifest.tables).length}; filesystem entries checked: ${Object.keys(manifest.files).length}.\n`);
  process.stdout.write('Generated reconcile-d1-counts.sql and reconcile-d1-keys-and-reports.sql.\n');
  process.stdout.write('The report query returns frozen HTML as hex; keep its output private and compare decoded HTML SHA-256 plus page_token against reconcile-d1-expected.json.\n');
}
