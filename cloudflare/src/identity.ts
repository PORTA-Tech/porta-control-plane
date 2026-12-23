import type { AccountProfile, DeviceProfile } from '@porta/api-contracts';
import { listDailyStatsForAccountOnD1 } from './dailyStats.js';
import { listDigestLogEntriesOnD1 } from './digestLogs.js';
import { readGrowthSummary, readGrowthSeries, readGrowthCohorts, readGrowthUserJourney } from './growthReadService.js';
import { listUptimeSamplesOnD1 } from './machineUptime.js';
import { listJoinedMachineActionEventsForMachineOnD1, listRecentJoinedMachineActionEventsOnD1 } from './fleetReadModels.js';
import { findAuthUserRecordByUserId, updateAuthUserRecord } from './authUsers.js';
import { listSecurityRolesOnD1, readPermissionsForRoleOnD1, readSecurityPermissionsMatrixOnD1 } from './securityPermissions.js';
import { getAccount, getAccountByPrimaryEmail, upsertAccount, ensureAuthAccountIdentity, listMembershipsForAccount, listMembershipsForOrganization, getOrganization, listConsentRecordsForAccount } from './identityStores.js';
import { getDeviceProfile, listDeviceProfilesForAccount, listDeviceProfilesForOrganization, upsertDeviceProfile } from './devices.js';
import { authenticateAccountSession } from './deviceIdentity.js';
import type { D1Database } from './sentReports.js';
import { assignRbacRoleOnD1, listRbacAssignmentsOnD1, resolveAssignedRoleForUserOnD1, revokeRbacRoleOnD1, type RbacRole, type RbacScope } from './rbacStore.js';
import { appendOperatorAuditEventOnD1, dispatchAuditOutboxOnD1, getAuditOutboxStatusOnD1, incrementAuditMetricOnD1, listOperatorAuditEventsOnD1, listRecentDeviceCredentialIssuancesOnD1, listSecurityEventsOnD1, readSensitivePolicyOnD1, updateSensitivePolicyOnD1, readAuditAlertHistoryOnD1, readActiveAuditAlertsOnD1, resolveAuditAlertOnD1, listDecisionTracesOnD1, verifyDecisionTraceOnD1, readAuditMetricsOnD1, readConfigLedgerOnD1, applySignedConfigOnD1, getConfigRuntimeStateOnD1, getRolloutRuntimeStateOnD1, listRolloutTransitionsOnD1, transitionRolloutStateOnD1, clearExpiredRolloutCooldownOnD1, readRolloutValidationReportOnD1, upsertRolloutValidationReportOnD1, RolloutValidationErrorOnD1, verifyConfigLedgerIntegrityOnD1 } from './operatorAuditStore.js';
import { findAuthSessionRecordByToken } from './authSessions.js';
import { listMachineSummariesOnD1 } from './machineSummaries.js';
import { listPresenceOnD1 } from './agentPresence.js';
import { readAdapterControlsOnD1, writeAdapterControlsOnD1, nextAdapterPromotionStageOnD1, cohortsForAdapterStageOnD1, type AdapterControlsOnD1, type AdapterCohortOnD1 } from './adapterStore.js';
import { listJoinedMachineSummariesOnD1, getJoinedMachineSummaryOnD1 } from './fleetReadModels.js';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function accountForUser(db: D1Database, userId: string): Promise<{ user: NonNullable<Awaited<ReturnType<typeof findAuthUserRecordByUserId>>>; account: AccountProfile } | null> {
  const user = await findAuthUserRecordByUserId(db, userId);
  if (!user || user.status !== 'active') return null;
  const existing = await getAccount(db, user.account_id) ?? await getAccountByPrimaryEmail(db, user.user_id);
  const now = new Date().toISOString();
  const account: AccountProfile = {
    accountId: existing?.accountId ?? user.account_id,
    displayName: user.display_name,
    primaryEmail: existing?.primaryEmail ?? user.user_id,
    emailVerified: existing?.emailVerified ?? false,
    avatarUrl: user.avatar_url ?? existing?.avatarUrl ?? null,
    status: existing?.status ?? 'active',
    authProvider: user.auth_provider ?? existing?.authProvider ?? 'local',
    lastLoginAt: existing?.lastLoginAt ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: existing?.updatedAt ?? now
  };
  if (account.status !== 'active') return null;
  await upsertAccount(db, account);
  await ensureAuthAccountIdentity(db, user, account);
  return { user, account };
}

async function recordOperatorAccessDenial(
  db: D1Database, actorId: string, role: string, action: string, reason: 'role_denied' | 'reauth_required'
): Promise<void> {
  try {
    await Promise.all([
      incrementAuditMetricOnD1(db, 'audit_access_denied_total', 1, { reason }),
      appendOperatorAuditEventOnD1(db, actorId, 'security.access_denied', action, {
        user_id: actorId, role, attempted_action: action, reason_code: reason, result: 'DENIED'
      })
    ]);
  } catch { /* audit failure must not turn a denial into an authorization success */ }
}

function adapterFeatureGateEnabled(env: { CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED?: string }): boolean {
  const raw = env.CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED ?? 'false';
  return raw === '1' || raw.toLowerCase() === 'true';
}
function adapterObservabilityMinSample(env: { ROLLOUT_MIN_SAMPLE_MACHINES?: string }): number {
  const parsed = Number(env.ROLLOUT_MIN_SAMPLE_MACHINES ?? '20');
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(1, Math.trunc(parsed)) : 20;
}
const adapterBaseMetrics: Record<AdapterCohortOnD1, { error: number; latency: number }> = {
  stable: { error: 0.06, latency: 43 }, 'canary-1': { error: 0.19, latency: 58 },
  'canary-5': { error: 0.31, latency: 66 }, internal: { error: 0.04, latency: 38 },
  experimental: { error: 0.58, latency: 87 }
};
function adapterControlsView(controls: AdapterControlsOnD1, rolloutState: string, featureGate: boolean) {
  return {
    feature_adapter_enabled: controls.featureAdapterEnabled, allowed_cohorts: controls.allowedCohorts,
    rate_limit: controls.rateLimit, circuit_breaker_threshold: controls.circuitBreakerThreshold,
    schema_version: controls.schemaVersion, feature_gate_enabled: featureGate,
    rollout_state: rolloutState, updated_at_utc: new Date().toISOString()
  };
}
function adapterPromotionPathView(
  controls: AdapterControlsOnD1, rolloutState: string, cooldownUntilUtc: string | null,
  featureGate: boolean, advanced: boolean
) {
  const next = nextAdapterPromotionStageOnD1(controls.promotionStage);
  const reasons: string[] = [];
  if (!featureGate) reasons.push('feature_gate_disabled');
  if (!controls.featureAdapterEnabled) reasons.push('adapter_not_enabled');
  if (rolloutState !== 'PROMOTING' && rolloutState !== 'MONITORING') reasons.push('rollout_fsm_blocked');
  const cooldownActive = Boolean(cooldownUntilUtc && Date.parse(cooldownUntilUtc) > Date.now());
  if (cooldownActive) reasons.push('cooldown_active');
  if (!next) reasons.push('already_full');
  for (const cohort of controls.allowedCohorts) {
    const metrics = adapterBaseMetrics[cohort];
    if (metrics.error >= 1.0) reasons.push('slo_error_rate_exceeded:' + cohort);
    if (metrics.latency >= 300) reasons.push('slo_latency_exceeded:' + cohort);
  }
  return {
    stage: controls.promotionStage, next_stage: next, advanced,
    allowed_to_advance: reasons.length === 0, guard_reasons: reasons,
    rollout_state: rolloutState, cooldown_active: cooldownActive, updated_at_utc: new Date().toISOString()
  };
}

function cohortForAgentId(agentId: string): 'stable' | 'canary-1' | 'canary-5' | 'internal' | 'experimental' {
  const hash = Array.from(agentId).reduce((acc, ch) => ((acc * 33) ^ ch.charCodeAt(0)) >>> 0, 5381);
  const bucket = hash % 100;
  if (bucket < 90) return 'stable';
  if (bucket < 91) return 'canary-1';
  if (bucket < 96) return 'canary-5';
  if (bucket < 98) return 'internal';
  return 'experimental';
}
function nodeDegradation(summary: {
  reportedAtUtc: string; agentRunning: boolean; dbMigrationFailed: boolean;
  userSessionConnected: boolean; activityDetected: boolean; deepWorkActive: boolean;
}, signatureValid: boolean, staleSeconds: number): 'normal' | 'degraded' {
  if (!signatureValid || !summary.agentRunning || summary.dbMigrationFailed) return 'degraded';
  const heartbeat = Date.parse(summary.reportedAtUtc);
  if (Number.isFinite(heartbeat) && Date.now() - heartbeat > staleSeconds * 1000) return 'degraded';
  if (!summary.userSessionConnected || (!summary.activityDetected && !summary.deepWorkActive)) return 'degraded';
  return 'normal';
}

