import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findAuthUserRecordByUserId: vi.fn(),
  updateAuthUserRecord: vi.fn(),
  getAccount: vi.fn(),
  getAccountByPrimaryEmail: vi.fn(),
  upsertAccount: vi.fn(),
  ensureAuthAccountIdentity: vi.fn(),
  listMembershipsForAccount: vi.fn(),
  getOrganization: vi.fn(),
  listConsentRecordsForAccount: vi.fn(),
  getDeviceProfile: vi.fn(),
  listDeviceProfilesForAccount: vi.fn(),
  upsertDeviceProfile: vi.fn(),
  authenticateAccountSession: vi.fn(),
  resolveAssignedRoleForUserOnD1: vi.fn(),
  listOperatorAuditEventsOnD1: vi.fn(), getAuditOutboxStatusOnD1: vi.fn(), dispatchAuditOutboxOnD1: vi.fn(),
  listRecentDeviceCredentialIssuancesOnD1: vi.fn(), listSecurityEventsOnD1: vi.fn(),
  readSensitivePolicyOnD1: vi.fn(), updateSensitivePolicyOnD1: vi.fn(),
  readAuditAlertHistoryOnD1: vi.fn(), readActiveAuditAlertsOnD1: vi.fn(), resolveAuditAlertOnD1: vi.fn(),
  listDecisionTracesOnD1: vi.fn(), verifyDecisionTraceOnD1: vi.fn(), readAuditMetricsOnD1: vi.fn(), incrementAuditMetricOnD1: vi.fn(),
  readConfigLedgerOnD1: vi.fn(), applySignedConfigOnD1: vi.fn(), getConfigRuntimeStateOnD1: vi.fn(), verifyConfigLedgerIntegrityOnD1: vi.fn(),
  getRolloutRuntimeStateOnD1: vi.fn(), listRolloutTransitionsOnD1: vi.fn(), transitionRolloutStateOnD1: vi.fn(), clearExpiredRolloutCooldownOnD1: vi.fn(),
  readRolloutValidationReportOnD1: vi.fn(), upsertRolloutValidationReportOnD1: vi.fn(),
  assignRbacRoleOnD1: vi.fn(), listRbacAssignmentsOnD1: vi.fn(),
  revokeRbacRoleOnD1: vi.fn(), appendOperatorAuditEventOnD1: vi.fn(),
  findAuthSessionRecordByToken: vi.fn(), listMachineSummariesOnD1: vi.fn(), listPresenceOnD1: vi.fn(),
  listJoinedMachineSummariesOnD1: vi.fn(), getJoinedMachineSummaryOnD1: vi.fn(),
  listJoinedMachineActionEventsForMachineOnD1: vi.fn(), listRecentJoinedMachineActionEventsOnD1: vi.fn(),
  listUptimeSamplesOnD1: vi.fn(), listDailyStatsForAccountOnD1: vi.fn(), listDigestLogEntriesOnD1: vi.fn(),
  readGrowthSummary: vi.fn(), readGrowthSeries: vi.fn(), readGrowthCohorts: vi.fn(), readGrowthUserJourney: vi.fn(),
  readAdapterControlsOnD1: vi.fn(), writeAdapterControlsOnD1: vi.fn(), nextAdapterPromotionStageOnD1: vi.fn(), cohortsForAdapterStageOnD1: vi.fn(),
  listSecurityRolesOnD1: vi.fn(), readSecurityPermissionsMatrixOnD1: vi.fn(), readPermissionsForRoleOnD1: vi.fn()
}));

