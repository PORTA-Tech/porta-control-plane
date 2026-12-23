import { describe, expect, it, vi } from 'vitest';
import { readAdapterControlsOnD1, writeAdapterControlsOnD1, DEFAULT_ADAPTER_CONTROLS_ON_D1, type AdapterControlsOnD1 } from './adapterStore.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
vi.mock('./operatorAuditStore.js', () => ({ appendOperatorAuditEventOnD1: vi.fn(async () => ({ eventId: 'event-1' })) }));
describe('D1 adapter controls store', () => {
  it('returns defaults when no adapter state has been stored', async () => {
    const statement = {
      bind: vi.fn(() => statement), run: vi.fn(async () => ({ success: true })),
      first: vi.fn(async () => null), all: vi.fn(async () => ({ success: true, results: [] }))
    } as unknown as D1PreparedStatement;
    const db = { prepare: vi.fn(() => statement) } as unknown as D1Database;
    await expect(readAdapterControlsOnD1(db)).resolves.toEqual(DEFAULT_ADAPTER_CONTROLS_ON_D1);
  });
  it('persists valid adapter controls in D1', async () => {
    const statement = {
      bind: vi.fn(() => statement), run: vi.fn(async () => ({ success: true })),
      first: vi.fn(async () => null), all: vi.fn(async () => ({ success: true, results: [] }))
    } as unknown as D1PreparedStatement;
    const db = { prepare: vi.fn(() => statement) } as unknown as D1Database;
    const controls: AdapterControlsOnD1 = { featureAdapterEnabled: true, allowedCohorts: ['canary-1'],
      rateLimit: 50, circuitBreakerThreshold: 4, schemaVersion: '1.1.0', promotionStage: 'LIMITED' as const };
    await writeAdapterControlsOnD1(db, controls, 'operator-1');
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO adapter_runtime_state'));
    expect(statement.bind).toHaveBeenCalledWith(JSON.stringify(controls), expect.any(String));
  });
});
