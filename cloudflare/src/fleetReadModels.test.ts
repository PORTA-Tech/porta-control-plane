import { describe, expect, it, vi } from 'vitest';
import { listJoinedMachineSummariesOnD1, getJoinedMachineSummaryOnD1 } from './fleetReadModels.js';
import type { D1Database } from './sentReports.js';
vi.mock('./machineSummaries.js', () => ({ listMachineSummariesOnD1: vi.fn() }));
vi.mock('./identityStores.js', () => ({ getAccount: vi.fn(), getOrganization: vi.fn(), listMembershipsForAccount: vi.fn() }));
vi.mock('./devices.js', () => ({ getDeviceProfile: vi.fn() }));
import { listMachineSummariesOnD1 } from './machineSummaries.js';
import { getAccount, getOrganization, listMembershipsForAccount } from './identityStores.js';
import { getDeviceProfile } from './devices.js';
const summary = {
  machineId: 'machine-1', machineName: 'Work PC', userName: 'User', agentVersion: '1.2.90',
  schemaVersion: '1', policyVersion: '1', reportedAtUtc: new Date().toISOString(),
  agentRunning: true, userSessionConnected: true, activityDetected: true, captureContext: 'focus',
  keyboardSignalActive: true, mouseSignalActive: true, backendConnected: true, localApiAuthReady: true,
  dbMigrationFailed: false, focusEpisodeQuality: 0.9, focusEpisodeSeconds: 100, focusEpisodeState: 'keep',
  deepWorkActive: true, pressureLevel: 0.2, pressureConfidence: 0.9, overloadActive: false,
  breakNeeded: false, calibrationStage: 'ready', trustTier: 'trusted', modelConfidence: 0.9,
  partialData: false, missingMajorChannels: [], accountId: 'account-1', orgId: 'org-1', deviceId: 'device-1',
  lastAcceptedInputAgeSeconds: 5
};
describe('D1 fleet read models', () => {
  it('reuses account, organization, membership and device reads across fleet rows', async () => {
    vi.mocked(listMachineSummariesOnD1).mockResolvedValue([
      summary as never, { ...summary, machineId: 'machine-2' } as never
    ]);
    vi.mocked(getAccount).mockResolvedValue({ displayName: 'User Name', primaryEmail: 'user@example.com' } as never);
    vi.mocked(getOrganization).mockResolvedValue({ orgName: 'Org' } as never);
    vi.mocked(listMembershipsForAccount).mockResolvedValue([{ accountId: 'account-1', orgId: 'org-1', status: 'active', role: 'owner' }] as never);
    vi.mocked(getDeviceProfile).mockResolvedValue({ status: 'active', revokedAt: null } as never);
    const rows = await listJoinedMachineSummariesOnD1({} as D1Database);
    expect(rows).toHaveLength(2);
    expect(getAccount).toHaveBeenCalledTimes(1);
    expect(getOrganization).toHaveBeenCalledTimes(1);
    expect(listMembershipsForAccount).toHaveBeenCalledTimes(1);
    expect(getDeviceProfile).toHaveBeenCalledTimes(1);
  });

  it('does not borrow a membership role from a different organization', async () => {
    vi.mocked(listMachineSummariesOnD1).mockResolvedValue([summary as never]);
    vi.mocked(getAccount).mockResolvedValue(null);
    vi.mocked(getOrganization).mockResolvedValue(null);
    vi.mocked(getDeviceProfile).mockResolvedValue(null);
    vi.mocked(listMembershipsForAccount).mockResolvedValue([
      { accountId: 'account-1', orgId: 'other-org', status: 'active', role: 'admin' },
      { accountId: 'account-1', orgId: 'org-1', status: 'invited', role: 'member' }
    ] as never);
    const [row] = await listJoinedMachineSummariesOnD1({} as D1Database);
    expect(row?.role).toBe('member');
  });

  it('joins machine summaries to account, organization, membership and device profiles', async () => {
    vi.mocked(listMachineSummariesOnD1).mockResolvedValue([summary as never]);
    vi.mocked(getAccount).mockResolvedValue({ displayName: 'User Name', primaryEmail: 'user@example.com' } as never);
    vi.mocked(getOrganization).mockResolvedValue({ orgName: 'Org' } as never);
    vi.mocked(listMembershipsForAccount).mockResolvedValue([{ accountId: 'account-1', orgId: 'org-1', status: 'active', role: 'owner' }] as never);
    vi.mocked(getDeviceProfile).mockResolvedValue({ status: 'active', revokedAt: null } as never);
    const db = {} as D1Database;
    const [row] = await listJoinedMachineSummariesOnD1(db);
    expect(row).toMatchObject({ displayName: 'User Name', primaryEmail: 'user@example.com', orgName: 'Org', role: 'owner', deviceStatus: 'active', presence: 'online', hasInputData: true });
    await expect(getJoinedMachineSummaryOnD1(db, 'missing')).resolves.toBeNull();
  });
});
