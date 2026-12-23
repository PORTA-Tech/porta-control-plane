import { describe, expect, it, vi } from 'vitest';
import { appendMachineActionEventOnD1, isMachineActionEvent, listMachineActionEventsForMachineOnD1, listRecentMachineActionEventsOnD1 } from './machineActions.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

const event = {
  machineId: 'machine-1', userName: 'Person', interventionId: 'intervention-1',
  action: 'short_break', actionCategory: 'break', decisionState: 'approved',
  executionState: 'completed', verifiedState: 'verified',
  timestampUtc: '2026-12-23T08:00:00.000Z', appliedAtUtc: null,
  errorCode: null, policyId: 'policy-1', whatChanged: 'break started',
  howToUndo: 'resume work', deliverySurface: 'toast', interactionKind: 'click',
  breakKind: 'short_break', promptOutcome: 'accepted', overlayState: 'closed'
};

describe('D1 machine action events', () => {
  it('validates the existing event contract', () => {
    expect(isMachineActionEvent(event)).toBe(true);
    expect(isMachineActionEvent({ ...event, interventionId: '' })).toBe(false);
  });

  it('reads machine-scoped and recent events in descending timestamp order with bounded limits', async () => {
    const rows = [{ payload_json: JSON.stringify(event) }];
    const all = vi.fn(async () => ({ success: true, results: rows })) as unknown as D1PreparedStatement['all'];
    const bind = vi.fn(() => statement);
    const statement: D1PreparedStatement = { bind, run: async () => ({ success: true }), first: async () => null, all };
    const db = { prepare: vi.fn(() => statement) } as unknown as D1Database;
    await expect(listMachineActionEventsForMachineOnD1(db, 'machine-1', 25)).resolves.toEqual([event]);
    expect(bind).toHaveBeenCalledWith('machine-1', 25);
    await expect(listRecentMachineActionEventsOnD1(db, 2000)).resolves.toEqual([event]);
    expect(bind).toHaveBeenLastCalledWith(1000);
  });

  it('upserts events idempotently using the existing uniqueness key', async () => {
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
    await appendMachineActionEventOnD1(db, event as never);
    expect(sql).toContain('ON CONFLICT(machine_id, intervention_id, timestamp_utc, action, execution_state, verified_state)');
    expect(values[0]).toBe(event.machineId);
    expect(values[14]).toContain('"interventionId":"intervention-1"');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
