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
}
for (const [relative, info] of Object.entries(manifest.files)) {
  if (!info.present) continue;
  const bytes = await readFile(path.join(snapshot, 'filesystem', path.basename(relative)));
  if (bytes.length !== info.bytes || digest().update(bytes).digest('hex') !== info.sha256) {
    failures.push(`${relative}: filesystem checksum/size mismatch`);
  }
}
const sql = countSql.join('\nUNION ALL\n') + ';\n';
await writeFile(path.join(snapshot, 'reconcile-d1-counts.sql'), sql);
if (failures.length) {
  process.stderr.write(failures.join('\n') + '\n');
  process.exitCode = 1;
} else {
  process.stdout.write('Local export verification passed.\n');
  process.stdout.write(`Tables checked: ${Object.keys(manifest.tables).length}; filesystem entries checked: ${Object.keys(manifest.files).length}.\n`);
  process.stdout.write(`D1 count query generated: ${path.join(snapshot, 'reconcile-d1-counts.sql')}\n`);
  process.stdout.write('Run that SQL against the imported staging D1 database and compare each row_count with manifest.json.\n');
}
