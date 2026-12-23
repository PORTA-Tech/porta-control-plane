#!/usr/bin/env node
/**
 * Build (and optionally apply) a D1 import from export-postgres.mjs output.
 *
 * Default is DRY RUN: writes bounded SQL batches under <snapshot>/d1-import.
 * Add --apply to execute them against the named REMOTE D1 database.
 * Run only against a fresh staging database after applying all migrations.
 */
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
const summary = { format: 'reporta-d1-import-v1', database, dryRun: !apply, tables: {} };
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
    await writeFile(file, batch.join('\n') + '\n', { flag: 'wx' });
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
summary.filesystem = {
  note: 'Filesystem audit exports are preserved under filesystem/ but require the dedicated audit-store import mapping; they are not inserted into unrelated tables.'
};
await writeFile(path.join(outDir, 'import-manifest.json'), JSON.stringify(summary, null, 2) + '\n');
process.stdout.write(`${apply ? 'D1 import finished' : 'Dry run finished'}. SQL batches: ${outDir}\\n`);
if (!apply) process.stdout.write('Review the SQL and target schema, then rerun with --apply to write to REMOTE D1.\\n');
