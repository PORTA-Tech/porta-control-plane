import type { D1Database } from './sentReports.js';
import type { MachineActionEvent } from '@porta/api-contracts';
import { listMachineActionEventsForMachineOnD1, listRecentMachineActionEventsOnD1 } from './machineActions.js';
import { getAccount, getOrganization, listMembershipsForAccount } from './identityStores.js';
import { getDeviceProfile } from './devices.js';
import { listMachineSummariesOnD1, type MachineSummary } from './machineSummaries.js';

export type JoinedMachineSummaryOnD1 = MachineSummary & {
  displayName: string | null; primaryEmail: string | null; orgName: string | null; role: string | null;
  deviceStatus: string | null; deviceRevokedAt: string | null;
  presence: 'online' | 'recent' | 'offline'; offlineSinceUtc: string | null;
  hasInputData: boolean; selfTestEffective: string | null; agentOutdated: boolean;
  latestKnownAgentVersion: string | null;
};
function versionTuple(value: unknown): [number, number, number] | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}
function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  return 0;
}
function latestVersion(rows: MachineSummary[]): string | null {
  let latest: { version: string; tuple: [number, number, number] } | null = null;
  for (const row of rows) {
    const tuple = versionTuple(row.agentVersion);
    if (tuple && (!latest || compareVersions(tuple, latest.tuple) > 0)) latest = { version: row.agentVersion.trim(), tuple };
  }
  return latest?.version ?? null;
}
type IdentityJoinFieldsOnD1 = {
  displayName: string | null; primaryEmail: string | null; orgName: string | null; role: string | null;
  deviceStatus: string | null; deviceRevokedAt: string | null;
};
class IdentityJoinCacheOnD1 {
  private accounts = new Map<string, ReturnType<typeof getAccount>>();
  private devices = new Map<string, ReturnType<typeof getDeviceProfile>>();
  private organizations = new Map<string, ReturnType<typeof getOrganization>>();
  private memberships = new Map<string, ReturnType<typeof listMembershipsForAccount>>();
  private account(db: D1Database, id: string) {
    let value = this.accounts.get(id);
    if (!value) { value = getAccount(db, id); this.accounts.set(id, value); }
    return value;
  }
  private device(db: D1Database, id: string) {
    let value = this.devices.get(id);
    if (!value) { value = getDeviceProfile(db, id); this.devices.set(id, value); }
    return value;
  }
  private organization(db: D1Database, id: string) {
    let value = this.organizations.get(id);
    if (!value) { value = getOrganization(db, id); this.organizations.set(id, value); }
    return value;
  }
  private accountMemberships(db: D1Database, id: string) {
    let value = this.memberships.get(id);
    if (!value) { value = listMembershipsForAccount(db, id); this.memberships.set(id, value); }
    return value;
  }
  async resolve(db: D1Database, accountId: string | null, orgId: string | null, deviceId: string | null): Promise<IdentityJoinFieldsOnD1> {
    if (!accountId && !orgId && !deviceId) return {
      displayName: null, primaryEmail: null, orgName: null, role: null, deviceStatus: null, deviceRevokedAt: null
    };
    const [account, device, organization, memberships] = await Promise.all([
      accountId ? this.account(db, accountId) : Promise.resolve(null),
      deviceId ? this.device(db, deviceId) : Promise.resolve(null),
      orgId ? this.organization(db, orgId) : Promise.resolve(null),
      accountId ? this.accountMemberships(db, accountId) : Promise.resolve([])
    ]);
    const exact = accountId && orgId ? memberships.filter(item => item.accountId === accountId && item.orgId === orgId) : [];
    const membership = exact.find(item => item.status === 'active') ?? exact.find(item => item.status === 'invited') ?? exact[0] ?? null;
    return {
      displayName: account?.displayName ?? null, primaryEmail: account?.primaryEmail ?? null,
      orgName: organization?.orgName ?? null, role: membership?.role ?? null,
      deviceStatus: device?.status ?? null, deviceRevokedAt: device?.revokedAt ?? null
    };
  }
}

