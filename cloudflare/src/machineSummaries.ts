import type { D1Database } from './sentReports.js';
import { getDeviceProfile, upsertDeviceProfile } from './devices.js';
import { getAccount, getOrganization, listMembershipsForAccount } from './identityStores.js';
import { appendGrowthEventOnD1 } from './growthEvents.js';
import type { DeviceProfile } from '@porta/api-contracts';

export type MachineSummary = Record<string, unknown> & {
  machineId: string; machineName: string; userName: string; agentVersion: string;
  schemaVersion: string; policyVersion: string; reportedAtUtc: string;
  agentRunning: boolean; userSessionConnected: boolean; activityDetected: boolean;
  captureContext: string; keyboardSignalActive: boolean; mouseSignalActive: boolean;
  backendConnected: boolean; localApiAuthReady: boolean; dbMigrationFailed: boolean;
  focusEpisodeQuality: number; focusEpisodeSeconds: number; focusEpisodeState: string;
  deepWorkActive: boolean; pressureLevel: number; pressureConfidence: number;
  overloadActive: boolean; breakNeeded: boolean; calibrationStage: string;
  trustTier: string; modelConfidence: number; partialData: boolean;
  missingMajorChannels: string[];
};

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const optionalString = (v: unknown): boolean => v === undefined || v === null || typeof v === 'string';

