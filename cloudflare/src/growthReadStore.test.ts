import { describe, expect, it, vi } from 'vitest';
import { listGrowthEventsOnD1, listGrowthEventsForAccountOnD1, listAccountActiveDaysOnD1 } from './growthReadStore.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

describe('D1 growth read stores', () => {
  it('maps growth event columns and payload metadata', async () => {
    const rows = [{
      event_id: 'event-1', event_key: 'activation:1', event_type: 'account_activated',
      account_id: 'account-1', user_id: 'person@example.com', device_id: 'device-1',
      org_id: 'org-1', machine_id: 'machine-1', occurred_at_utc: '2026-12-22T12:00:00.000Z',
      source: 'growth', payload_json: JSON.stringify({ activityDate: '2026-12-22', metadata: { activeDayCount: 4 } }),
      created_at_utc: '2026-12-22T12:00:01.000Z'
    }];
    const all = vi.fn(async () => ({ success: true, results: rows }));
    const statement = { bind: vi.fn(() => statement), run: vi.fn(async () => ({ success: true })),
      first: vi.fn(async () => null), all } as unknown as D1PreparedStatement;
    const db = { prepare: vi.fn(() => statement) } as unknown as D1Database;
    const [event] = await listGrowthEventsOnD1(db);
    expect(event).toMatchObject({ eventId: 'event-1', eventType: 'account_activated',
      accountId: 'account-1', activityDate: '2026-12-22', metadata: { activeDayCount: 4 } });
    await expect(listGrowthEventsForAccountOnD1(db, 'account-1')).resolves.toHaveLength(1);
    expect(statement.bind).toHaveBeenCalledWith('account-1');
  });

  it('maps snake-case active-day rows into the analytics model', async () => {
    const statement = {
      bind: vi.fn(() => statement), run: vi.fn(async () => ({ success: true })),
      first: vi.fn(async () => null),
      all: vi.fn(async () => ({ success: true, results: [{
        account_id: 'account-1', activity_date: '2026-12-22',
        first_activity_at_utc: '2026-12-22T08:00:00.000Z', last_activity_at_utc: '2026-12-22T16:00:00.000Z',
        last_machine_id: 'machine-1', source_count: 3, updated_at_utc: '2026-12-22T16:00:01.000Z'
      }] }))
    } as unknown as D1PreparedStatement;
    const db = { prepare: vi.fn(() => statement) } as unknown as D1Database;
    await expect(listAccountActiveDaysOnD1(db)).resolves.toEqual([{
      accountId: 'account-1', activityDate: '2026-12-22',
      firstActivityAtUtc: '2026-12-22T08:00:00.000Z', lastActivityAtUtc: '2026-12-22T16:00:00.000Z',
      lastMachineId: 'machine-1', sourceCount: 3, updatedAtUtc: '2026-12-22T16:00:01.000Z'
    }]);
  });
});
