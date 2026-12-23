#!/usr/bin/env node
/**
 * Read-only PostgreSQL + filesystem export for the Cloudflare D1 migration.
 *
 * Usage:
 *   PORTA_CONTROL_PLANE_DATABASE_URL=... node cloudflare/scripts/export-postgres.mjs --out ./migration-export
 *
 * The output contains customer/account data and must be treated as sensitive.
 * It is written locally only. No network upload is performed. Private signing
 * keys and environment files are deliberately excluded.
 */
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import pg from 'pg';

const { Client } = pg;
const args = process.argv.slice(2);
function arg(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const outDir = path.resolve(arg('--out', './migration-export'));
const databaseUrl = process.env.PORTA_CONTROL_PLANE_DATABASE_URL?.trim()
  || process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error('Set PORTA_CONTROL_PLANE_DATABASE_URL or DATABASE_URL in the local environment.');
}
const tables = [
  'accounts','organizations','memberships','devices','device_credential_issuances',
  'consent_records','machine_summaries','machine_action_events','auth_users',
  'auth_sessions','growth_events','account_active_day','digest_log','daily_stats',
  'weekly_digest_log','user_history','message_rotation','machine_uptime_samples',
  'app_category_labels','sent_reports'
];
const filesystemFiles = [
  '.data/audit-decision-traces.ndjson',
  '.data/signed-intervention-commands.ndjson',
  '.data/audit-observability-metrics.json',
  '.data/audit-alerts.ndjson',
  '.data/policy-engine-state.json',
  'signer-public.pem'
];
const hash = value => createHash('sha256').update(value).digest('hex');
await mkdir(path.dirname(outDir), { recursive: true });
await mkdir(outDir); // refuse to overwrite an existing snapshot
const client = new Client({
  connectionString: databaseUrl,
  ssl: /render\.com/i.test(databaseUrl) || /sslmode=require/i.test(databaseUrl)
    ? { rejectUnauthorized: true } : undefined
});
const manifest = {
  format: 'reporta-postgres-export-v1',
  createdAt: new Date().toISOString(),
  source: 'postgresql',
  tables: {},
  files: {},
  excluded: ['signer-private.pem','environment variables and secrets','runtime-only in-memory state']
};
try {
  await client.connect();
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  for (const table of tables) {
    const exists = await client.query(
      'SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2',
      ['public', table]
    );
    if (!exists.rowCount) {
      manifest.tables[table] = { present: false, rowCount: 0, columns: [], sha256: hash('') };
      continue;
    }
    const cols = await client.query(
      'SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position',
      ['public', table]
    );
    const columns = cols.rows.map(row => row.column_name);
    const pkResult = await client.query(
      `SELECT kcu.column_name FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name=kcu.constraint_name AND tc.table_schema=kcu.table_schema
       WHERE tc.table_schema=$1 AND tc.table_name=$2 AND tc.constraint_type='PRIMARY KEY'
       ORDER BY kcu.ordinal_position`,
      ['public', table]
    );
    const primaryKey = pkResult.rows.map(row => row.column_name);
    const target = path.join(outDir, `${table}.jsonl`);
    const stream = createWriteStream(target, { encoding: 'utf8', flags: 'w' });
    const digest = createHash('sha256');
    const cursor = `reporta_export_${table}`;
    const orderBy = primaryKey.length ? primaryKey.map(column => `"${column}"`).join(', ') : '1';
    await client.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR SELECT * FROM public."${table}" ORDER BY ${orderBy}`);
    let rowCount = 0;
    while (true) {
      const batch = await client.query(`FETCH FORWARD 500 FROM ${cursor}`);
      if (batch.rows.length === 0) break;
      for (const row of batch.rows) {
        const line = JSON.stringify(row) + '\n';
        if (!stream.write(line)) await once(stream, 'drain');
        digest.update(line);
        rowCount += 1;
      }
    }
    await client.query(`CLOSE ${cursor}`);
    stream.end();
    await once(stream, 'finish');
    manifest.tables[table] = {
      present: true, rowCount, columns, primaryKey, sha256: digest.digest('hex')
    };
    process.stdout.write(`Exported ${table}: ${rowCount} rows\\n`);
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  throw error;
} finally {
  await client.end();
}

for (const relative of filesystemFiles) {
  try {
    const bytes = await readFile(path.resolve(relative));
    const target = path.join(outDir, 'filesystem', path.basename(relative));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx' });
    manifest.files[relative] = { present: true, bytes: bytes.length, sha256: hash(bytes) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    manifest.files[relative] = { present: false, bytes: 0, sha256: hash('') };
  }
}
await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
process.stdout.write(`Export complete: ${outDir}\\nManifest: ${path.join(outDir, 'manifest.json')}\\n`);