export function normalizeMachineSummary(value: unknown): MachineSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const p = value as Record<string, unknown>;
  const requiredStrings = ['machineId','machineName','userName','agentVersion','schemaVersion','policyVersion','reportedAtUtc','captureContext','calibrationStage','trustTier'];
  if (!requiredStrings.every(k => nonEmpty(p[k]))) return null;
  const requiredBooleans = ['agentRunning','userSessionConnected','activityDetected','keyboardSignalActive','mouseSignalActive','backendConnected','localApiAuthReady','dbMigrationFailed','deepWorkActive','overloadActive','breakNeeded','partialData'];
  if (!requiredBooleans.every(k => typeof p[k] === 'boolean')) return null;
  const requiredNumbers = ['focusEpisodeQuality','focusEpisodeSeconds','pressureLevel','pressureConfidence','modelConfidence'];
  if (!requiredNumbers.every(k => finite(p[k]))) return null;
  if (!Array.isArray(p.missingMajorChannels) || !p.missingMajorChannels.every(x => typeof x === 'string')) return null;
  const optionalStrings = ['deviceId','accountId','orgId','lastActivityUtc','userAgentHeartbeatUtc','userAgentStartupSource','userAgentStartupState','userAgentLastLaunchReason','ownershipWarning','captureFailureReason','lastError','focusEpisodeReasonCode','focusEpisodeReasonText','attentionSegmentReasonCode','attentionSegmentReasonText','breakPendingKind','breakPendingAction','breakPendingReasonCode','userAgentCaptureFailureCode','watchdogLaunchFailureCode','userAgentSelfTestState','userAgentSelfTestErrorCode','userAgentLogTail','windowsUpdateStatus','userAgentSessionConnectState','focusAppIdentity','focusAppLabel'];
  if (!optionalStrings.every(k => optionalString(p[k]))) return null;
  for (const k of ['userAgentHeartbeatAgeSeconds','lastAcceptedInputAgeSeconds','userAgentHeartbeatWriteFailureCount','signalQualityScore']) {
    if (p[k] !== undefined && p[k] !== null && !finite(p[k])) return null;
  }
  const kind = typeof p.attentionSegmentKind === 'string' ? p.attentionSegmentKind.toLowerCase() : 'focus';
  const validKinds = ['focus','context_excursion','off_task_distraction','fragmentation_distraction','away'];
  const stateRaw = typeof p.focusEpisodeState === 'string' ? p.focusEpisodeState : p.continuityState;
  const state = typeof stateRaw === 'string' ? stateRaw.trim().toLowerCase() : '';
  if (!['keep','pause','decay','reset'].includes(state)) return null;
  const breakValue = p.breakPendingKind ?? p.breakPendingAction;
  let breakKind: string | null = null;
  if (breakValue === 'short_break' || breakValue === 'stretch_break_suggestion') breakKind = 'short_break';
  if (breakValue === 'long_break' || breakValue === 'break_suggestion') breakKind = 'long_break';
  const quality = finite(p.focusEpisodeQuality) ? p.focusEpisodeQuality : (finite(p.taskContinuityScore) ? p.taskContinuityScore : null);
  const seconds = finite(p.focusEpisodeSeconds) ? p.focusEpisodeSeconds : (finite(p.taskContinuitySeconds) ? p.taskContinuitySeconds : null);
  const pressure = finite(p.pressureLevel) ? p.pressureLevel : (finite(p.overloadLikelihood) ? p.overloadLikelihood : null);
  const confidence = finite(p.pressureConfidence) ? p.pressureConfidence : (finite(p.modelConfidence) ? p.modelConfidence : null);
  if (quality === null || seconds === null || pressure === null || confidence === null) return null;
  const normalizedOptional = (v: unknown, max?: number): string | null | undefined => {
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (typeof v !== 'string') return undefined;
    const trimmed = v.trim();
    return trimmed ? (max ? trimmed.slice(0,max) : trimmed) : null;
  };
  const canonical = {
    ...p,
    deviceId: normalizedOptional(p.deviceId) ?? undefined,
    accountId: normalizedOptional(p.accountId) ?? undefined,
    orgId: normalizedOptional(p.orgId) ?? undefined,
    lastActivityUtc: normalizedOptional(p.lastActivityUtc) ?? undefined,
    userAgentHeartbeatUtc: normalizedOptional(p.userAgentHeartbeatUtc) ?? undefined,
    userAgentStartupSource: normalizedOptional(p.userAgentStartupSource) ?? undefined,
    userAgentStartupState: normalizedOptional(p.userAgentStartupState) ?? undefined,
    userAgentLastLaunchReason: normalizedOptional(p.userAgentLastLaunchReason) ?? undefined,
    ownershipWarning: normalizedOptional(p.ownershipWarning) ?? undefined,
    captureFailureReason: normalizedOptional(p.captureFailureReason) ?? undefined,
    lastError: normalizedOptional(p.lastError) ?? undefined,
    focusEpisodeReasonCode: normalizedOptional(p.focusEpisodeReasonCode) ?? undefined,
    focusEpisodeReasonText: normalizedOptional(p.focusEpisodeReasonText) ?? undefined,
    attentionSegmentReasonCode: normalizedOptional(p.attentionSegmentReasonCode) ?? undefined,
    attentionSegmentReasonText: normalizedOptional(p.attentionSegmentReasonText) ?? undefined,
    breakPendingAction: normalizedOptional(p.breakPendingAction) ?? undefined,
    breakPendingReasonCode: normalizedOptional(p.breakPendingReasonCode) ?? undefined,
    userAgentCaptureFailureCode: normalizedOptional(p.userAgentCaptureFailureCode),
    watchdogLaunchFailureCode: normalizedOptional(p.watchdogLaunchFailureCode),
    userAgentSelfTestState: normalizedOptional(p.userAgentSelfTestState),
    userAgentSelfTestErrorCode: normalizedOptional(p.userAgentSelfTestErrorCode),
    userAgentLogTail: normalizedOptional(p.userAgentLogTail,8000),
    windowsUpdateStatus: normalizedOptional(p.windowsUpdateStatus,2000),
    userAgentSessionConnectState: normalizedOptional(p.userAgentSessionConnectState,64),
    focusAppIdentity: normalizedOptional(p.focusAppIdentity,32),
    focusAppLabel: normalizedOptional(p.focusAppLabel,40),
    machineId: (p.machineId as string).trim(), machineName: (p.machineName as string).trim(),
    userName: (p.userName as string).trim(), agentVersion:(p.agentVersion as string).trim(),
    schemaVersion:(p.schemaVersion as string).trim(),policyVersion:(p.policyVersion as string).trim(),
    captureContext:(p.captureContext as string).trim(),calibrationStage:(p.calibrationStage as string).trim(),
    trustTier:(p.trustTier as string).trim(),reportedAtUtc: (p.reportedAtUtc as string).trim(),
    focusEpisodeQuality: quality, focusEpisodeSeconds: seconds, focusEpisodeState: state,
    attentionSegmentKind: validKinds.includes(kind) ? kind : 'focus',
    attentionSegmentSeconds: finite(p.attentionSegmentSeconds) ? p.attentionSegmentSeconds : 0,
    distractionEpisodeActive: typeof p.distractionEpisodeActive === 'boolean' ? p.distractionEpisodeActive : ['off_task_distraction','fragmentation_distraction'].includes(kind),
    distractionEpisodeSeconds: finite(p.distractionEpisodeSeconds) ? p.distractionEpisodeSeconds : (p.distractionEpisodeActive === true ? (finite(p.attentionSegmentSeconds) ? p.attentionSegmentSeconds : 0) : 0),
    pressureLevel: pressure, pressureConfidence: confidence,
    overloadLikelihood: finite(p.overloadLikelihood) ? p.overloadLikelihood : pressure,
    breakPendingKind: breakKind, breakNeeded: p.breakNeeded === true || breakKind !== null,
    taskContinuityScore: finite(p.taskContinuityScore) ? p.taskContinuityScore : quality,
    taskContinuitySeconds: finite(p.taskContinuitySeconds) ? p.taskContinuitySeconds : seconds,
    continuityState: typeof p.continuityState === 'string' && ['keep','pause','decay','reset'].includes(p.continuityState.trim().toLowerCase()) ? p.continuityState.trim().toLowerCase() : state
  };
  return canonical as unknown as MachineSummary;
}