function rolloutDryRunView(state: 'IDLE' | 'PROMOTING' | 'MONITORING' | 'HALTED' | 'ROLLED_BACK' | 'COOLDOWN') {
  const views = {
    IDLE: { blast: 10, cohorts: ['canary-1'], impact: [0.08, 14, 0.22], progression: ['PROMOTING', 'MONITORING', 'IDLE'] },
    PROMOTING: { blast: 50, cohorts: ['canary-1', 'canary-5'], impact: [0.17, 26, 0.44], progression: ['MONITORING', 'IDLE'] },
    MONITORING: { blast: 940, cohorts: ['stable'], impact: [0.29, 43, 0.71], progression: ['PROMOTING', 'MONITORING', 'IDLE'] },
    HALTED: { blast: 940, cohorts: ['stable'], impact: [0.51, 88, 1.38], progression: ['ROLLED_BACK', 'COOLDOWN', 'IDLE'] },
    ROLLED_BACK: { blast: 940, cohorts: ['stable'], impact: [-0.11, -12, -0.31], progression: ['COOLDOWN', 'IDLE'] },
    COOLDOWN: { blast: 0, cohorts: [], impact: [-0.05, -8, -0.14], progression: ['IDLE'] }
  } as const;
  const selected = views[state];
  return {
    blast_radius_node_count: selected.blast,
    cohorts_impacted: selected.cohorts,
    predicted_slo_impact: {
      error_rate_delta_pct: selected.impact[0], p99_latency_delta_ms: selected.impact[1],
      degradation_rate_delta_pct: selected.impact[2]
    },
    rollout_stage_progression_preview: selected.progression,
    generated_at_utc: new Date().toISOString()
  };
}

function flattenConfigPayload(payload: Record<string, unknown>, prefix = ''): Map<string, unknown> {
  const flat = new Map<string, unknown>();
  for (const [key, value] of Object.entries(payload)) {
    const path = prefix ? prefix + '.' + key : key;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [nestedKey, nestedValue] of flattenConfigPayload(value as Record<string, unknown>, path)) flat.set(nestedKey, nestedValue);
    } else flat.set(path, value);
  }
  return flat;
}
function diffConfigPayloads(current: Record<string, unknown>, target: Record<string, unknown>) {
  const currentFlat = flattenConfigPayload(current), targetFlat = flattenConfigPayload(target);
  const added: string[] = [], modified: string[] = [], removed: string[] = [];
  for (const key of new Set([...currentFlat.keys(), ...targetFlat.keys()])) {
    if (!currentFlat.has(key)) added.push(key);
    else if (!targetFlat.has(key)) removed.push(key);
    else if (JSON.stringify(currentFlat.get(key)) !== JSON.stringify(targetFlat.get(key))) modified.push(key);
  }
  return { added_keys: added.sort(), modified_keys: modified.sort(), removed_keys: removed.sort() };
}