async function joinOne(db: D1Database, row: MachineSummary, latest: string | null, now: number, cache: IdentityJoinCacheOnD1): Promise<JoinedMachineSummaryOnD1> {
  const accountId = typeof row.accountId === 'string' ? row.accountId : null;
  const deviceId = typeof row.deviceId === 'string' ? row.deviceId : null;
  const orgId = typeof row.orgId === 'string' ? row.orgId : null;
  const identity = await cache.resolve(db, accountId, orgId, deviceId);
  const reported = Date.parse(row.reportedAtUtc);
  const ageSeconds = Number.isFinite(reported) ? (now - reported) / 1000 : Number.POSITIVE_INFINITY;
  const presence: JoinedMachineSummaryOnD1['presence'] = ageSeconds <= 120 ? 'online' : ageSeconds <= 3600 ? 'recent' : 'offline';
  const lastInputAge = row['lastAcceptedInputAgeSeconds'];
  const hasInputData = versionTuple(row.agentVersion) && compareVersions(versionTuple(row.agentVersion)!, [1, 2, 82]) >= 0
    ? lastInputAge !== null && lastInputAge !== undefined : row.activityDetected === true;
  const selfTest = typeof row['userAgentSelfTestState'] === 'string' ? row['userAgentSelfTestState'] : null;
  const selfTestEffective = selfTest === 'pending' && presence !== 'offline' && !hasInputData ? 'stale_pending' : selfTest;
  const latestTuple = latest ? versionTuple(latest) : null, currentTuple = versionTuple(row.agentVersion);
  const agentOutdated = Boolean(latestTuple && currentTuple && compareVersions(currentTuple, latestTuple) < 0);
  return {
    ...row,
    displayName: identity.displayName, primaryEmail: identity.primaryEmail,
    orgName: identity.orgName, role: identity.role,
    deviceStatus: identity.deviceStatus, deviceRevokedAt: identity.deviceRevokedAt,
    presence, offlineSinceUtc: presence === 'offline' && Number.isFinite(reported) ? row.reportedAtUtc : null,
    hasInputData, selfTestEffective, agentOutdated, latestKnownAgentVersion: latest
  };
}
export async function listJoinedMachineSummariesOnD1(db: D1Database): Promise<JoinedMachineSummaryOnD1[]> {
  const rows = await listMachineSummariesOnD1(db);
  const latest = latestVersion(rows), now = Date.now();
  const cache = new IdentityJoinCacheOnD1();
  const joined = await Promise.all(rows.map(row => joinOne(db, row, latest, now, cache)));
  return joined.sort((a, b) => Date.parse(b.reportedAtUtc) - Date.parse(a.reportedAtUtc));
}
export async function getJoinedMachineSummaryOnD1(db: D1Database, machineId: string): Promise<JoinedMachineSummaryOnD1 | null> {
  const rows = await listMachineSummariesOnD1(db);
  const row = rows.find(item => item.machineId === machineId);
  if (!row) return null;
  return joinOne(db, row, latestVersion(rows), Date.now(), new IdentityJoinCacheOnD1());
}

export type JoinedMachineActionOnD1 = MachineActionEvent & {
  displayName: string | null; primaryEmail: string | null; orgName: string | null; role: string | null;
  deviceStatus: string | null; deviceRevokedAt: string | null;
};
async function joinActionOnD1(db: D1Database, row: MachineActionEvent, cache: IdentityJoinCacheOnD1): Promise<JoinedMachineActionOnD1> {
  const accountId = typeof row.accountId === 'string' ? row.accountId : null;
  const orgId = typeof row.orgId === 'string' ? row.orgId : null;
  const deviceId = typeof row.deviceId === 'string' ? row.deviceId : null;
  return { ...row, ...(await cache.resolve(db, accountId, orgId, deviceId)) };
}
export async function listJoinedMachineActionEventsForMachineOnD1(
  db: D1Database, machineId: string, limit = 100
): Promise<JoinedMachineActionOnD1[]> {
  const rows = await listMachineActionEventsForMachineOnD1(db, machineId, limit);
  const cache = new IdentityJoinCacheOnD1();
  return Promise.all(rows.map(row => joinActionOnD1(db, row, cache)));
}
export async function listRecentJoinedMachineActionEventsOnD1(
  db: D1Database, limit = 100
): Promise<JoinedMachineActionOnD1[]> {
  const rows = await listRecentMachineActionEventsOnD1(db, limit);
  const cache = new IdentityJoinCacheOnD1();
  return Promise.all(rows.map(row => joinActionOnD1(db, row, cache)));
}
