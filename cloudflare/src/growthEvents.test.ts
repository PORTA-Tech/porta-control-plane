import { describe, expect, it, vi } from 'vitest';
import { appendGrowthEventOnD1 } from './growthEvents.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

describe('D1 growth events', () => {
  it('writes normalized lifecycle events with idempotent event keys', async () => {
    const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
    let sql = '';
    let values: unknown[] = [];
    const db: D1Database = {
      prepare: (query: string) => {
        sql = query;
        const statement: D1PreparedStatement = {
          bind: (...args: unknown[]) => { values = args; return statement; },
          run,
          first: async () => null,
          all: async () => ({ success: true, results: [] })
        };
        return statement;
      }
    };
    await appendGrowthEventOnD1(db, {
      eventKey: 'account_registered:account-1',
      eventType: 'account_registered',
      accountId: 'account-1',
      userId: 'person@example.com',
      occurredAtUtc: '2026-12-23T08:00:00Z',
      source: 'auth_register',
      metadata: { role: 'developer' }
    });
    expect(sql).toContain('ON CONFLICT(event_key) DO NOTHING');
    expect(values[1]).toBe('account_registered:account-1');
    expect(values[2]).toBe('account_registered');
    expect(JSON.parse(String(values[10]))).toEqual({ metadata: { role: 'developer' } });
    expect(run).toHaveBeenCalledTimes(1);
  });
});
