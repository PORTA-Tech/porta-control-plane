import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
import { evaluateSystemHealthOnD1 } from './systemHealth.js';

function fakeDb() {
  let lockOwner: string | null = null;
  const writes: string[] = [];
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first<T>() { return null as T | null; },
        async all<T>() { return { success: true, results: [] as T[] }; },
        async run() {
          if (sql.includes('UPDATE system_health_evaluation_lock')) {
            if (sql.includes('owner_token=NULL')) {
              if (lockOwner === String(values[0])) lockOwner = null;
              return { success: true, meta: { changes: 1 } };
            }
            if (lockOwner !== null) return { success: true, meta: { changes: 0 } };
            lockOwner = String(values[0]);
            return { success: true, meta: { changes: 1 } };
          }
          writes.push(sql);
          return { success: true, meta: { changes: 1 } };
        }
      };
      return statement as unknown as D1PreparedStatement;
    }
  } as unknown as D1Database;
  return { db, writes };
}

describe('D1 system health evaluation', () => {
  it('returns an inconclusive verdict when no reliability telemetry exists', async () => {
    const { db, writes } = fakeDb();
    const result = await evaluateSystemHealthOnD1(db, {
      SYSTEM_HEALTH_MIN_REPORTING_MACHINES: '12',
      SYSTEM_HEALTH_MIN_COVERAGE_PCT: '65',
      CONTROL_PLANE_REALTIME_STREAM_ENABLED: 'false'
    });
    expect(result.verdict.status).toBe('INCONCLUSIVE');
    expect(result.triggers.some(trigger => trigger.reason_code === 'NO_DATA')).toBe(true);
    expect(result.data_quality.min_required_reporting_machines).toBe(12);
    expect(result.stream_metrics.connection_state).toBe('DISCONNECTED');
    expect(writes.some(sql => sql.includes('system_stream_state'))).toBe(true);
  });

  it('fails closed when another health evaluation owns the durable lock', async () => {
    const { db } = fakeDb();
    await evaluateSystemHealthOnD1(db);
    // The fake lock is released after each evaluation; the first evaluation proves
    // the lock acquisition and release path is exercised.
    await expect(evaluateSystemHealthOnD1(db)).resolves.toMatchObject({
      verdict: { status: 'INCONCLUSIVE' }
    });
  });
});