vi.mock('./authUsers.js', () => ({
  findAuthUserRecordByUserId: mocks.findAuthUserRecordByUserId,
  updateAuthUserRecord: mocks.updateAuthUserRecord
}));
vi.mock('./identityStores.js', () => ({
  getAccount: mocks.getAccount,
  getAccountByPrimaryEmail: mocks.getAccountByPrimaryEmail,
  upsertAccount: mocks.upsertAccount,
  ensureAuthAccountIdentity: mocks.ensureAuthAccountIdentity,
  listMembershipsForAccount: mocks.listMembershipsForAccount,
  getOrganization: mocks.getOrganization,
  listConsentRecordsForAccount: mocks.listConsentRecordsForAccount
}));
vi.mock('./devices.js', () => ({
  getDeviceProfile: mocks.getDeviceProfile,
  listDeviceProfilesForAccount: mocks.listDeviceProfilesForAccount,
  upsertDeviceProfile: mocks.upsertDeviceProfile
}));
vi.mock('./deviceIdentity.js', () => ({
  authenticateAccountSession: mocks.authenticateAccountSession
}));
vi.mock('./rbacStore.js', () => ({
  resolveAssignedRoleForUserOnD1: mocks.resolveAssignedRoleForUserOnD1,
  assignRbacRoleOnD1: mocks.assignRbacRoleOnD1,
  listRbacAssignmentsOnD1: mocks.listRbacAssignmentsOnD1,
  revokeRbacRoleOnD1: mocks.revokeRbacRoleOnD1
}));
vi.mock('./operatorAuditStore.js', () => ({
  listOperatorAuditEventsOnD1: mocks.listOperatorAuditEventsOnD1,
  getAuditOutboxStatusOnD1: mocks.getAuditOutboxStatusOnD1,
  dispatchAuditOutboxOnD1: mocks.dispatchAuditOutboxOnD1,
  listRecentDeviceCredentialIssuancesOnD1: mocks.listRecentDeviceCredentialIssuancesOnD1,
  listSecurityEventsOnD1: mocks.listSecurityEventsOnD1,
  readSensitivePolicyOnD1: mocks.readSensitivePolicyOnD1,
  updateSensitivePolicyOnD1: mocks.updateSensitivePolicyOnD1,
  readAuditAlertHistoryOnD1: mocks.readAuditAlertHistoryOnD1,
  readActiveAuditAlertsOnD1: mocks.readActiveAuditAlertsOnD1,
  resolveAuditAlertOnD1: mocks.resolveAuditAlertOnD1,
  listDecisionTracesOnD1: mocks.listDecisionTracesOnD1,
  verifyDecisionTraceOnD1: mocks.verifyDecisionTraceOnD1,
  readAuditMetricsOnD1: mocks.readAuditMetricsOnD1,
  readConfigLedgerOnD1: mocks.readConfigLedgerOnD1,
  applySignedConfigOnD1: mocks.applySignedConfigOnD1,
  getConfigRuntimeStateOnD1: mocks.getConfigRuntimeStateOnD1,
  verifyConfigLedgerIntegrityOnD1: mocks.verifyConfigLedgerIntegrityOnD1,
  getRolloutRuntimeStateOnD1: mocks.getRolloutRuntimeStateOnD1,
  listRolloutTransitionsOnD1: mocks.listRolloutTransitionsOnD1,
  transitionRolloutStateOnD1: mocks.transitionRolloutStateOnD1,
  clearExpiredRolloutCooldownOnD1: mocks.clearExpiredRolloutCooldownOnD1,
  readRolloutValidationReportOnD1: mocks.readRolloutValidationReportOnD1,
  upsertRolloutValidationReportOnD1: mocks.upsertRolloutValidationReportOnD1,
  RolloutValidationErrorOnD1: class extends Error { status = 400; code = 'VALIDATION_ERROR'; },
  incrementAuditMetricOnD1: mocks.incrementAuditMetricOnD1,
  appendOperatorAuditEventOnD1: mocks.appendOperatorAuditEventOnD1
}));
vi.mock('./authSessions.js', () => ({ findAuthSessionRecordByToken: mocks.findAuthSessionRecordByToken }));
vi.mock('./machineSummaries.js', () => ({ listMachineSummariesOnD1: mocks.listMachineSummariesOnD1 }));
vi.mock('./agentPresence.js', () => ({ listPresenceOnD1: mocks.listPresenceOnD1 }));
vi.mock('./fleetReadModels.js', () => ({ listJoinedMachineSummariesOnD1: mocks.listJoinedMachineSummariesOnD1, getJoinedMachineSummaryOnD1: mocks.getJoinedMachineSummaryOnD1, listJoinedMachineActionEventsForMachineOnD1: mocks.listJoinedMachineActionEventsForMachineOnD1, listRecentJoinedMachineActionEventsOnD1: mocks.listRecentJoinedMachineActionEventsOnD1 }));
vi.mock('./machineUptime.js', () => ({ listUptimeSamplesOnD1: mocks.listUptimeSamplesOnD1 }));
vi.mock('./dailyStats.js', () => ({ listDailyStatsForAccountOnD1: mocks.listDailyStatsForAccountOnD1 }));
vi.mock('./digestLogs.js', () => ({ listDigestLogEntriesOnD1: mocks.listDigestLogEntriesOnD1 }));
vi.mock('./growthReadService.js', () => ({ readGrowthSummary: mocks.readGrowthSummary, readGrowthSeries: mocks.readGrowthSeries, readGrowthCohorts: mocks.readGrowthCohorts, readGrowthUserJourney: mocks.readGrowthUserJourney }));
vi.mock('./adapterStore.js', () => ({ readAdapterControlsOnD1: mocks.readAdapterControlsOnD1, writeAdapterControlsOnD1: mocks.writeAdapterControlsOnD1, nextAdapterPromotionStageOnD1: mocks.nextAdapterPromotionStageOnD1, cohortsForAdapterStageOnD1: mocks.cohortsForAdapterStageOnD1 }));
vi.mock('./securityPermissions.js', () => ({
  listSecurityRolesOnD1: mocks.listSecurityRolesOnD1,
  readSecurityPermissionsMatrixOnD1: mocks.readSecurityPermissionsMatrixOnD1,
  readPermissionsForRoleOnD1: mocks.readPermissionsForRoleOnD1
}));

import { handleIdentity } from './identity.js';
import type { D1Database } from './sentReports.js';

const db = {} as D1Database;
const user = {
  account_id: 'account-1', user_id: 'person@example.com', password_hash: 'hash',
  password_algo: 'scrypt-v1', role: 'developer' as const, source: 'custom' as const,
  display_name: 'Person', status: 'active' as const,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z'
};
const account = {
  accountId: 'account-1', primaryEmail: 'person@example.com', displayName: 'Person',
  emailVerified: false, status: 'active', authProvider: 'local',
  lastLoginAt: null, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
};

