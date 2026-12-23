import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readGrowthSummary, readGrowthSeries, readGrowthCohorts, readGrowthUserJourney } from './growthReadService.js';
import type { D1Database } from './sentReports.js';

const mocks = vi.hoisted(() => ({
  listAuthUserRecords: vi.fn(), listAccountsOnD1: vi.fn(), listGrowthEventsOnD1: vi.fn(),
  listGrowthEventsForAccountOnD1: vi.fn(), listAccountActiveDaysOnD1: vi.fn(),
  listAccountActiveDaysForAccountOnD1: vi.fn(), listMachineSummariesOnD1: vi.fn()
}));
vi.mock('./authUsers.js', () => ({ listAuthUserRecords: mocks.listAuthUserRecords }));
vi.mock('./identityStores.js', () => ({ listAccountsOnD1: mocks.listAccountsOnD1 }));
vi.mock('./growthReadStore.js', () => ({
  listGrowthEventsOnD1: mocks.listGrowthEventsOnD1,
  listGrowthEventsForAccountOnD1: mocks.listGrowthEventsForAccountOnD1,
  listAccountActiveDaysOnD1: mocks.listAccountActiveDaysOnD1,
  listAccountActiveDaysForAccountOnD1: mocks.listAccountActiveDaysForAccountOnD1
}));
vi.mock('./machineSummaries.js', () => ({ listMachineSummariesOnD1: mocks.listMachineSummariesOnD1 }));

const account = {
  accountId: 'account-1', primaryEmail: 'person@example.com', displayName: 'Person',
  emailVerified: true, status: 'active', authProvider: null, lastLoginAt: null,
  createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z'
};
const activated = {
  eventId: 'event-1', eventKey: 'activation:account-1', eventType: 'account_activated',
  accountId: 'account-1', userId: 'person@example.com', deviceId: 'device-1', orgId: 'org-1',
  machineId: 'machine-1', occurredAtUtc: '2026-12-03T08:00:00.000Z', source: 'growth',
  activityDate: '2026-12-03', metadata: { activeDayCount: 2 }, createdAtUtc: '2026-12-03T08:00:01.000Z'
};
const activeDay = {
  accountId: 'account-1', activityDate: '2026-12-04',
  firstActivityAtUtc: '2026-12-04T08:00:00.000Z', lastActivityAtUtc: '2026-12-04T16:00:00.000Z',
  lastMachineId: 'machine-1', sourceCount: 2, updatedAtUtc: '2026-12-04T16:00:00.000Z'
};
const machine = {
  machineId: 'machine-1', reportedAtUtc: new Date().toISOString(), accountId: 'account-1',
  agentVersion: '1.2.90'
};
describe('D1 growth analytics', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listAuthUserRecords.mockResolvedValue([{
      account_id: 'account-1', user_id: 'person@example.com', source: 'custom',
      created_at: '2026-12-01T08:00:00.000Z'
    }]);
    mocks.listAccountsOnD1.mockResolvedValue([account]);
    mocks.listGrowthEventsOnD1.mockResolvedValue([activated, {
      ...activated, eventId: 'install-1', eventKey: 'install:machine-1', eventType: 'machine_installed',
      accountId: null, occurredAtUtc: '2026-12-02T08:00:00.000Z', machineId: 'machine-1'
    }]);
    mocks.listGrowthEventsForAccountOnD1.mockResolvedValue([activated]);
    mocks.listAccountActiveDaysOnD1.mockResolvedValue([activeDay]);
    mocks.listAccountActiveDaysForAccountOnD1.mockResolvedValue([activeDay]);
    mocks.listMachineSummariesOnD1.mockResolvedValue([machine]);
  });
  it('computes summary, series, cohort and user journey from D1 stores', async () => {
    const db = {} as D1Database;
    const summary = await readGrowthSummary(db, 30);
    expect(summary).toMatchObject({
      totalRegisteredUsers: 1, newRegisteredUsers: 1, activatedUsers: 1,
      totalInstalls: 1, reportingMachines48h: 1, linkedMachines: 1, unlinkedMachines: 0,
      installToRegistrationRatePct: 100
    });
    const series = await readGrowthSeries(db, {
      metric: 'registrations', interval: 'day',
      from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T23:59:59.000Z'
    });
    expect(series?.points).toHaveLength(1);
    expect(series?.points[0]?.value).toBe(1);
    const cohorts = await readGrowthCohorts(db, { limit: 10 });
    expect(cohorts.rows).toHaveLength(1);
    expect(cohorts.rows[0]).toMatchObject({ cohortDate: '2026-12-01', registeredUsers: 1, activatedUsers: 1 });
    const journey = await readGrowthUserJourney(db, 'account-1');
    expect(journey).toMatchObject({ accountId: 'account-1', userId: 'person@example.com', activeDays: ['2026-12-04'] });
    expect(journey?.events).toHaveLength(1);
  });
});