type WorkerOperatorRole = 'viewer' | 'operator' | 'admin' | 'auditor' | 'developer' | 'agent';
const workerRoutePolicies: Array<{ method: string; path: RegExp; roles: WorkerOperatorRole[]; requiresRecentReauth?: boolean }> = [
  { method:'POST',path:/^\/v1\/config\/submit$/,roles:['operator'],requiresRecentReauth:true },
  { method:'GET',path:/^\/v1\/config\/current$/,roles:['operator','admin'] },
  { method:'GET',path:/^\/v1\/config\/ledger$/,roles:['operator','admin'] },
  { method:'GET',path:/^\/v1\/config\/(integrity-active|diff-preview)$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/rollout\/(state|dry-run|evaluate|validation-gates|evidence-pack)$/,roles:['viewer','operator','admin'] },
  { method:'POST',path:/^\/v1\/rollout\/validation-gates$/,roles:['operator','admin'] },
  { method:'GET',path:/^\/v1\/rollout\/transitions$/,roles:['viewer','operator','admin'] },
  { method:'POST',path:/^\/v1\/rollout\/(promote|halt|rollback)$/,roles:['operator'],requiresRecentReauth:true },
  { method:'POST',path:/^\/v1\/slo\/evaluate$/,roles:['operator'] },
  { method:'GET',path:/^\/v1\/nodes\/snapshot$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/me(?:\/organizations|\/devices)?$/,roles:['viewer','developer','operator','admin','auditor'] },
  { method:'PATCH',path:/^\/v1\/me\/profile$/,roles:['viewer','developer','operator','admin','auditor'] },
  { method:'POST',path:/^\/v1\/me\/devices\/[^/]+\/(revoke|unlink)$/,roles:['viewer','developer','operator','admin','auditor'] },
  { method:'GET',path:/^\/v1\/admin\/accounts\/[^/]+(?:\/devices)?$/,roles:['admin'] },
  { method:'POST',path:/^\/v1\/admin\/accounts\/[^/]+\/devices\/[^/]+\/(revoke|unlink)$/,roles:['admin'] },
  { method:'GET',path:/^\/v1\/admin\/organizations\/[^/]+$/,roles:['admin'] },
  { method:'PATCH',path:/^\/v1\/admin\/accounts\/primary-email$/,roles:['admin'] },
  { method:'GET',path:/^\/v1\/machines\/summary$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/machines\/[^/]+(?:\/(actions|uptime|daily-stats))?$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/(digest\/log|actions\/recent)$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/growth\/(summary|series|cohorts)$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/growth\/users\/[^/]+\/journey$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/cohorts\/evaluate$/,roles:['viewer','operator','admin'] },
  { method:'POST',path:/^\/v1\/experiments\/evaluate$/,roles:['viewer','operator','admin'] },
  { method:'GET',path:/^\/v1\/experiments\/events$/,roles:['viewer','operator','admin'] },
  { method:'POST',path:/^\/v1\/experiments\/[a-z0-9-]+\/stop$/,roles:['operator','admin'] },
  { method:'GET',path:/^\/v1\/adapter\/(controls|observability|replay-log|promotion-path)$/,roles:['viewer','operator','admin'] },
  { method:'POST',path:/^\/v1\/adapter\/controls$/,roles:['operator'] },
  { method:'POST',path:/^\/v1\/adapter\/promotion-path$/,roles:['operator'] },
  { method:'GET',path:/^\/v1\/audit\/(events|rollout-events|ledger-view|outbox\/status)$/,roles:['admin'] },
  { method:'POST',path:/^\/v1\/audit\/outbox\/dispatch$/,roles:['admin'] },
  { method:'GET',path:/^\/v1\/audit\/decision-traces$/,roles:['auditor','admin'] },
  { method:'POST',path:/^\/v1\/audit\/replay\/verify$/,roles:['auditor','admin'] },
  { method:'GET',path:/^\/v1\/audit\/(metrics|alerts)$/,roles:['auditor','admin','operator'] },
  { method:'POST',path:/^\/v1\/audit\/alerts\/[a-z0-9]+\/resolve$/,roles:['admin','operator'] },
  { method:'POST',path:/^\/v1\/policy\/evaluate$/,roles:['operator','admin'] },
  { method:'GET',path:/^\/v1\/policy\/state\/[a-z0-9._-]+\/[a-z0-9._-]+$/,roles:['operator','admin','auditor'] },
  { method:'GET',path:/^\/v1\/security\/(device-credential-issuances|events|sensitive-policy)$/,roles:['operator','admin','auditor'] },
  { method:'GET',path:/^\/v1\/security\/(roles|permissions-matrix)$/,roles:['viewer','developer','operator','admin','auditor'] },
  { method:'POST',path:/^\/v1\/security\/sensitive-policy\/update$/,roles:['admin'],requiresRecentReauth:true },
  { method:'GET',path:/^\/v1\/rbac\/assignments$/,roles:['operator','admin','auditor'] },
  { method:'POST',path:/^\/v1\/rbac\/(assign|revoke)$/,roles:['admin'],requiresRecentReauth:true },
  { method:'GET',path:/^\/v1\/rbac\/effective-permissions$/,roles:['viewer','developer','operator','admin','auditor'] },
  { method:'GET',path:/^\/v1\/system\/health$/,roles:['viewer','developer','operator','admin','auditor'] },
  { method:'POST',path:/^\/v1\/system\/ui-metrics$/,roles:['viewer','developer','operator','admin','auditor'] }
];
function auditActionForWorkerRoute(pathname: string): string {
  const known: Record<string, string> = {
    '/v1/rbac/assign': 'rbac.assign', '/v1/rbac/revoke': 'rbac.revoke',
    '/v1/config/submit': 'config.submit',
    '/v1/security/sensitive-policy/update': 'security.sensitive_policy.update',
    '/v1/rollout/promote': 'rollout.promote', '/v1/rollout/halt': 'rollout.halt',
    '/v1/rollout/rollback': 'rollout.rollback'
  };
  return known[pathname] ?? pathname.replace(/^\/v1\//, '').replaceAll('/', '.');
}
function resolveWorkerRoutePolicy(method: string, pathname: string) {
  return workerRoutePolicies.find(policy => policy.method === method && policy.path.test(pathname));
}

function parseBearer(request: Request): string | null {
  const value = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(value);
  return match?.[1]?.trim() || null;
}

export async function handleIdentity(request: Request, db: D1Database, env: { PORTA_OPERATOR_KEY?: string; CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED?: string; ROLLOUT_MIN_SAMPLE_MACHINES?: string; CONTROL_PLANE_SIGNING_PUBLIC_KEY_PEM?: string; CONTROL_PLANE_PUBLIC_KEY_PEM?: string; CONTROL_PLANE_TRUSTED_ISSUERS?: string; CONTROL_PLANE_CLOCK_SKEW_MS?: string; NODE_STALE_HEARTBEAT_SECONDS?: string } = {}): Promise<Response | null> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (!url.pathname.startsWith('/v1/')) return null;
  const token = parseBearer(request);
  let sessionRecord: Awaited<ReturnType<typeof findAuthSessionRecordByToken>> = null;
  let user: NonNullable<Awaited<ReturnType<typeof findAuthUserRecordByUserId>>>;
  let account: AccountProfile | null = null;
  let authMode: 'session' | 'header';
  let effectiveRole: string;
  if (token) {
    const identity = await authenticateAccountSession(db, token);
    if (!identity) return json({ error_code: 'SESSION_REQUIRED', message: 'Interactive account session is required.' }, 401);
    sessionRecord = await findAuthSessionRecordByToken(db, token);
    const context = await accountForUser(db, identity.userId);
    if (!context || context.account.accountId !== identity.accountId) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    user = context.user;
    account = context.account;
    effectiveRole = await resolveAssignedRoleForUserOnD1(db, user.user_id, user.role);
    authMode = 'session';
  } else {
    const configuredKey = env.PORTA_OPERATOR_KEY;
    const suppliedKey = request.headers.get('x-operator-key');
    const hasHeaderAuthAttempt = Boolean(suppliedKey || request.headers.get('x-operator-id') || request.headers.get('x-operator-role'));
    if (!hasHeaderAuthAttempt) return json({ error_code: 'SESSION_REQUIRED', message: 'Interactive account session is required.' }, 401);
    const operatorId = request.headers.get('x-operator-id')?.trim() ?? '';
    const roleValue = request.headers.get('x-operator-role')?.trim().toLowerCase() ?? '';
    const allowed = ['viewer','operator','admin','auditor','developer','agent'];
    if (!configuredKey) return json({ error_code: 'OPERATOR_KEY_NOT_CONFIGURED', error: 'unauthorized' }, 401);
    if (!operatorId || !allowed.includes(roleValue)) return json({ error: 'unauthorized' }, 401);
    if (!suppliedKey || suppliedKey !== configuredKey) return json({ error_code: 'INVALID_OPERATOR_KEY', error: 'unauthorized' }, 401);
    user = { user_id: operatorId, role: roleValue as NonNullable<Awaited<ReturnType<typeof findAuthUserRecordByUserId>>>['role'] } as NonNullable<Awaited<ReturnType<typeof findAuthUserRecordByUserId>>>;
    effectiveRole = roleValue;
    authMode = 'header';
  }
  const rbacRoles = new Set<RbacRole>(['admin', 'operator', 'auditor', 'developer', 'viewer']);
  const rbacScopes = new Set<RbacScope>(['fleet', 'agent']);
  const requiresRecentReauth = (): boolean => {
    if (authMode === 'header') return true;
    const expiry = sessionRecord ? Date.parse(sessionRecord.reauth_expires_at_utc) : NaN;
    return Number.isFinite(expiry) && expiry > Date.now();
  };
  const policy = resolveWorkerRoutePolicy(method, url.pathname);
  if (!policy) {
    await recordOperatorAccessDenial(db, user.user_id, effectiveRole, auditActionForWorkerRoute(url.pathname), 'role_denied');
    return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole,
      message: 'You do not have permission to execute this action.' }, 403);
  }
  if (!policy.roles.includes(effectiveRole as WorkerOperatorRole)) {
    await recordOperatorAccessDenial(db, user.user_id, effectiveRole, method + ' ' + url.pathname, 'role_denied');
    return json({ error_code: 'RBAC_DENIED', required_role: policy.roles[0], user_role: effectiveRole,
      message: 'You do not have permission to execute this action.' }, 403);
  }
  if (policy.requiresRecentReauth && authMode === 'session' && !requiresRecentReauth()) {
    await recordOperatorAccessDenial(db, user.user_id, effectiveRole, auditActionForWorkerRoute(url.pathname), 'reauth_required');
    return json({ error_code: 'REAUTH_REQUIRED', required_role: policy.roles[0], user_role: effectiveRole,
      message: 'Re-authentication is required for this sensitive action.' }, 403);
  }
  if (authMode === 'header' && url.pathname.startsWith('/v1/me')) {
    return json({ error_code: 'SESSION_REQUIRED', message: 'This endpoint requires an account session.' }, 401);
  }
  if (url.pathname === '/v1/machines/summary' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    return json(await listJoinedMachineSummariesOnD1(db));
  }
  const machineActionsMatch = /^\/v1\/machines\/([^/]+)\/actions$/.exec(url.pathname);
  if (machineActionsMatch && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    const machineId = decodeURIComponent(machineActionsMatch[1] ?? '').trim();
    if (!machineId) return json({ error: 'machineId is required' }, 400);
    const parsedLimit = Number.parseInt(url.searchParams.get('limit') ?? '100', 10);
    return json(await listJoinedMachineActionEventsForMachineOnD1(db, machineId, Number.isFinite(parsedLimit) ? parsedLimit : 100));
  }
  if (url.pathname === '/v1/adapter/controls' && method === 'GET') {
    const controls = await readAdapterControlsOnD1(db);
    const rollout = await getRolloutRuntimeStateOnD1(db);
    return json(adapterControlsView(controls, rollout.state, adapterFeatureGateEnabled(env)));
  }
  if (url.pathname === '/v1/adapter/controls' && method === 'POST') {
    if (!adapterFeatureGateEnabled(env)) return json({ error: 'adapter_feature_gate_disabled' }, 412);
    let payload: Record<string, unknown> = {};
    try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>; }
    catch { return json({ error: 'invalid_adapter_controls_payload' }, 400); }
    const cohorts = Array.isArray(payload.allowed_cohorts) ? payload.allowed_cohorts : [];
    const validCohorts = new Set<AdapterCohortOnD1>(['stable','canary-1','canary-5','internal','experimental']);
    if (typeof payload.feature_adapter_enabled !== 'boolean' || cohorts.length === 0 ||
      !cohorts.every(item => typeof item === 'string' && validCohorts.has(item as AdapterCohortOnD1)) ||
      !Number.isInteger(payload.rate_limit) || Number(payload.rate_limit) <= 0 ||
      !Number.isInteger(payload.circuit_breaker_threshold) || Number(payload.circuit_breaker_threshold) <= 0 ||
      typeof payload.schema_version !== 'string' || !payload.schema_version.trim()) {
      return json({ error: 'invalid_adapter_controls_payload' }, 400);
    }
    const current = await readAdapterControlsOnD1(db);
    const rollout = await getRolloutRuntimeStateOnD1(db);
    const enablingNow = !current.featureAdapterEnabled && payload.feature_adapter_enabled;
    if (enablingNow && rollout.state !== 'PROMOTING') {
      await appendOperatorAuditEventOnD1(db, user.user_id, 'adapter.activation_blocked', 'adapter_controls', {
        reason: 'fsm_bypass_blocked', fromState: rollout.state
      });
      return json({ error: 'adapter_activation_requires_promoting_state', rollout_state: rollout.state }, 409);
    }
    const updated: AdapterControlsOnD1 = {
      featureAdapterEnabled: payload.feature_adapter_enabled, allowedCohorts: cohorts as AdapterCohortOnD1[],
      rateLimit: Number(payload.rate_limit), circuitBreakerThreshold: Number(payload.circuit_breaker_threshold),
      schemaVersion: payload.schema_version.trim(), promotionStage: current.promotionStage
    };
    await writeAdapterControlsOnD1(db, updated, user.user_id);
    return json(adapterControlsView(updated, rollout.state, true));
  }
  if (url.pathname === '/v1/adapter/observability' && method === 'GET') {
    const controls = await readAdapterControlsOnD1(db);
    const presence = await listPresenceOnD1(db);
    const minSample = adapterObservabilityMinSample(env);
    const featureGate = adapterFeatureGateEnabled(env);
    const sampleByCohort: Record<AdapterCohortOnD1, number> = {
      stable: 0, 'canary-1': 0, 'canary-5': 0, internal: 0, experimental: 0
    };
    for (const row of presence) sampleByCohort[cohortForAgentId(row.agentId)] += 1;
    const cohorts: AdapterCohortOnD1[] = ['stable','canary-1','canary-5','internal','experimental'];
    return json(cohorts.map(cohort => {
      const selected = adapterBaseMetrics[cohort];
      const enabledForCohort = controls.featureAdapterEnabled && controls.allowedCohorts.includes(cohort);
      const sampleSize = sampleByCohort[cohort], hasSample = enabledForCohort && sampleSize > 0;
      const enoughSample = sampleSize >= minSample, metricsAvailable = hasSample && enoughSample;
      const errorRate = metricsAvailable ? selected.error : 0, latency = metricsAvailable ? selected.latency : 0;
      const threshold = controls.circuitBreakerThreshold;
      const circuitBreakerState = !featureGate || !controls.featureAdapterEnabled || !metricsAvailable
        ? 'CLOSED' : errorRate >= threshold ? 'OPEN' : errorRate >= threshold * 0.8 ? 'HALF_OPEN' : 'CLOSED';
      let availabilityReasonCode: string | undefined;
      if (!featureGate) availabilityReasonCode = 'FEATURE_GATE_DISABLED';
      else if (!controls.featureAdapterEnabled) availabilityReasonCode = 'ADAPTER_DISABLED_BY_POLICY';
      else if (!enabledForCohort) availabilityReasonCode = 'COHORT_NOT_ALLOWED';
      else if (!hasSample) availabilityReasonCode = 'NO_SAMPLE';
      else if (!enoughSample) availabilityReasonCode = 'INSUFFICIENT_SAMPLE';
      return {
        cohort, adapter_error_rate_pct: Number(errorRate.toFixed(3)), adapter_latency_ms: Number(latency.toFixed(2)),
        circuit_breaker_state: circuitBreakerState, metrics_available: metricsAvailable, sample_size: sampleSize,
        sample_min_required: minSample, ...(availabilityReasonCode ? { availability_reason_code: availabilityReasonCode } : {}),
        sampled_at_utc: new Date().toISOString()
      };
    }));
  }
  if (url.pathname === '/v1/adapter/promotion-path' && method === 'GET') {
    const controls = await readAdapterControlsOnD1(db), rollout = await getRolloutRuntimeStateOnD1(db);
    return json(adapterPromotionPathView(controls, rollout.state, rollout.cooldownUntilUtc, adapterFeatureGateEnabled(env), false));
  }
  if (url.pathname === '/v1/adapter/promotion-path' && method === 'POST') {
    const controls = await readAdapterControlsOnD1(db), rollout = await getRolloutRuntimeStateOnD1(db);
    const view = adapterPromotionPathView(controls, rollout.state, rollout.cooldownUntilUtc, adapterFeatureGateEnabled(env), false);
    if (!view.allowed_to_advance || !view.next_stage) {
      await appendOperatorAuditEventOnD1(db, user.user_id, 'adapter.promotion_blocked', 'adapter_promotion_path', {
        reasons: view.guard_reasons.join(','), stage: view.stage
      });
      return json(view);
    }
    const nextStage = view.next_stage;
    const updated: AdapterControlsOnD1 = { ...controls, promotionStage: nextStage, allowedCohorts: cohortsForAdapterStageOnD1(nextStage) };
    await writeAdapterControlsOnD1(db, updated, user.user_id, false);
    await appendOperatorAuditEventOnD1(db, user.user_id, 'adapter.promotion_advanced', 'adapter_promotion_path', {
      fromStage: view.stage, toStage: nextStage
    });
    return json(adapterPromotionPathView(updated, rollout.state, rollout.cooldownUntilUtc, adapterFeatureGateEnabled(env), true));
  }
  if (url.pathname === '/v1/adapter/replay-log' && method === 'GET') {
    const cohort = url.searchParams.get('cohort')?.trim() ?? '';
    if (!cohort) return json({ error: 'cohort_required' }, 400);
    const limitRaw = Number(url.searchParams.get('limit') ?? 50);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.trunc(limitRaw))) : 50;
    const events = await listOperatorAuditEventsOnD1(db, 1000);
    const rows = events.filter(event => {
      const metadata = event.metadata ?? {};
      const metaCohort = metadata.cohort ?? metadata.cohortId ?? metadata.targetCohort;
      return metaCohort === cohort;
    }).slice(0, limit).map(event => ({
      event_id: event.eventId, cohort, timestamp_utc: event.occurredAtUtc, action: event.action,
      outcome: event.action.includes('rejected') || event.action.includes('blocked') ? 'blocked'
        : event.action.includes('rollback') ? 'rollback' : 'applied',
      correlation_id: event.eventId
    }));
    return json(rows);
  }
  if (url.pathname === '/v1/growth/summary' && method === 'GET') {
    const raw = url.searchParams.get('window_days')?.trim() ?? '';
    const parsed = raw ? Number.parseInt(raw, 10) : undefined;
    if (raw && (!Number.isInteger(parsed) || (parsed ?? 0) <= 0)) return json({ error: 'window_days must be a positive integer' }, 400);
    const summary = await readGrowthSummary(db, parsed);
    return json({
      timezone: summary.timezone, generated_at_utc: summary.generatedAtUtc,
      window_start_utc: summary.windowStartUtc, window_end_utc: summary.windowEndUtc,
      total_registered_users: summary.totalRegisteredUsers, new_registered_users: summary.newRegisteredUsers,
      activated_users: summary.activatedUsers, activation_rate_pct: summary.activationRatePct,
      retention_rate_d1_pct: summary.retentionRateD1Pct, retention_rate_d7_pct: summary.retentionRateD7Pct,
      retention_rate_d30_pct: summary.retentionRateD30Pct, churn_rate_d1_pct: summary.churnRateD1Pct,
      churn_rate_d7_pct: summary.churnRateD7Pct, churn_rate_d30_pct: summary.churnRateD30Pct,
      total_installs: summary.totalInstalls, reporting_machines_48h: summary.reportingMachines48h,
      linked_machines: summary.linkedMachines, unlinked_machines: summary.unlinkedMachines,
      install_to_registration_rate_pct: summary.installToRegistrationRatePct
    });
  }
  if (url.pathname === '/v1/growth/series' && method === 'GET') {
    const metric = url.searchParams.get('metric')?.trim() ?? '';
    if (!['registrations', 'activations', 'active_users', 'installs'].includes(metric)) {
      return json({ error: 'metric must be one of registrations, activations, active_users, installs' }, 400);
    }
    const interval = url.searchParams.get('interval')?.trim() ?? '';
    if (interval && !['day', 'week', 'month'].includes(interval)) return json({ error: 'interval must be one of day, week, month' }, 400);
    const from = url.searchParams.get('from')?.trim() ?? '';
    const to = url.searchParams.get('to')?.trim() ?? '';
    if (from && !Number.isFinite(Date.parse(from))) return json({ error: 'from must be a valid date-time' }, 400);
    if (to && !Number.isFinite(Date.parse(to))) return json({ error: 'to must be a valid date-time' }, 400);
    const series = await readGrowthSeries(db, {
      metric: metric as 'registrations' | 'activations' | 'active_users' | 'installs',
      interval: (interval || null) as 'day' | 'week' | 'month' | null,
      from: from || null, to: to || null
    });
    if (!series) return json({ error: 'from must be before or equal to to' }, 400);
    return json({
      metric: series.metric, interval: series.interval, timezone: series.timezone,
      points: series.points.map(point => ({
        bucket_start_utc: point.bucketStartUtc, bucket_end_utc: point.bucketEndUtc, value: point.value
      }))
    });
  }
  if (url.pathname === '/v1/growth/cohorts' && method === 'GET') {
    const rawLimit = url.searchParams.get('limit')?.trim() ?? '';
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;
    if (rawLimit && (!Number.isInteger(limit) || (limit ?? 0) <= 0)) return json({ error: 'limit must be a positive integer' }, 400);
    const fromDate = url.searchParams.get('from')?.trim() ?? '';
    const toDate = url.searchParams.get('to')?.trim() ?? '';
    const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00.000Z'));
    if (fromDate && !validDate(fromDate)) return json({ error: 'from must be a valid date' }, 400);
    if (toDate && !validDate(toDate)) return json({ error: 'to must be a valid date' }, 400);
    const cohorts = await readGrowthCohorts(db, {
      ...(fromDate ? { fromDate } : {}), ...(toDate ? { toDate } : {}), ...(limit !== undefined ? { limit } : {})
    });
    return json({
      timezone: cohorts.timezone,
      rows: cohorts.rows.map(row => ({
        cohort_date: row.cohortDate, registered_users: row.registeredUsers, activated_users: row.activatedUsers,
        windows: row.windows.map(window => ({
          day: window.day, eligible_users: window.eligibleUsers, retained_users: window.retainedUsers,
          retention_rate_pct: window.retentionRatePct, churned_users: window.churnedUsers, churn_rate_pct: window.churnRatePct
        }))
      }))
    });
  }
  const growthJourneyMatch = /^\/v1\/growth\/users\/([^/]+)\/journey$/.exec(url.pathname);
  if (growthJourneyMatch && method === 'GET') {
    const accountId = decodeURIComponent(growthJourneyMatch[1] ?? '').trim();
    if (!accountId) return json({ error: 'accountId is required' }, 400);
    const journey = await readGrowthUserJourney(db, accountId);
    if (!journey) return json({ error: 'growth user not found' }, 404);
    return json({
      account_id: journey.accountId, user_id: journey.userId, source: journey.source,
      registration_at_utc: journey.registrationAtUtc ?? null, activation_at_utc: journey.activationAtUtc ?? null,
      events: journey.events.map(event => ({
        event_type: event.eventType, occurred_at_utc: event.occurredAtUtc,
        ...(event.activityDate ? { activity_date: event.activityDate } : {}),
        ...(event.deviceId !== undefined ? { device_id: event.deviceId ?? null } : {}),
        ...(event.orgId !== undefined ? { org_id: event.orgId ?? null } : {}),
        ...(event.machineId !== undefined ? { machine_id: event.machineId ?? null } : {}),
        ...(event.metadata ? { metadata: event.metadata } : {})
      })),
      active_days: journey.activeDays
    });
  }
  if (url.pathname === '/v1/digest/log' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    const parsedLimit = Number.parseInt(url.searchParams.get('limit') ?? '100', 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 100;
    return json(await listDigestLogEntriesOnD1(db, limit));
  }
  if (url.pathname === '/v1/actions/recent' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    const parsedLimit = Number.parseInt(url.searchParams.get('limit') ?? '100', 10);
    return json(await listRecentJoinedMachineActionEventsOnD1(db, Number.isFinite(parsedLimit) ? parsedLimit : 100));
  }
  const machineUptimeMatch = /^\/v1\/machines\/([^/]+)\/uptime$/.exec(url.pathname);
  if (machineUptimeMatch && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    const machineId = decodeURIComponent(machineUptimeMatch[1] ?? '').trim();
    if (!machineId) return json({ error: 'machineId is required' }, 400);
    const parsedDays = Number.parseInt(url.searchParams.get('days') ?? '7', 10);
    const days = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.min(parsedDays, 30) : 7;
    return json(await listUptimeSamplesOnD1(db, machineId, new Date(Date.now() - days * 86400000).toISOString()));
  }
  const machineDailyStatsMatch = /^\/v1\/machines\/([^/]+)\/daily-stats$/.exec(url.pathname);
  if (machineDailyStatsMatch && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    const machineId = decodeURIComponent(machineDailyStatsMatch[1] ?? '').trim();
    if (!machineId) return json({ error: 'machineId is required' }, 400);
    const summary = await getJoinedMachineSummaryOnD1(db, machineId);
    if (!summary) return json({ error: 'machine not found' }, 404);
    const parsedDays = Number.parseInt(url.searchParams.get('days') ?? '14', 10);
    const days = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.min(parsedDays, 90) : 14;
    const accountId = typeof summary.accountId === 'string' ? summary.accountId : null;
    if (!accountId) return json([]);
    return json(await listDailyStatsForAccountOnD1(db, accountId, days));
  }
  const machineMatch = /^\/v1\/machines\/([^/]+)$/.exec(url.pathname);
  if (machineMatch && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    const machineId = decodeURIComponent(machineMatch[1] ?? '').trim();
    if (!machineId) return json({ error: 'machineId is required' }, 400);
    const summary = await getJoinedMachineSummaryOnD1(db, machineId);
    if (!summary) return json({ error: 'machine not found' }, 404);
    return json(summary);
  }
  if (url.pathname === '/v1/nodes/snapshot' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    const summaries = await listMachineSummariesOnD1(db);
    const presence = await listPresenceOnD1(db);
    const presenceById = new Map(presence.map(row => [row.agentId, row]));
    const parsedStale = Number(env.NODE_STALE_HEARTBEAT_SECONDS ?? 30);
    const staleSeconds = Number.isFinite(parsedStale) ? parsedStale : 30;
    const rows = summaries.map(summary => {
      const device = presenceById.get(summary.machineId);
      const signatureValid = device?.signatureValidity ?? (!summary.dbMigrationFailed && summary.localApiAuthReady);
      const degradation = nodeDegradation(summary, signatureValid, staleSeconds);
      return {
        node_id: summary.machineId, cohort: cohortForAgentId(summary.machineId),
        config_seq: device?.configSeq ?? 0, signature_valid: signatureValid,
        last_heartbeat: summary.reportedAtUtc, degradation_state: degradation,
        SLO_compliance: degradation === 'degraded' ? 'breach' : 'compliant'
      };
    }).sort((a, b) => Date.parse(b.last_heartbeat) - Date.parse(a.last_heartbeat));
    return json(rows);
  }
  if (url.pathname === '/v1/rollout/state' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    await clearExpiredRolloutCooldownOnD1(db);
    const state = await getRolloutRuntimeStateOnD1(db);
    const config = await getConfigRuntimeStateOnD1(db);
    return json({
      state: state.state, activeConfigSeq: config.currentConfigSeq,
      cooldownUntilUtc: state.cooldownUntilUtc, updatedAtUtc: new Date().toISOString()
    });
  }
  if (url.pathname === '/v1/rollout/validation-gates' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    const report = await readRolloutValidationReportOnD1(db);
    if (!report) return json({ error_code: 'VALIDATION_REPORT_NOT_FOUND', message: 'No rollout validation report has been published yet.' }, 404);
    return json(report);
  }
  if (url.pathname === '/v1/rollout/validation-gates' && method === 'POST') {
    if (!['operator', 'admin'].includes(effectiveRole)) {
      await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rollout.validation_report_updated', 'role_denied');
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    let payload: Record<string, unknown> = {};
    try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>; }
    catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    try {
      const report = await upsertRolloutValidationReportOnD1(db, payload, user.user_id);
      return json(report, 201);
    } catch (error) {
      if (error instanceof RolloutValidationErrorOnD1) {
        return json({ error_code: error.code, message: error.message }, error.status);
      }
      throw error;
    }
  }
  if (url.pathname === '/v1/rollout/dry-run' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    await clearExpiredRolloutCooldownOnD1(db);
    const state = await getRolloutRuntimeStateOnD1(db);
    return json(rolloutDryRunView(state.state));
  }
  if (url.pathname === '/v1/rollout/transitions' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    const rawLimit = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.trunc(rawLimit))) : 200;
    return json(await listRolloutTransitionsOnD1(db, limit));
  }
  const rolloutAction = /^\/v1\/rollout\/(promote|halt|rollback)$/.exec(url.pathname);
  if (rolloutAction && method === 'POST') {
    const action = rolloutAction[1] as 'promote' | 'halt' | 'rollback';
    if (effectiveRole !== 'operator') {
      await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rollout.' + action, 'role_denied');
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    if (!requiresRecentReauth()) {
      await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rollout.' + action, 'reauth_required');
      return json({ error_code: 'REAUTH_REQUIRED', required_role: 'operator', user_role: effectiveRole,
        message: 'Re-authentication is required for this sensitive action.' }, 403);
    }
    await clearExpiredRolloutCooldownOnD1(db);
    const next = action === 'promote' ? 'PROMOTING' : action === 'halt' ? 'HALTED' : 'ROLLED_BACK';
    const result = await transitionRolloutStateOnD1(db, next, user.user_id, 'operator_' + action);
    if (!result.ok) return json({ error: result.error, from: result.from, to: result.to }, 409);
    return json({ state: result.state.state, transition: {
      changed: result.transition.changed, idempotent: result.transition.idempotent,
      from: result.transition.from, to: result.transition.to,
      atUtc: result.transition.atUtc, reason: result.transition.reason
    } }, result.transition.idempotent ? 200 : 202);
  }
  if (url.pathname === '/v1/config/submit' && method === 'POST') {
    if (effectiveRole !== 'operator') {
      await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'config.submit', 'role_denied');
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole,
        message: 'You do not have permission to execute this action.' }, 403);
    }
    if (!requiresRecentReauth()) {
      await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'config.submit', 'reauth_required');
      return json({ error_code: 'REAUTH_REQUIRED', required_role: 'operator', user_role: effectiveRole,
        message: 'Re-authentication is required for this sensitive action.' }, 403);
    }
    let envelope: Record<string, unknown> = {};
    try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) envelope = parsed as Record<string, unknown>; }
    catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const result = await applySignedConfigOnD1(db, envelope as never, user.user_id, env);
    const status = !result.reason ? 202 : result.reason === 'config_seq_not_monotonic' ? 409
      : ['issuer_untrusted', 'signature_invalid', 'algorithm_unsupported'].includes(result.reason) ? 403 : 400;
    return json(result, status);
  }
  if (url.pathname === '/v1/config/current' && method === 'GET') {
    if (!['operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    const state = await getConfigRuntimeStateOnD1(db);
    return json({
      configSeq: state.currentConfigSeq,
      configVersion: state.currentConfigVersion,
      appliedAtUtc: state.appliedAtUtc ?? null
    });
  }
  if (url.pathname === '/v1/config/integrity-active' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    const ledger = await readConfigLedgerOnD1(db);
    const state = await getConfigRuntimeStateOnD1(db);
    const ledgerIntegrity = await verifyConfigLedgerIntegrityOnD1(db);
    const current = ledger.find(item => item.configSeq === state.currentConfigSeq);
    const previous = state.previousConfigSeq === undefined || state.previousConfigSeq === null
      ? undefined : ledger.find(item => item.configSeq === state.previousConfigSeq);
    const currentPayload = current?.payload && typeof current.payload === 'object'
      ? current.payload as Record<string, unknown> : {};
    const previousPayload = previous?.payload && typeof previous.payload === 'object'
      ? previous.payload as Record<string, unknown> : {};
    const expiresAt = state.currentConfigExpiresAtUtc ?? state.appliedAtUtc ?? new Date().toISOString();
    const expiresMs = state.currentConfigExpiresAtUtc ? Date.parse(state.currentConfigExpiresAtUtc) : Number.NaN;
    const expiryCountdownSeconds = Number.isFinite(expiresMs) ? Math.max(0, Math.floor((expiresMs - Date.now()) / 1000)) : 0;
    const signatureValidity = state.currentConfigSignatureValid ?? false;
    const integrityStatus = !signatureValidity || !ledgerIntegrity.ok || !Number.isFinite(expiresMs) || expiresMs <= Date.now()
      ? 'invalid_or_expired' : expiryCountdownSeconds <= 15 * 60 ? 'expiry_approaching' : 'verified';
    return json({
      config_seq: state.currentConfigSeq, config_version: state.currentConfigVersion,
      issuer: state.currentConfigIssuerId ?? current?.issuerId ?? 'unknown',
      signature_validity: signatureValidity, expires_at_utc: expiresAt,
      expiry_countdown_seconds: expiryCountdownSeconds, hash_fingerprint: current?.hash ?? '',
      full_diff_from_previous: diffConfigPayloads(previousPayload, currentPayload),
      integrity_status: integrityStatus, ledger_integrity: ledgerIntegrity
    });
  }
  if (url.pathname === '/v1/config/diff-preview' && method === 'GET') {
    if (!['viewer', 'operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    }
    const ledger = await readConfigLedgerOnD1(db);
    const state = await getConfigRuntimeStateOnD1(db);
    const current = ledger.find(item => item.configSeq === state.currentConfigSeq);
    const requestedSeq = Number(url.searchParams.get('targetConfigSeq'));
    const hasRequestedTarget = url.searchParams.has('targetConfigSeq') && Number.isInteger(requestedSeq);
    const target = (hasRequestedTarget ? ledger.find(item => item.configSeq === requestedSeq) : undefined)
      ?? [...ledger].sort((a, b) => b.configSeq - a.configSeq).find(item => item.configSeq !== state.currentConfigSeq)
      ?? current;
    const currentPayload = current?.payload && typeof current.payload === 'object'
      ? current.payload as Record<string, unknown> : {};
    const targetPayload = target?.payload && typeof target.payload === 'object'
      ? target.payload as Record<string, unknown> : currentPayload;
    return json({
      current_config_seq: current?.configSeq ?? 0,
      target_config_seq: target?.configSeq ?? current?.configSeq ?? 0,
      ...diffConfigPayloads(currentPayload, targetPayload),
      hash_fingerprint: target?.hash ?? ''
    });
  }
  if (url.pathname === '/v1/config/ledger' && method === 'GET') {
    if (!['operator', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    return json(await readConfigLedgerOnD1(db));
  }
  if (url.pathname === '/v1/security/sensitive-policy' && method === 'GET') {
    if (!['operator', 'admin', 'auditor'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    return json(await readSensitivePolicyOnD1(db));
  }
  if (url.pathname === '/v1/security/sensitive-policy/update' && method === 'POST') {
    if (effectiveRole !== 'admin') { await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'security.sensitive_policy.update', 'role_denied'); return json({ error_code: 'RBAC_DENIED', required_role: 'admin', user_role: effectiveRole }, 403); }
    if (!requiresRecentReauth()) { await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'security.sensitive_policy.update', 'reauth_required'); return json({ error_code: 'REAUTH_REQUIRED', required_role: 'admin', user_role: effectiveRole,
      message: 'Re-authentication is required for this sensitive action.' }, 403); }
    let payload: Record<string, unknown> = {};
    try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>; }
    catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const windowMinutes = Number(payload.reauth_window_minutes);
    if (!Number.isFinite(windowMinutes) || windowMinutes < 1) {
      return json({ error_code: 'VALIDATION_ERROR', message: 'reauth_window_minutes must be >= 1.' }, 400);
    }
    return json(await updateSensitivePolicyOnD1(db, {
      reauth_window_minutes: Math.max(1, Math.trunc(windowMinutes)),
      require_2fa_override: Boolean(payload.require_2fa_override)
    }));
  }
  if (url.pathname === '/v1/security/device-credential-issuances' && method === 'GET') {
    if (!['operator', 'admin', 'auditor'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    const deviceId = url.searchParams.get('deviceId')?.trim() || null;
    const rawLimit = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.trunc(rawLimit) || 200)) : 200;
    return json(await listRecentDeviceCredentialIssuancesOnD1(db, deviceId, limit));
  }
  if (url.pathname === '/v1/security/events' && method === 'GET') {
    if (!['operator', 'admin', 'auditor'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    const rawWindow = url.searchParams.get('window');
    const window = rawWindow === '15m' || rawWindow === '24h' ? rawWindow : '1h';
    return json(await listSecurityEventsOnD1(db, window));
  }
  if (url.pathname === '/v1/security/roles' && method === 'GET') {
    if (effectiveRole === 'agent') return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    return json(listSecurityRolesOnD1());
  }
  if (url.pathname === '/v1/security/permissions-matrix' && method === 'GET') {
    if (effectiveRole === 'agent') return json({ error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole }, 403);
    const matrix = readSecurityPermissionsMatrixOnD1();
    if (effectiveRole === 'admin' || effectiveRole === 'auditor') {
      return json({ ...matrix, visibility: 'full', scoped_role: null });
    }
    const scoped = matrix.rows.find(row => row.role === effectiveRole);
    return json({
      rows: scoped ? [{ ...scoped, sensitive_actions: [] }] : [],
      source: matrix.source, updated_at_utc: matrix.updated_at_utc,
      visibility: 'restricted', scoped_role: effectiveRole
    });
  }
  if (url.pathname === '/v1/rbac/effective-permissions' && method === 'GET') {
    const requested = url.searchParams.get('user_id')?.trim() || user.user_id;
    if (effectiveRole !== 'admin' && requested.toLowerCase() !== user.user_id.toLowerCase()) {
      return json({ error_code: 'RBAC_DENIED', message: 'Only admins can inspect permissions for other users.' }, 403);
    }
    const targetUser = requested.toLowerCase() === user.user_id.toLowerCase()
      ? user : await findAuthUserRecordByUserId(db, requested);
    const role = targetUser
      ? await resolveAssignedRoleForUserOnD1(db, requested, targetUser.role)
      : 'viewer';
    return json({ user_id: requested, role, permissions: readPermissionsForRoleOnD1(role), source: 'control_plane_rbac' });
  }
  if (url.pathname.startsWith('/v1/rbac/')) {
    if (url.pathname === '/v1/rbac/assignments' && method === 'GET') {
      if (!['operator', 'admin', 'auditor'].includes(effectiveRole)) {
        return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
      }
      const includeExpired = url.searchParams.get('include_expired') === 'true';
      return json(await listRbacAssignmentsOnD1(db, includeExpired));
    }
    if (url.pathname === '/v1/rbac/assign' && method === 'POST') {
      if (effectiveRole !== 'admin') { await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rbac.assign', 'role_denied'); return json({ error_code: 'RBAC_DENIED', required_role: 'admin', user_role: effectiveRole }, 403); }
      if (!requiresRecentReauth()) { await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rbac.assign', 'reauth_required'); return json({ error_code: 'REAUTH_REQUIRED', required_role: 'admin', user_role: effectiveRole,
        message: 'Re-authentication is required for this sensitive action.' }, 403); }
      let payload: Record<string, unknown> = {};
      try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>; }
      catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
      const userId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
      const role = typeof payload.role === 'string' ? payload.role : '';
      const scope = typeof payload.scope === 'string' ? payload.scope : '';
      const scopeId = typeof payload.scope_id === 'string' ? payload.scope_id.trim() : '';
      const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
      const expiresAt = typeof payload.expires_at === 'string' ? payload.expires_at.trim() : '';
      if (!userId || !scopeId || !rbacRoles.has(role as RbacRole) || !rbacScopes.has(scope as RbacScope)
        || (expiresAt && !Number.isFinite(Date.parse(expiresAt)))) {
        return json({ error_code: 'VALIDATION_ERROR', message: 'user_id, role, scope and scope_id are required; expiry must be a valid date.' }, 400);
      }
      const assignment = await assignRbacRoleOnD1(db, {
        user_id: userId, role: role as RbacRole, scope: scope as RbacScope, scope_id: scopeId,
        assigned_by: user.user_id, ...(reason ? { reason } : {}), ...(expiresAt ? { expires_at: expiresAt } : {})
      });
      await appendOperatorAuditEventOnD1(db, user.user_id, 'rbac.assign', 'rbac.assignment', {
        user_id: userId, role, scope, scope_id: scopeId, result: 'ALLOWED'
      });
      return json({ ok: true, assignment });
    }
    if (url.pathname === '/v1/rbac/revoke' && method === 'POST') {
      if (effectiveRole !== 'admin') { await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rbac.revoke', 'role_denied'); return json({ error_code: 'RBAC_DENIED', required_role: 'admin', user_role: effectiveRole }, 403); }
      if (!requiresRecentReauth()) { await recordOperatorAccessDenial(db, user.user_id, effectiveRole, 'rbac.revoke', 'reauth_required'); return json({ error_code: 'REAUTH_REQUIRED', required_role: 'admin', user_role: effectiveRole,
        message: 'Re-authentication is required for this sensitive action.' }, 403); }
      let payload: Record<string, unknown> = {};
      try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>; }
      catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
      const userId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
      const role = typeof payload.role === 'string' ? payload.role : '';
      const scope = typeof payload.scope === 'string' ? payload.scope : '';
      const scopeId = typeof payload.scope_id === 'string' ? payload.scope_id.trim() : '';
      if (!userId || !scopeId || !rbacRoles.has(role as RbacRole) || !rbacScopes.has(scope as RbacScope)) {
        return json({ error_code: 'VALIDATION_ERROR', message: 'user_id, role, scope and scope_id are required.' }, 400);
      }
      const removed = await revokeRbacRoleOnD1(db, {
        user_id: userId, role: role as RbacRole, scope: scope as RbacScope, scope_id: scopeId
      });
      await appendOperatorAuditEventOnD1(db, user.user_id, 'rbac.revoke', 'rbac.assignment', {
        user_id: userId, role, scope, scope_id: scopeId, result: removed > 0 ? 'ALLOWED' : 'UNKNOWN'
      });
      return json({ ok: true, removed });
    }
    return json({ error: 'Route not yet migrated' }, 501);
  }
  if (url.pathname === '/v1/audit/metrics' && method === 'GET') {
    if (!['auditor', 'admin', 'operator'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    return json(await readAuditMetricsOnD1(db));
  }
  if (url.pathname === '/v1/audit/decision-traces' && method === 'GET') {
    if (!['auditor', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'auditor', user_role: effectiveRole }, 403);
    }
    const rawLimit = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(5000, Math.trunc(rawLimit))) : 200;
    return json(await listDecisionTracesOnD1(db, limit));
  }
  if (url.pathname === '/v1/audit/replay/verify' && method === 'POST') {
    if (!['auditor', 'admin'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'auditor', user_role: effectiveRole }, 403);
    }
    let payload: Record<string, unknown> = {};
    try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>; }
    catch { return json({ error: 'trace_id_required' }, 400); }
    const traceId = typeof payload.trace_id === 'string' ? payload.trace_id.trim() : '';
    if (!traceId) return json({ error: 'trace_id_required' }, 400);
    return json(await verifyDecisionTraceOnD1(db, traceId, env.CONTROL_PLANE_SIGNING_PUBLIC_KEY_PEM ?? ''));
  }
  if (url.pathname === '/v1/audit/alerts' && method === 'GET') {
    if (!['auditor', 'admin', 'operator'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'auditor', user_role: effectiveRole }, 403);
    }
    const rawLimit = Number(url.searchParams.get('limit') ?? 200);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(5000, Math.trunc(rawLimit))) : 200;
    const includeHistory = (url.searchParams.get('include_history') ?? 'false').toLowerCase() === 'true';
    return json(includeHistory
      ? await readAuditAlertHistoryOnD1(db, limit)
      : await readActiveAuditAlertsOnD1(db, limit));
  }
  const resolveAlertMatch = /^\/v1\/audit\/alerts\/([a-z0-9]+)\/resolve$/.exec(url.pathname);
  if (resolveAlertMatch && method === 'POST') {
    if (!['admin', 'operator'].includes(effectiveRole)) {
      return json({ error_code: 'RBAC_DENIED', required_role: 'operator', user_role: effectiveRole }, 403);
    }
    const alertId = (resolveAlertMatch[1] ?? '').trim();
    if (!alertId) return json({ error: 'alert_id_required' }, 400);
    const resolved = await resolveAuditAlertOnD1(db, alertId);
    if (!resolved) return json({ error: 'alert_not_found' }, 404);
    return json(resolved);
  }
  if (url.pathname === '/v1/audit/outbox/dispatch' && method === 'POST') {
    if (effectiveRole !== 'admin') {
      return json({ error_code: 'RBAC_DENIED', required_role: 'admin', user_role: effectiveRole }, 403);
    }
    const rawMax = Number(url.searchParams.get('max') ?? 100);
    const max = Number.isFinite(rawMax) ? Math.max(1, Math.min(5000, Math.trunc(rawMax))) : 100;
    return json(await dispatchAuditOutboxOnD1(db, max));
  }
  if (url.pathname === '/v1/audit/outbox/status' && method === 'GET') {
    if (effectiveRole !== 'admin') {
      return json({ error_code: 'RBAC_DENIED', required_role: 'admin', user_role: effectiveRole }, 403);
    }
    return json(await getAuditOutboxStatusOnD1(db));
  }
  if (url.pathname.startsWith('/v1/audit/')) {
    if (effectiveRole !== 'admin') {
      return json({ error_code: 'RBAC_DENIED', required_role: 'admin', user_role: effectiveRole,
        message: 'You do not have permission to execute this action.' }, 403);
    }
    if (url.pathname === '/v1/audit/events' && method === 'GET') return json(await readConfigLedgerOnD1(db));
    if (method === 'GET' && ['/v1/audit/events', '/v1/audit/rollout-events', '/v1/audit/ledger-view'].includes(url.pathname)) {
      const rawLimit = Number(url.searchParams.get('limit') ?? (url.pathname.endsWith('ledger-view') ? 500 : 200));
      const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(1000, Math.trunc(rawLimit))) : 200;
      let events = await listOperatorAuditEventsOnD1(db, limit);
      if (url.pathname.endsWith('/ledger-view')) {
        const actor = url.searchParams.get('actor')?.trim() ?? '';
        const action = url.searchParams.get('action')?.trim() ?? '';
        const from = Date.parse(url.searchParams.get('from') ?? '');
        const to = Date.parse(url.searchParams.get('to') ?? '');
        const rows = events.map(event => {
          const metadata = event.metadata ?? {};
          const read = (key: string): string | undefined => typeof metadata[key] === 'string' ? metadata[key] as string : undefined;
          return {
            action: event.action, actor: event.actorId, timestamp: event.occurredAtUtc,
            cohort: read('cohort') ?? read('cohortId') ?? read('targetCohort') ?? 'n/a',
            previous_state: read('from') ?? read('fromState') ?? read('previousState') ?? 'n/a',
            resulting_state: read('to') ?? read('toState') ?? read('resultingState') ?? 'n/a',
            correlation_id: read('correlation_id') ?? event.eventId
          };
        }).filter(row => (!actor || row.actor === actor) && (!action || row.action === action)
          && (!Number.isFinite(from) || Date.parse(row.timestamp) >= from)
          && (!Number.isFinite(to) || Date.parse(row.timestamp) <= to))
          .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
        return json(rows);
      }
      return json(url.pathname.endsWith('/rollout-events') ? events.reverse() : events);
    }
    return json({ error: 'Route not yet migrated' }, 501);
  }

  const selfServiceRoutes = [
    ['GET', '/v1/me'],
    ['PATCH', '/v1/me/profile'],
    ['GET', '/v1/me/organizations'],
    ['GET', '/v1/me/devices']
  ] as const;
  const selfDeviceAction = /^\/v1\/me\/devices\/[^/]+\/(revoke|unlink)$/.test(url.pathname) && method === 'POST';
  const isSelfService = selfServiceRoutes.some(([allowedMethod, path]) =>
    method === allowedMethod && url.pathname === path
  ) || selfDeviceAction;
  const selfServiceRoles = new Set(['viewer', 'developer', 'operator', 'admin', 'auditor']);
  if (isSelfService && !selfServiceRoles.has(effectiveRole)) {
    return json({
      error_code: 'RBAC_DENIED', required_role: 'viewer', user_role: effectiveRole,
      message: 'You do not have permission to execute this action.'
    }, 403);
  }

  if (url.pathname.startsWith('/v1/admin/')) {
    if (effectiveRole !== 'admin') return json({ error_code: 'RBAC_DENIED', message: 'Admin role required.' }, 403);

    if (url.pathname === '/v1/admin/accounts/primary-email' && method === 'PATCH') {
      let payload: Record<string, unknown> = {};
      try {
        const parsed: unknown = await request.json();
        if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
      } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
      const userId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
      const newEmail = typeof payload.primary_email === 'string' ? payload.primary_email.trim().toLowerCase() : '';
      if (!userId || !newEmail || !newEmail.includes('@')) {
        return json({ error_code: 'VALIDATION_ERROR', message: 'user_id and a valid primary_email are required.' }, 400);
      }
      const targetUser = await findAuthUserRecordByUserId(db, userId);
      if (!targetUser) return json({ error_code: 'ACCOUNT_NOT_FOUND', message: 'Account profile was not found.' }, 404);
      const target = await getAccount(db, targetUser.account_id) ?? await getAccountByPrimaryEmail(db, userId);
      if (!target) return json({ error_code: 'ACCOUNT_NOT_FOUND', message: 'Account profile was not found.' }, 404);
      const conflict = await getAccountByPrimaryEmail(db, newEmail);
      if (conflict && conflict.accountId !== target.accountId) {
        await upsertAccount(db, {
          ...conflict, primaryEmail: `displaced-${conflict.accountId}@porta.internal`,
          updatedAt: new Date().toISOString()
        });
      }
      const updated = { ...target, primaryEmail: newEmail, updatedAt: new Date().toISOString() };
      await upsertAccount(db, updated);
      return json({ ok: true, account: updated });
    }

    const adminAccountMatch = /^\/v1\/admin\/accounts\/([^/]+)$/.exec(url.pathname);
    if (adminAccountMatch && method === 'GET') {
      const accountId = decodeURIComponent(adminAccountMatch[1] ?? '');
      const target = await getAccount(db, accountId);
      if (!target) return json({ error_code: 'ACCOUNT_NOT_FOUND', message: 'Account profile was not found.' }, 404);
      const memberships = await listMembershipsForAccount(db, accountId);
      const membershipViews = await Promise.all(memberships.map(async membership => ({
        membership, organization: await getOrganization(db, membership.orgId)
      })));
      return json({
        account: target, memberships: membershipViews,
        devices: await listDeviceProfilesForAccount(db, accountId),
        consents: await listConsentRecordsForAccount(db, accountId)
      });
    }

    const adminDevicesMatch = /^\/v1\/admin\/accounts\/([^/]+)\/devices$/.exec(url.pathname);
    if (adminDevicesMatch && method === 'GET') {
      const accountId = decodeURIComponent(adminDevicesMatch[1] ?? '');
      if (!await getAccount(db, accountId)) return json({ error_code: 'ACCOUNT_NOT_FOUND', message: 'Account profile was not found.' }, 404);
      return json(await listDeviceProfilesForAccount(db, accountId));
    }

    const adminDeviceAction = /^\/v1\/admin\/accounts\/([^/]+)\/devices\/([^/]+)\/(revoke|unlink)$/.exec(url.pathname);
    if (adminDeviceAction && method === 'POST') {
      const accountId = decodeURIComponent(adminDeviceAction[1] ?? '');
      const deviceId = decodeURIComponent(adminDeviceAction[2] ?? '');
      const device = await getDeviceProfile(db, deviceId);
      if (!device || device.currentAccountId !== accountId) {
        return json({ error_code: 'DEVICE_NOT_FOUND', message: 'Device not found for this account.' }, 404);
      }
      const now = new Date().toISOString();
      const updated: DeviceProfile = adminDeviceAction[3] === 'revoke'
        ? { ...device, status: 'revoked', revokedAt: device.revokedAt ?? now, updatedAt: now }
        : { ...device, status: 'unlinked', orgId: null, currentAccountId: null, lastSeenAt: now, updatedAt: now };
      await upsertDeviceProfile(db, updated);
      return json({ ok: true, device: updated });
    }

    const adminOrganizationMatch = /^\/v1\/admin\/organizations\/([^/]+)$/.exec(url.pathname);
    if (adminOrganizationMatch && method === 'GET') {
      const orgId = decodeURIComponent(adminOrganizationMatch[1] ?? '');
      const organization = await getOrganization(db, orgId);
      if (!organization) return json({ error_code: 'ORGANIZATION_NOT_FOUND', message: 'Organization profile was not found.' }, 404);
      const memberships = await listMembershipsForOrganization(db, orgId);
      const membershipViews = await Promise.all(memberships.map(async membership => ({
        membership, account: await getAccount(db, membership.accountId)
      })));
      return json({
        organization, memberships: membershipViews,
        devices: await listDeviceProfilesForOrganization(db, orgId),
        consents: (await Promise.all(memberships.map(m => listConsentRecordsForAccount(db, m.accountId)))).flat()
          .filter(consent => consent.orgId === orgId)
      });
    }
    return json({ error: 'Route not yet migrated' }, 501);
  }

  if (!account) return json({ error_code: 'SESSION_REQUIRED', message: 'This endpoint requires an account session.' }, 401);

  if (url.pathname === '/v1/me' && method === 'GET') {
    const memberships = await listMembershipsForAccount(db, account.accountId);
    const organizations = await Promise.all(memberships.map(async membership => ({
      membership, organization: await getOrganization(db, membership.orgId)
    })));
    const devices = await listDeviceProfilesForAccount(db, account.accountId);
    const consents = await listConsentRecordsForAccount(db, account.accountId);
    return json({ account, organizations, devices, consents });
  }

  if (url.pathname === '/v1/me/profile' && method === 'PATCH') {
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const displayName = typeof payload.display_name === 'string' ? payload.display_name.trim() : user.display_name;
    if (!displayName) return json({ error_code: 'VALIDATION_ERROR', message: 'display_name is required.' }, 400);
    let avatarUrl: string | null = user.avatar_url ?? null;
    if (payload.avatar_url === null) avatarUrl = null;
    else if (typeof payload.avatar_url === 'string') {
      const value = payload.avatar_url.trim();
      if (value) {
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('invalid protocol');
        } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'avatar_url must be http/https URL.' }, 400); }
        avatarUrl = value;
      } else avatarUrl = null;
    }
    const updated = await updateAuthUserRecord(db, {
      user_id: user.user_id, display_name: displayName, avatar_url: avatarUrl,
      updated_at: new Date().toISOString()
    });
    if (!updated) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 404);
    let primaryEmail = account.primaryEmail;
    const requestedEmail = typeof payload.primary_email === 'string'
      ? payload.primary_email.trim().toLowerCase() : '';
    if (requestedEmail && requestedEmail.includes('@') && requestedEmail !== account.primaryEmail) {
      const conflict = await getAccountByPrimaryEmail(db, requestedEmail);
      if (conflict && conflict.accountId !== account.accountId) {
        const now = new Date().toISOString();
        await upsertAccount(db, {
          ...conflict, primaryEmail: `displaced-${conflict.accountId}@porta.internal`, updatedAt: now
        });
      }
      primaryEmail = requestedEmail;
    }
    const updatedAccount: AccountProfile = {
      ...account, displayName, avatarUrl, primaryEmail, updatedAt: new Date().toISOString()
    };
    await upsertAccount(db, updatedAccount);
    return json({ ok: true, account: updatedAccount });
  }

  if (url.pathname === '/v1/me/organizations' && method === 'GET') {
    const memberships = await listMembershipsForAccount(db, account.accountId);
    return json(await Promise.all(memberships.map(async membership => ({
      membership, organization: await getOrganization(db, membership.orgId)
    }))));
  }

  if (url.pathname === '/v1/me/devices' && method === 'GET') {
    return json(await listDeviceProfilesForAccount(db, account.accountId));
  }

  const deviceMatch = /^\/v1\/me\/devices\/([^/]+)\/(revoke|unlink)$/.exec(url.pathname);
  if (deviceMatch && method === 'POST') {
    const deviceId = decodeURIComponent(deviceMatch[1] ?? '');
    if (!deviceId) return json({ error_code: 'VALIDATION_ERROR', message: 'deviceId is required.' }, 400);
    const device = await getDeviceProfile(db, deviceId);
    if (!device || device.currentAccountId !== account.accountId) {
      return json({ error_code: 'DEVICE_NOT_FOUND', message: 'Device not found for this account.' }, 404);
    }
    const now = new Date().toISOString();
    const updated: DeviceProfile = deviceMatch[2] === 'revoke'
      ? { ...device, status: 'revoked', revokedAt: device.revokedAt ?? now, updatedAt: now }
      : { ...device, status: 'unlinked', orgId: null, currentAccountId: null, lastSeenAt: now, updatedAt: now };
    await upsertDeviceProfile(db, updated);
    return json({ ok: true, device: updated });
  }

  return null;
}