function request(path: string, method = 'GET', body?: unknown): Request {
  return new Request('https://reporta.example' + path, {
    method, headers: { Authorization: 'Bearer access-token', 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}

describe('D1 identity self-service routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authenticateAccountSession.mockResolvedValue({ accountId: 'account-1', userId: user.user_id });
    mocks.resolveAssignedRoleForUserOnD1.mockImplementation(async (_db: unknown, _userId: string, fallback: string) => fallback);
    mocks.listOperatorAuditEventsOnD1.mockResolvedValue([]);
    mocks.getAuditOutboxStatusOnD1.mockResolvedValue({ queued: 3, delivered: 2, pending: 1 });
    mocks.dispatchAuditOutboxOnD1.mockResolvedValue({ scanned: 1, delivered: 1, skipped: 0, failed: 0 });
    mocks.listRecentDeviceCredentialIssuancesOnD1.mockResolvedValue([]);
    mocks.listSecurityEventsOnD1.mockResolvedValue([]);
    mocks.readSensitivePolicyOnD1.mockResolvedValue({ reauth_window_minutes: 10 });
    mocks.updateSensitivePolicyOnD1.mockResolvedValue({ reauth_window_minutes: 15 });
    mocks.readAuditAlertHistoryOnD1.mockResolvedValue([]);
    mocks.readActiveAuditAlertsOnD1.mockResolvedValue([]);
    mocks.resolveAuditAlertOnD1.mockResolvedValue({ alert_id: 'alert123', status: 'resolved' });
    mocks.listDecisionTracesOnD1.mockResolvedValue([]);
    mocks.verifyDecisionTraceOnD1.mockResolvedValue({ trace_id: 'trace-1', result: 'match' });
    mocks.readAuditMetricsOnD1.mockResolvedValue([]);
    mocks.readConfigLedgerOnD1.mockResolvedValue([{ configSeq: 1, hash: 'hash-1' }]);
    mocks.getConfigRuntimeStateOnD1.mockResolvedValue({ currentConfigSeq: 1, currentConfigVersion: '1.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z' });
    mocks.verifyConfigLedgerIntegrityOnD1.mockResolvedValue({ ok: true });
    mocks.verifyConfigLedgerIntegrityOnD1.mockResolvedValue({ ok: true });
    mocks.applySignedConfigOnD1.mockResolvedValue({ applied: true });
    mocks.getRolloutRuntimeStateOnD1.mockResolvedValue({ state: 'IDLE', cooldownUntilUtc: null, updatedAtUtc: '2026-12-23T08:00:00.000Z' });
    mocks.listRolloutTransitionsOnD1.mockResolvedValue([]);
    mocks.transitionRolloutStateOnD1.mockResolvedValue({ ok: true, state: { state: 'PROMOTING' }, transition: { changed: true, idempotent: false, from: 'IDLE', to: 'PROMOTING', atUtc: '2026-12-23T08:00:00.000Z', reason: 'operator_promote' } });
    mocks.clearExpiredRolloutCooldownOnD1.mockResolvedValue(undefined);
    mocks.readRolloutValidationReportOnD1.mockResolvedValue(null);
    mocks.upsertRolloutValidationReportOnD1.mockResolvedValue({ suiteName: 'smoke', passed: true });
    mocks.incrementAuditMetricOnD1.mockResolvedValue(undefined);
    mocks.listRbacAssignmentsOnD1.mockResolvedValue([]);
    mocks.assignRbacRoleOnD1.mockResolvedValue({ assignment_id: 'assignment-1' });
    mocks.revokeRbacRoleOnD1.mockResolvedValue(1);
    mocks.appendOperatorAuditEventOnD1.mockResolvedValue({ eventId: 'event-1' });
    mocks.findAuthSessionRecordByToken.mockResolvedValue({ reauth_expires_at_utc: '2099-01-01T00:00:00.000Z' });
    mocks.listMachineSummariesOnD1.mockResolvedValue([]);
    mocks.listPresenceOnD1.mockResolvedValue([]);
    mocks.listJoinedMachineSummariesOnD1.mockResolvedValue([]);
    mocks.getJoinedMachineSummaryOnD1.mockResolvedValue(null);
    mocks.listJoinedMachineActionEventsForMachineOnD1.mockResolvedValue([]);
    mocks.listRecentJoinedMachineActionEventsOnD1.mockResolvedValue([]);
    mocks.listUptimeSamplesOnD1.mockResolvedValue([]);
    mocks.listDailyStatsForAccountOnD1.mockResolvedValue([]);
    mocks.listDigestLogEntriesOnD1.mockResolvedValue([]);
    mocks.readGrowthSummary.mockResolvedValue({ timezone: 'UTC', generatedAtUtc: '2026-12-23T08:00:00.000Z', windowStartUtc: '2026-11-24T00:00:00.000Z', windowEndUtc: '2026-12-23T08:00:00.000Z', totalRegisteredUsers: 2, newRegisteredUsers: 1, activatedUsers: 1, activationRatePct: 100, retentionRateD1Pct: null, retentionRateD7Pct: null, retentionRateD30Pct: null, churnRateD1Pct: null, churnRateD7Pct: null, churnRateD30Pct: null, totalInstalls: 3, reportingMachines48h: 2, linkedMachines: 1, unlinkedMachines: 2, installToRegistrationRatePct: 33.3 });
    mocks.readGrowthSeries.mockResolvedValue({ metric: 'registrations', interval: 'day', timezone: 'UTC', points: [{ bucketStartUtc: '2026-12-23T00:00:00.000Z', bucketEndUtc: '2026-12-24T00:00:00.000Z', value: 1 }] });
    mocks.readGrowthCohorts.mockResolvedValue({ timezone: 'UTC', rows: [{ cohortDate: '2026-12-01', registeredUsers: 1, activatedUsers: 1, windows: [] }] });
    mocks.readGrowthUserJourney.mockResolvedValue({ accountId: 'account-1', userId: 'person@example.com', source: 'custom', registrationAtUtc: '2026-12-01T00:00:00.000Z', activationAtUtc: null, events: [], activeDays: [] });
    mocks.readAdapterControlsOnD1.mockResolvedValue({ featureAdapterEnabled: false, allowedCohorts: ['canary-1'], rateLimit: 100, circuitBreakerThreshold: 5, schemaVersion: '1.0.0', promotionStage: 'CANARY' });
    mocks.writeAdapterControlsOnD1.mockResolvedValue(undefined);
    mocks.nextAdapterPromotionStageOnD1.mockReturnValue('LIMITED');
    mocks.cohortsForAdapterStageOnD1.mockReturnValue(['canary-1','canary-5']);
    mocks.listSecurityRolesOnD1.mockReturnValue([{ role: 'viewer' }]);
    mocks.readSecurityPermissionsMatrixOnD1.mockReturnValue({ rows: [] });
    mocks.readPermissionsForRoleOnD1.mockReturnValue(['read']);
    mocks.findAuthUserRecordByUserId.mockResolvedValue(user);
    mocks.getAccount.mockResolvedValue(account);
    mocks.getAccountByPrimaryEmail.mockResolvedValue(null);
    mocks.upsertAccount.mockResolvedValue(undefined);
    mocks.ensureAuthAccountIdentity.mockResolvedValue(undefined);
    mocks.listMembershipsForAccount.mockResolvedValue([]);
    mocks.getOrganization.mockResolvedValue(null);
    mocks.listConsentRecordsForAccount.mockResolvedValue([]);
    mocks.listDeviceProfilesForAccount.mockResolvedValue([]);
    mocks.getDeviceProfile.mockResolvedValue(null);
    mocks.upsertDeviceProfile.mockResolvedValue(undefined);
    mocks.updateAuthUserRecord.mockResolvedValue(user);
  });

  it('reads and updates D1 rollout validation gate reports', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    const missing = await handleIdentity(request('/v1/rollout/validation-gates'), db);
    expect(missing?.status).toBe(404);
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const payload = {
      suiteName: 'smoke', machineId: 'machine-1', generatedAtUtc: '2026-12-23T08:00:00.000Z',
      gates: [{ gateId: 'api', name: 'API', success: true, detail: 'healthy', checkedAtUtc: '2026-12-23T08:00:00.000Z' }]
    };
    const updated = await handleIdentity(request('/v1/rollout/validation-gates', 'POST', payload), db);
    expect(updated?.status).toBe(201);
    expect(mocks.upsertRolloutValidationReportOnD1).toHaveBeenCalledWith(db, payload, user.user_id);
  });

  it('serves joined machine summary list and detail to viewer roles', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.listJoinedMachineSummariesOnD1.mockResolvedValue([{ machineId: 'machine-1', displayName: 'User' }]);
    const list = await handleIdentity(request('/v1/machines/summary'), db);
    expect(list?.status).toBe(200);
    await expect(list?.json()).resolves.toMatchObject([{ machineId: 'machine-1' }]);
    mocks.getJoinedMachineSummaryOnD1.mockResolvedValue({ machineId: 'machine-1', displayName: 'User' });
    const detail = await handleIdentity(request('/v1/machines/machine-1'), db);
    expect(detail?.status).toBe(200);
    expect(mocks.getJoinedMachineSummaryOnD1).toHaveBeenCalledWith(db, 'machine-1');
  });

  it('serves D1 adapter controls and enforces feature-gate and rollout-state guards', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const controls = await handleIdentity(request('/v1/adapter/controls'), db, {});
    expect(controls?.status).toBe(200);
    await expect(controls?.json()).resolves.toMatchObject({ feature_adapter_enabled: false, rollout_state: 'IDLE' });
    const disabled = await handleIdentity(request('/v1/adapter/controls', 'POST', {
      feature_adapter_enabled: true, allowed_cohorts: ['canary-1'], rate_limit: 100,
      circuit_breaker_threshold: 5, schema_version: '1.0.0'
    }), db, {});
    expect(disabled?.status).toBe(412);
    const blocked = await handleIdentity(request('/v1/adapter/controls', 'POST', {
      feature_adapter_enabled: true, allowed_cohorts: ['canary-1'], rate_limit: 100,
      circuit_breaker_threshold: 5, schema_version: '1.0.0'
    }), db, { CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED: 'true' });
    expect(blocked?.status).toBe(409);
    mocks.getRolloutRuntimeStateOnD1.mockResolvedValue({ state: 'PROMOTING', cooldownUntilUtc: null, updatedAtUtc: '2026-12-23T08:00:00.000Z' });
    const enabled = await handleIdentity(request('/v1/adapter/controls', 'POST', {
      feature_adapter_enabled: true, allowed_cohorts: ['canary-1'], rate_limit: 100,
      circuit_breaker_threshold: 5, schema_version: '1.0.0'
    }), db, { CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED: 'true' });
    expect(enabled?.status).toBe(200);
    expect(mocks.writeAdapterControlsOnD1).toHaveBeenCalledWith(db, expect.objectContaining({ featureAdapterEnabled: true }), user.user_id);
  });

  it('evaluates D1 adapter observability, promotion and replay-log reads', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    const observability = await handleIdentity(request('/v1/adapter/observability'), db, {});
    expect(observability?.status).toBe(200);
    const observabilityRows = await observability?.json() as Array<Record<string, unknown>>;
    expect(observabilityRows[0]).toMatchObject({ cohort: 'stable', metrics_available: false });
    mocks.readAdapterControlsOnD1.mockResolvedValue({ featureAdapterEnabled: true, allowedCohorts: ['canary-1'], rateLimit: 100, circuitBreakerThreshold: 5, schemaVersion: '1.0.0', promotionStage: 'CANARY' });
    mocks.getRolloutRuntimeStateOnD1.mockResolvedValue({ state: 'PROMOTING', cooldownUntilUtc: null, updatedAtUtc: '2026-12-23T08:00:00.000Z' });
    const path = await handleIdentity(request('/v1/adapter/promotion-path'), db, { CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED: 'true' });
    expect(path?.status).toBe(200);
    await expect(path?.json()).resolves.toMatchObject({ allowed_to_advance: true, next_stage: 'LIMITED' });
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const advanced = await handleIdentity(request('/v1/adapter/promotion-path', 'POST'), db, { CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED: 'true' });
    expect(advanced?.status).toBe(200);
    expect(mocks.writeAdapterControlsOnD1).toHaveBeenCalledWith(db, expect.objectContaining({
      promotionStage: 'LIMITED', allowedCohorts: ['canary-1','canary-5']
    }), user.user_id, false);
    mocks.listOperatorAuditEventsOnD1.mockResolvedValue([{ eventId: 'event-1', actorId: 'operator-1', action: 'adapter.promotion_advanced', occurredAtUtc: '2026-12-23T08:00:00.000Z', metadata: { cohort: 'canary-1' } }]);
    const replay = await handleIdentity(request('/v1/adapter/replay-log?cohort=canary-1'), db, {});
    expect(replay?.status).toBe(200);
    await expect(replay?.json()).resolves.toMatchObject([{ event_id: 'event-1', outcome: 'applied', cohort: 'canary-1' }]);
  });

  it('serves D1 growth summary, series, cohorts and user journey routes', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    const summary = await handleIdentity(request('/v1/growth/summary?window_days=14'), db);
    expect(summary?.status).toBe(200);
    expect(mocks.readGrowthSummary).toHaveBeenCalledWith(db, 14);
    await expect(summary?.json()).resolves.toMatchObject({ total_registered_users: 2, total_installs: 3 });
    const series = await handleIdentity(request('/v1/growth/series?metric=registrations&interval=day'), db);
    expect(series?.status).toBe(200);
    expect(mocks.readGrowthSeries).toHaveBeenCalledWith(db, expect.objectContaining({ metric: 'registrations', interval: 'day' }));
    const cohorts = await handleIdentity(request('/v1/growth/cohorts?limit=10'), db);
    expect(cohorts?.status).toBe(200);
    expect(mocks.readGrowthCohorts).toHaveBeenCalledWith(db, { limit: 10 });
    const journey = await handleIdentity(request('/v1/growth/users/account-1/journey'), db);
    expect(journey?.status).toBe(200);
    expect(mocks.readGrowthUserJourney).toHaveBeenCalledWith(db, 'account-1');
  });

  it('validates growth query parameters before reading D1', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    const badSummary = await handleIdentity(request('/v1/growth/summary?window_days=0'), db);
    expect(badSummary?.status).toBe(400);
    const badSeries = await handleIdentity(request('/v1/growth/series?metric=unknown'), db);
    expect(badSeries?.status).toBe(400);
    const badCohorts = await handleIdentity(request('/v1/growth/cohorts?from=not-a-date'), db);
    expect(badCohorts?.status).toBe(400);
    expect(mocks.readGrowthSummary).not.toHaveBeenCalled();
  });

  it('serves the D1 digest log to viewer roles', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.listDigestLogEntriesOnD1.mockResolvedValue([{ machineId: 'machine-1', dateLocal: '2026-12-22', fired: true }]);
    const response = await handleIdentity(request('/v1/digest/log?limit=20'), db);
    expect(response?.status).toBe(200);
    expect(mocks.listDigestLogEntriesOnD1).toHaveBeenCalledWith(db, 20);
    await expect(response?.json()).resolves.toMatchObject([{ machineId: 'machine-1', fired: true }]);
  });

  it('serves D1 machine action, recent action, uptime and daily-stat reads', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.listJoinedMachineActionEventsForMachineOnD1.mockResolvedValue([{ machineId: 'machine-1', action: 'break' }]);
    const actions = await handleIdentity(request('/v1/machines/machine-1/actions?limit=25'), db);
    expect(actions?.status).toBe(200);
    expect(mocks.listJoinedMachineActionEventsForMachineOnD1).toHaveBeenCalledWith(db, 'machine-1', 25);
    const recent = await handleIdentity(request('/v1/actions/recent?limit=10'), db);
    expect(recent?.status).toBe(200);
    expect(mocks.listRecentJoinedMachineActionEventsOnD1).toHaveBeenCalledWith(db, 10);
    const uptime = await handleIdentity(request('/v1/machines/machine-1/uptime?days=3'), db);
    expect(uptime?.status).toBe(200);
    expect(mocks.listUptimeSamplesOnD1).toHaveBeenCalledWith(db, 'machine-1', expect.any(String));
    mocks.getJoinedMachineSummaryOnD1.mockResolvedValue({ machineId: 'machine-1', accountId: 'account-1' });
    const stats = await handleIdentity(request('/v1/machines/machine-1/daily-stats?days=21'), db);
    expect(stats?.status).toBe(200);
    expect(mocks.listDailyStatsForAccountOnD1).toHaveBeenCalledWith(db, 'account-1', 21);
  });

  it('builds node snapshots from D1 machine summaries and presence', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.listMachineSummariesOnD1.mockResolvedValue([{
      machineId: 'machine-1', reportedAtUtc: new Date().toISOString(),
      agentRunning: true, dbMigrationFailed: false, userSessionConnected: true,
      activityDetected: true, deepWorkActive: false, localApiAuthReady: true
    }]);
    mocks.listPresenceOnD1.mockResolvedValue([{
      agentId: 'machine-1', configSeq: 4, signatureValidity: true
    }]);
    const response = await handleIdentity(request('/v1/nodes/snapshot'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject([{
      node_id: 'machine-1', config_seq: 4, signature_valid: true,
      degradation_state: 'normal', SLO_compliance: 'compliant'
    }]);
  });

  it('returns the deterministic rollout dry-run preview', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.getRolloutRuntimeStateOnD1.mockResolvedValue({ state: 'IDLE', cooldownUntilUtc: null, updatedAtUtc: '2026-12-23T08:00:00.000Z' });
    const response = await handleIdentity(request('/v1/rollout/dry-run'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      blast_radius_node_count: 10, cohorts_impacted: ['canary-1'],
      predicted_slo_impact: { error_rate_delta_pct: 0.08, p99_latency_delta_ms: 14 }
    });
  });

  it('reads D1 rollout state and permits operator promotion', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const state = await handleIdentity(request('/v1/rollout/state'), db);
    expect(state?.status).toBe(200);
    await expect(state?.json()).resolves.toMatchObject({ state: 'IDLE', activeConfigSeq: 1 });
    const promoted = await handleIdentity(request('/v1/rollout/promote', 'POST'), db);
    expect(promoted?.status).toBe(202);
    expect(mocks.transitionRolloutStateOnD1).toHaveBeenCalledWith(db, 'PROMOTING', user.user_id, 'operator_promote');
  });

  it('allows viewer access to rollout transition history', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.listRolloutTransitionsOnD1.mockResolvedValue([{ from: 'IDLE', to: 'PROMOTING' }]);
    const response = await handleIdentity(request('/v1/rollout/transitions'), db);
    expect(response?.status).toBe(200);
    expect(mocks.listRolloutTransitionsOnD1).toHaveBeenCalledWith(db, 200);
  });

  it('requires operator role plus recent re-authentication for rollout rollback', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    const denied = await handleIdentity(request('/v1/rollout/rollback', 'POST'), db);
    expect(denied?.status).toBe(403);
    expect(mocks.transitionRolloutStateOnD1).not.toHaveBeenCalled();
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    mocks.findAuthSessionRecordByToken.mockResolvedValue({ reauth_expires_at_utc: '2000-01-01T00:00:00.000Z' });
    const reauthDenied = await handleIdentity(request('/v1/rollout/rollback', 'POST'), db);
    expect(reauthDenied?.status).toBe(403);
    await expect(reauthDenied?.json()).resolves.toMatchObject({ error_code: 'REAUTH_REQUIRED' });
  });

  it('submits signed config only for recently re-authenticated operators', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const response = await handleIdentity(request('/v1/config/submit', 'POST', {
      configVersion: '1.1', configSeq: 2, issuedAt: '2026-12-23T08:00:00.000Z',
      expiresAt: '2027-01-01T00:00:00.000Z', issuerId: 'control-plane',
      payload: {}, signature: 'signature', signatureAlgorithm: 'ed25519'
    }), db, { CONTROL_PLANE_PUBLIC_KEY_PEM: 'pem' });
    expect(response?.status).toBe(202);
    expect(mocks.applySignedConfigOnD1).toHaveBeenCalledWith(db, expect.objectContaining({
      configSeq: 2, signatureAlgorithm: 'ed25519'
    }), user.user_id, expect.objectContaining({ CONTROL_PLANE_PUBLIC_KEY_PEM: 'pem' }));
  });

  it('returns active config integrity from D1 runtime state and ledger', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.getConfigRuntimeStateOnD1.mockResolvedValue({
      currentConfigSeq: 2, currentConfigVersion: '2.0.0', previousConfigSeq: 1,
      currentConfigIssuerId: 'control-plane', currentConfigExpiresAtUtc: '2099-01-01T00:00:00.000Z',
      currentConfigSignatureValid: true, appliedAtUtc: '2026-12-23T08:00:00.000Z'
    });
    mocks.readConfigLedgerOnD1.mockResolvedValue([
      { configSeq: 1, configVersion: '1.0.0', appliedAtUtc: '2026-12-22T08:00:00.000Z', issuerId: 'control-plane', payload: { x: 1 }, rolloutStatus: 'applied', hash: 'h1' },
      { configSeq: 2, configVersion: '2.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z', issuerId: 'control-plane', payload: { x: 2 }, rolloutStatus: 'promoting', hash: 'h2' }
    ]);
    const response = await handleIdentity(request('/v1/config/integrity-active'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      config_seq: 2, signature_validity: true, hash_fingerprint: 'h2',
      full_diff_from_previous: { modified_keys: ['x'] }, integrity_status: 'verified', ledger_integrity: { ok: true }
    });
  });

  it('returns current config metadata from the latest D1 ledger record', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    mocks.readConfigLedgerOnD1.mockResolvedValue([{
      configSeq: 7, configVersion: '7.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z',
      issuerId: 'operator-1', payload: {}, rolloutStatus: 'applied', hash: 'hash-7'
    }]);
    mocks.getConfigRuntimeStateOnD1.mockResolvedValue({ currentConfigSeq: 7, currentConfigVersion: '7.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z' });
    const response = await handleIdentity(request('/v1/config/current'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({
      configSeq: 7, configVersion: '7.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z'
    });
  });

  it('previews flattened config changes against a selected ledger sequence', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.getConfigRuntimeStateOnD1.mockResolvedValue({ currentConfigSeq: 2, currentConfigVersion: '2' });
    mocks.readConfigLedgerOnD1.mockResolvedValue([
      { configSeq: 1, configVersion: '1', appliedAtUtc: '2026-12-22T08:00:00.000Z', issuerId: 'a',
        payload: { policy: { enabled: true, old: 1 } }, rolloutStatus: 'applied', hash: 'hash-1' },
      { configSeq: 2, configVersion: '2', appliedAtUtc: '2026-12-23T08:00:00.000Z', issuerId: 'b',
        payload: { policy: { enabled: false, added: 2 } }, rolloutStatus: 'applied', hash: 'hash-2' }
    ]);
    const response = await handleIdentity(request('/v1/config/diff-preview?targetConfigSeq=1'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      current_config_seq: 2, target_config_seq: 1,
      added_keys: ['policy.old'], modified_keys: ['policy.enabled'], removed_keys: ['policy.added'],
      hash_fingerprint: 'hash-1'
    });
  });

  it('serves the D1 configuration ledger to operators', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const response = await handleIdentity(request('/v1/config/ledger'), db);
    expect(response?.status).toBe(200);
    expect(mocks.readConfigLedgerOnD1).toHaveBeenCalledWith(db);
  });

  it('projects operator audit events into the filtered ledger-view contract', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    mocks.listOperatorAuditEventsOnD1.mockResolvedValue([{
      eventId: 'event-1', actorId: 'operator-1', action: 'rollout.transition',
      occurredAtUtc: '2026-12-23T08:00:00.000Z',
      metadata: { from: 'IDLE', to: 'PROMOTING', cohortId: 'canary-1', correlation_id: 'corr-1' }
    }]);
    const response = await handleIdentity(request('/v1/audit/ledger-view?actor=operator-1&action=rollout.transition'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject([{
      action: 'rollout.transition', actor: 'operator-1', cohort: 'canary-1',
      previous_state: 'IDLE', resulting_state: 'PROMOTING', correlation_id: 'corr-1'
    }]);
  });

  it('returns the configuration ledger from audit events', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    const response = await handleIdentity(request('/v1/audit/events'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject([{ configSeq: 1, hash: 'hash-1' }]);
    expect(mocks.readConfigLedgerOnD1).toHaveBeenCalledWith(db);
  });

  it('serves audit metrics to operator roles', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const response = await handleIdentity(request('/v1/audit/metrics'), db);
    expect(response?.status).toBe(200);
    expect(mocks.readAuditMetricsOnD1).toHaveBeenCalledWith(db);
  });

  it('reads decision traces and verifies replay only for permitted roles', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('auditor');
    const traces = await handleIdentity(request('/v1/audit/decision-traces?limit=30'), db);
    expect(traces?.status).toBe(200);
    expect(mocks.listDecisionTracesOnD1).toHaveBeenCalledWith(db, 30);
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('auditor');
    const replay = await handleIdentity(request('/v1/audit/replay/verify', 'POST', { trace_id: 'trace-1' }), db, {
      CONTROL_PLANE_SIGNING_PUBLIC_KEY_PEM: 'public-key'
    });
    expect(replay?.status).toBe(200);
    expect(mocks.verifyDecisionTraceOnD1).toHaveBeenCalledWith(db, 'trace-1', 'public-key');
  });

  it('reads active or historical alerts with role enforcement', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('auditor');
    const active = await handleIdentity(request('/v1/audit/alerts?limit=40'), db);
    expect(active?.status).toBe(200);
    expect(mocks.readActiveAuditAlertsOnD1).toHaveBeenCalledWith(db, 40);
    const history = await handleIdentity(request('/v1/audit/alerts?include_history=true&limit=60'), db);
    expect(history?.status).toBe(200);
    expect(mocks.readAuditAlertHistoryOnD1).toHaveBeenCalledWith(db, 60);
  });

  it('allows operators to resolve an existing alert', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const response = await handleIdentity(request('/v1/audit/alerts/alert123/resolve', 'POST'), db);
    expect(response?.status).toBe(200);
    expect(mocks.resolveAuditAlertOnD1).toHaveBeenCalledWith(db, 'alert123');
  });

  it('dispatches the D1 audit outbox only for admins with a bounded batch size', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    const response = await handleIdentity(request('/v1/audit/outbox/dispatch?max=9000', 'POST'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({ delivered: 1 });
    expect(mocks.dispatchAuditOutboxOnD1).toHaveBeenCalledWith(db, 5000);
  });

  it('returns outbox delivery status to effective admins only', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    const response = await handleIdentity(request('/v1/audit/outbox/status'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ queued: 3, delivered: 2, pending: 1 });
    expect(mocks.getAuditOutboxStatusOnD1).toHaveBeenCalledWith(db);
  });

  it('serves D1 audit events only to effective admins', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    mocks.listOperatorAuditEventsOnD1.mockResolvedValue([
      { eventId: 'event-2', actorId: user.user_id, action: 'rollout.transition', target: 'rollout', occurredAtUtc: '2026-12-23T08:01:00.000Z' },
      { eventId: 'event-1', actorId: user.user_id, action: 'rbac.assign', target: 'rbac.assignment', occurredAtUtc: '2026-12-23T08:00:00.000Z' }
    ]);
    const response = await handleIdentity(request('/v1/audit/rollout-events?limit=25'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject([
      { eventId: 'event-1', action: 'rbac.assign' }, { eventId: 'event-2', action: 'rollout.transition' }
    ]);
    expect(mocks.listOperatorAuditEventsOnD1).toHaveBeenCalledWith(db, 25);
  });

  it('denies audit reads to non-admin effective roles', async () => {
    const response = await handleIdentity(request('/v1/audit/events'), db);
    expect(response?.status).toBe(403);
    expect(mocks.listOperatorAuditEventsOnD1).not.toHaveBeenCalled();
  });

  it('reads sensitive policy for auditors and requires recent re-auth for admin updates', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('auditor');
    const read = await handleIdentity(request('/v1/security/sensitive-policy'), db);
    expect(read?.status).toBe(200);
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    const update = await handleIdentity(request('/v1/security/sensitive-policy/update', 'POST', {
      reauth_window_minutes: 15, require_2fa_override: true
    }), db);
    expect(update?.status).toBe(200);
    expect(mocks.updateSensitivePolicyOnD1).toHaveBeenCalledWith(db, {
      reauth_window_minutes: 15, require_2fa_override: true
    });
  });

  it('serves security events and device credential issuance logs to auditors', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('auditor');
    const events = await handleIdentity(request('/v1/security/events?window=24h'), db);
    expect(events?.status).toBe(200);
    expect(mocks.listSecurityEventsOnD1).toHaveBeenCalledWith(db, '24h');
    const issuances = await handleIdentity(request('/v1/security/device-credential-issuances?deviceId=device-1&limit=50'), db);
    expect(issuances?.status).toBe(200);
    expect(mocks.listRecentDeviceCredentialIssuancesOnD1).toHaveBeenCalledWith(db, 'device-1', 50);
  });

  it('restricts permissions matrix details for non-admin non-auditor roles', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    mocks.readSecurityPermissionsMatrixOnD1.mockReturnValue({
      rows: [{ role: 'viewer', read: true, write: false, override: false, sensitive_actions: ['hidden'] }],
      source: 'control_plane_rbac', updated_at_utc: '2026-12-23T08:00:00.000Z'
    });
    const response = await handleIdentity(request('/v1/security/permissions-matrix'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      visibility: 'restricted', scoped_role: 'viewer', rows: [{ sensitive_actions: [] }]
    });
  });

  it('serves the security roles and permission matrix', async () => {
    const roles = await handleIdentity(request('/v1/security/roles'), db);
    expect(roles?.status).toBe(200);
    const matrix = await handleIdentity(request('/v1/security/permissions-matrix'), db);
    expect(matrix?.status).toBe(200);
    expect(mocks.listSecurityRolesOnD1).toHaveBeenCalled();
    expect(mocks.readSecurityPermissionsMatrixOnD1).toHaveBeenCalled();
  });

  it('returns effective permissions for the caller but blocks cross-user inspection', async () => {
    const own = await handleIdentity(request('/v1/rbac/effective-permissions'), db);
    expect(own?.status).toBe(200);
    const other = await handleIdentity(request('/v1/rbac/effective-permissions?user_id=other@example.com'), db);
    expect(other?.status).toBe(403);
  });

  it('lists D1 RBAC assignments for an authorized operator', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('operator');
    const response = await handleIdentity(request('/v1/rbac/assignments?include_expired=true'), db);
    expect(response?.status).toBe(200);
    expect(mocks.listRbacAssignmentsOnD1).toHaveBeenCalledWith(db, true);
  });

  it('requires admin role and recent re-authentication to assign a role', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    mocks.assignRbacRoleOnD1.mockResolvedValue({ assignment_id: 'assignment-1', user_id: 'target@example.com' });
    const response = await handleIdentity(request('/v1/rbac/assign', 'POST', {
      user_id: 'target@example.com', role: 'viewer', scope: 'fleet', scope_id: 'global'
    }), db);
    expect(response?.status).toBe(200);
    expect(mocks.assignRbacRoleOnD1).toHaveBeenCalledWith(db, expect.objectContaining({
      user_id: 'target@example.com', role: 'viewer', scope: 'fleet', scope_id: 'global',
      assigned_by: user.user_id
    }));
    expect(mocks.appendOperatorAuditEventOnD1).toHaveBeenCalled();
  });

  it('blocks sensitive RBAC writes when recent re-authentication has expired', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    mocks.findAuthSessionRecordByToken.mockResolvedValue({ reauth_expires_at_utc: '2000-01-01T00:00:00.000Z' });
    const response = await handleIdentity(request('/v1/rbac/revoke', 'POST', {
      user_id: 'target@example.com', role: 'viewer', scope: 'fleet', scope_id: 'global'
    }), db);
    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'REAUTH_REQUIRED' });
    expect(mocks.revokeRbacRoleOnD1).not.toHaveBeenCalled();
    expect(mocks.incrementAuditMetricOnD1).toHaveBeenCalledWith(db, 'audit_access_denied_total', 1, { reason: 'reauth_required' });
    expect(mocks.appendOperatorAuditEventOnD1).toHaveBeenCalledWith(db, user.user_id,
      'security.access_denied', 'rbac.revoke', expect.objectContaining({ reason_code: 'reauth_required', result: 'DENIED' }));
  });

  it('authenticates operator key headers and applies the central route role policy', async () => {
    const valid = new Request('https://reporta.example/v1/nodes/snapshot', { headers: {
      'x-operator-id': 'console-operator', 'x-operator-role': 'viewer', 'x-operator-key': 'secret'
    } });
    const allowed = await handleIdentity(valid, db, { PORTA_OPERATOR_KEY: 'secret' });
    expect(allowed?.status).toBe(200);
    const denied = new Request('https://reporta.example/v1/config/submit', { method: 'POST', headers: {
      'x-operator-id': 'console-viewer', 'x-operator-role': 'viewer', 'x-operator-key': 'secret'
    }, body: '{}' });
    const blocked = await handleIdentity(denied, db, { PORTA_OPERATOR_KEY: 'secret' });
    expect(blocked?.status).toBe(403);
    await expect(blocked?.json()).resolves.toMatchObject({ error_code: 'RBAC_DENIED', required_role: 'operator' });
    const unconfigured = await handleIdentity(valid, db, {});
    expect(unconfigured?.status).toBe(401);
    await expect(unconfigured?.json()).resolves.toMatchObject({ error_code: 'OPERATOR_KEY_NOT_CONFIGURED' });
    const headerAdminWrite = new Request('https://reporta.example/v1/rbac/assign', {
      method: 'POST', headers: {
        'Content-Type': 'application/json', 'x-operator-id': 'console-admin',
        'x-operator-role': 'admin', 'x-operator-key': 'secret'
      },
      body: JSON.stringify({ user_id: 'person@example.com', role: 'viewer', scope: 'fleet', scope_id: 'global' })
    });
    const write = await handleIdentity(headerAdminWrite, db, { PORTA_OPERATOR_KEY: 'secret' });
    expect(write?.status).toBe(200);
    expect(mocks.assignRbacRoleOnD1).toHaveBeenCalledWith(db, expect.objectContaining({ assigned_by: 'console-admin' }));
  });

  it('requires an interactive bearer session', async () => {
    const response = await handleIdentity(new Request('https://reporta.example/v1/me'), db);
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'SESSION_REQUIRED' });
  });

  it('returns account, memberships, devices and consents for /v1/me', async () => {
    const response = await handleIdentity(request('/v1/me'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      account: {
        accountId: account.accountId, primaryEmail: account.primaryEmail,
        displayName: account.displayName, status: 'active'
      },
      organizations: [], devices: [], consents: []
    });
    expect(mocks.ensureAuthAccountIdentity).toHaveBeenCalledWith(db, user, expect.objectContaining({ accountId: 'account-1', primaryEmail: 'person@example.com' }));
  });

  it('updates the user and account profile', async () => {
    mocks.updateAuthUserRecord.mockResolvedValue({ ...user, display_name: 'New Name' });
    const response = await handleIdentity(request('/v1/me/profile', 'PATCH', {
      display_name: 'New Name', primary_email: 'new@example.com'
    }), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      ok: true, account: { displayName: 'New Name', primaryEmail: 'new@example.com' }
    });
    expect(mocks.updateAuthUserRecord).toHaveBeenCalledWith(db, expect.objectContaining({
      user_id: user.user_id, display_name: 'New Name'
    }));
  });

  it('revokes a device belonging to the signed-in account', async () => {
    const device = {
      deviceId: 'device-1', orgId: 'org-1', machineName: 'PC', deviceDisplayName: 'PC',
      platform: 'windows', agentVersion: '1.0.0', status: 'active',
      firstSeenAt: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z',
      currentAccountId: 'account-1', revokedAt: null, createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    };
    mocks.getDeviceProfile.mockResolvedValue(device);
    const response = await handleIdentity(request('/v1/me/devices/device-1/revoke', 'POST'), db);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({ ok: true, device: { status: 'revoked' } });
  });
  it('blocks admin identity endpoints for non-admin users', async () => {
    const response = await handleIdentity(request('/v1/admin/accounts/account-2'), db);
    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'RBAC_DENIED' });
  });

  it('uses an active D1 fleet assignment when enforcing admin authorization', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    mocks.getAccount.mockResolvedValue(null);
    const response = await handleIdentity(request('/v1/admin/accounts/account-2'), db);
    expect(response?.status).toBe(404);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'ACCOUNT_NOT_FOUND' });
    expect(mocks.resolveAssignedRoleForUserOnD1).toHaveBeenCalledWith(db, user.user_id, user.role);
  });

  it('allows a scoped D1 assignment to override the base role for self-service authorization', async () => {
    mocks.findAuthUserRecordByUserId.mockResolvedValueOnce({ ...user, role: 'agent' });
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('viewer');
    const response = await handleIdentity(request('/v1/me'), db);
    expect(response?.status).toBe(200);
  });

  it('applies the existing self-service role policy', async () => {
    mocks.findAuthUserRecordByUserId.mockResolvedValueOnce({ ...user, role: 'agent' });
    const response = await handleIdentity(request('/v1/me'), db);
    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'RBAC_DENIED', user_role: 'agent' });
  });

});