export async function saveMachineSummary(db: D1Database, report: MachineSummary): Promise<void> {
  await db.prepare(`INSERT INTO machine_summaries
    (machine_id,machine_name,user_name,reported_at_utc,trust_tier,calibration_stage,capture_context,last_activity_utc,payload_json,updated_at_utc)
    VALUES (?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(machine_id) DO UPDATE SET machine_name=excluded.machine_name,user_name=excluded.user_name,
    reported_at_utc=excluded.reported_at_utc,trust_tier=excluded.trust_tier,calibration_stage=excluded.calibration_stage,
    capture_context=excluded.capture_context,last_activity_utc=excluded.last_activity_utc,
    payload_json=excluded.payload_json,updated_at_utc=excluded.updated_at_utc`)
    .bind(report.machineId,report.machineName,report.userName,report.reportedAtUtc,report.trustTier,
      report.calibrationStage,report.captureContext,typeof report.lastActivityUtc==='string'?report.lastActivityUtc:null,
      JSON.stringify(report),new Date().toISOString()).run();
}

export async function reconcileSummaryDevice(db: D1Database, report: MachineSummary, trusted: boolean): Promise<DeviceProfile | null> {
  const id = typeof report.deviceId === 'string' ? report.deviceId : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return null;
  const existing = await getDeviceProfile(db,id);
  const stampRaw = report.reportedAtUtc;
  const parsed = Date.parse(stampRaw);
  const stamp = Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
  if (existing) {
    const updated: DeviceProfile = {...existing,machineName:report.machineName,
      deviceDisplayName:existing.deviceDisplayName===existing.machineName?report.machineName:existing.deviceDisplayName,
      agentVersion:report.agentVersion,platform:existing.platform||'unknown',
      lastSeenAt:Date.parse(existing.lastSeenAt)>=Date.parse(stamp)?existing.lastSeenAt:stamp,updatedAt:new Date().toISOString()};
    await upsertDeviceProfile(db,updated);
    return updated;
  }
  const accountId = trusted && typeof report.accountId==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(report.accountId) ? report.accountId : null;
  const orgId = trusted && typeof report.orgId==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(report.orgId) ? report.orgId : null;
  let canLink=false;
  if(accountId&&orgId){
    const [account,org,memberships]=await Promise.all([getAccount(db,accountId),getOrganization(db,orgId),listMembershipsForAccount(db,accountId)]);
    canLink=!!account&&!!org&&memberships.some(m=>m.orgId===orgId&&m.status==='active');
  }
  const profile: DeviceProfile = {
    deviceId:id,orgId:canLink?orgId:null,machineName:report.machineName,deviceDisplayName:report.machineName,
    platform:'unknown',agentVersion:report.agentVersion,status:canLink?'active':'unlinked',firstSeenAt:stamp,lastSeenAt:stamp,
    currentAccountId:canLink?accountId:null,revokedAt:null,createdAt:stamp,updatedAt:stamp
  };
  // Account attribution is allowed only when the device credential is valid and the account/org
  // relationship is independently verified by D1 membership state.
  await upsertDeviceProfile(db,profile);
  if(canLink&&accountId&&orgId){
    await appendGrowthEventOnD1(db,{eventKey:`device_linked:${id}:${accountId}:${orgId}:${stamp}`,
      eventType:'device_linked',accountId,userId:null,deviceId:id,orgId,occurredAtUtc:stamp,
      source:'telemetry_backfill',metadata:{machineName:profile.machineName,platform:profile.platform}});
  }
  return profile;
}

const lastUptimeSampleMs = new Map<string,number>();
export async function appendUptimeSampleOnD1(db:D1Database,report:MachineSummary):Promise<void>{
 const previous=lastUptimeSampleMs.get(report.machineId)??0;
 if(Date.now()-previous<5*60*1000)return;
 lastUptimeSampleMs.set(report.machineId,Date.now());
 try{
  await db.prepare(`INSERT OR IGNORE INTO machine_uptime_samples
   (machine_id,sampled_at_utc,agent_running,user_session_connected,activity_detected)
   VALUES(?,?,?,?,?)`).bind(report.machineId,report.reportedAtUtc,report.agentRunning?1:0,
    report.userSessionConnected?1:0,report.activityDetected?1:0).run();
 }catch{/* uptime is best-effort and must not reject machine inventory ingestion */}
}
