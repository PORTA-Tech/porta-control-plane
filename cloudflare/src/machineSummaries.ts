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

function normalizeReasonCode(value:unknown):string|null{
 if(typeof value!=='string')return null;const v=value.trim();return v?v.replace(/-/g,'_').toLowerCase():null;
}
function normalizeReasonText(value:unknown):string|null{
 if(typeof value!=='string')return null;const v=value.trim();return v||null;
}
function formatEpisodeDuration(seconds:number):string{
 const total=Math.max(0,Math.round(seconds));if(total<60)return total+'s';
 const hours=Math.floor(total/3600),minutes=Math.floor((total%3600)/60),secs=total%60;
 if(hours>0)return minutes>0?hours+'h '+minutes+'m':hours+'h';
 return secs>0&&minutes<3?minutes+'m '+secs+'s':minutes+'m';
}
function deriveAttentionReasonCode(explicit:unknown,kind:string):string{
 const v=normalizeReasonCode(explicit);if(v)return v;
 return kind==='away'?'away':kind==='context_excursion'?'context_excursion':
  kind==='off_task_distraction'?'outside_focus_context':kind==='fragmentation_distraction'?'fragmentation_distraction':'steady_focus';
}
function deriveAttentionReasonText(explicit:unknown,kind:string,seconds:number,distractionSeconds:number):string{
 const v=normalizeReasonText(explicit);if(v)return v;
 return kind==='away'?'Away for '+formatEpisodeDuration(seconds)+'.':
  kind==='context_excursion'?'Outside focus context for '+formatEpisodeDuration(seconds)+'.':
  kind==='off_task_distraction'?'Stayed outside focus context for '+formatEpisodeDuration(distractionSeconds||seconds)+'.':
  kind==='fragmentation_distraction'?'Rapid switching / fragmentation for '+formatEpisodeDuration(distractionSeconds||seconds)+'.':
  'Steady focus episode.';
}
function deriveFocusReasonCode(explicit:unknown,state:string,kind:string):string{
 const v=normalizeReasonCode(explicit);if(v)return v;
 if(state==='reset')return kind==='away'?'long_break':kind==='off_task_distraction'||kind==='context_excursion'?'major_context_shift':kind==='fragmentation_distraction'?'instability_reset':'focus_episode_reset';
 if(state==='pause')return kind==='away'?'break_pause':kind==='context_excursion'?'context_excursion':kind==='off_task_distraction'?'outside_focus_context':kind==='fragmentation_distraction'?'focus_unstable':'focus_episode_paused';
 if(state==='decay')return kind==='away'?'extended_break_decay':kind==='context_excursion'?'context_excursion_decay':kind==='off_task_distraction'?'outside_focus_context_decay':kind==='fragmentation_distraction'?'focus_instability':'focus_episode_decay';
 return 'focus_episode_active';
}
function deriveFocusReasonText(explicit:unknown,state:string,kind:string,seconds:number,distractionSeconds:number):string{
 const v=normalizeReasonText(explicit);if(v)return v;
 if(state==='reset')return kind==='away'?'Long break ended the focus episode after '+formatEpisodeDuration(seconds)+' away.':
  kind==='off_task_distraction'?'Major context shift ended the focus episode after '+formatEpisodeDuration(distractionSeconds||seconds)+' outside the focus context.':
  kind==='context_excursion'?'Major context shift ended the focus episode after '+formatEpisodeDuration(seconds)+' outside the focus context.':
  kind==='fragmentation_distraction'?'Sustained instability ended the focus episode after '+formatEpisodeDuration(distractionSeconds||seconds)+'.':'Focus episode ended.';
 if(state==='pause')return kind==='away'?'Focus episode is on hold during a break.':
  kind==='context_excursion'?'Focus episode is preserved during a context excursion.':
  kind==='off_task_distraction'?'Focus episode is on hold while away from the focus context.':
  kind==='fragmentation_distraction'?'Focus episode is paused due to switching instability.':'Focus episode is paused.';
 if(state==='decay')return kind==='away'?'Focus episode is fading during an extended break.':
  kind==='context_excursion'?'Focus episode is decaying during an extended context excursion.':
  kind==='off_task_distraction'?'Focus episode is decaying after extended absence from the focus context.':
  kind==='fragmentation_distraction'?'Focus episode is decaying due to sustained switching instability.':'Focus episode is fading.';
 return 'Focus episode active.';
}

const optionalString = (v: unknown): boolean => v === undefined || v === null || typeof v === 'string';

export function normalizeMachineSummary(value: unknown): MachineSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const p = value as Record<string, unknown>;
  const requiredStrings = ['machineId','machineName','userName','agentVersion','schemaVersion','policyVersion','reportedAtUtc','captureContext','calibrationStage','trustTier'];
  if (!requiredStrings.every(k => nonEmpty(p[k]))) return null;
  const requiredBooleans = ['agentRunning','userSessionConnected','activityDetected','keyboardSignalActive','mouseSignalActive','backendConnected','localApiAuthReady','dbMigrationFailed','deepWorkActive','overloadActive','breakNeeded','partialData'];
  if (!requiredBooleans.every(k => typeof p[k] === 'boolean')) return null;
  if (!finite(p.modelConfidence)) return null;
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
  const attentionKind = validKinds.includes(kind) ? kind : 'focus';
  const attentionSeconds = finite(p.attentionSegmentSeconds) ? p.attentionSegmentSeconds : 0;
  const distractionActive = typeof p.distractionEpisodeActive === 'boolean' ? p.distractionEpisodeActive :
    ['off_task_distraction','fragmentation_distraction'].includes(attentionKind);
  const distractionSeconds = finite(p.distractionEpisodeSeconds) ? p.distractionEpisodeSeconds :
    (distractionActive ? attentionSeconds : 0);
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
    focusEpisodeReasonCode: deriveFocusReasonCode(p.focusEpisodeReasonCode,state,attentionKind),
    focusEpisodeReasonText: deriveFocusReasonText(p.focusEpisodeReasonText,state,attentionKind,attentionSeconds,distractionSeconds),
    attentionSegmentKind: attentionKind, attentionSegmentSeconds: attentionSeconds,
    attentionSegmentReasonCode: deriveAttentionReasonCode(p.attentionSegmentReasonCode,attentionKind),
    attentionSegmentReasonText: deriveAttentionReasonText(p.attentionSegmentReasonText,attentionKind,attentionSeconds,distractionSeconds),
    distractionEpisodeActive: distractionActive, distractionEpisodeSeconds: distractionSeconds,
    pressureLevel: pressure, pressureConfidence: confidence,
    overloadLikelihood: finite(p.overloadLikelihood) ? p.overloadLikelihood : pressure,
    breakPendingKind: breakKind, breakPendingAction: breakKind==='short_break'?'stretch_break_suggestion':breakKind==='long_break'?'break_suggestion':null,
    breakNeeded: p.breakNeeded === true || breakKind !== null,
    taskContinuityScore: finite(p.taskContinuityScore) ? p.taskContinuityScore : quality,
    taskContinuitySeconds: finite(p.taskContinuitySeconds) ? p.taskContinuitySeconds : seconds,
    continuityState: typeof p.continuityState === 'string' && ['keep','pause','decay','reset'].includes(p.continuityState.trim().toLowerCase()) ? p.continuityState.trim().toLowerCase() : state
  };
  return canonical as unknown as MachineSummary;
}

export async function listMachineSummariesOnD1(db: D1Database): Promise<MachineSummary[]> {
  const result = await db.prepare(`SELECT payload_json FROM machine_summaries ORDER BY reported_at_utc DESC`).all<{ payload_json: string }>();
  const summaries: MachineSummary[] = [];
  for (const row of result.results ?? []) {
    try {
      const parsed = JSON.parse(row.payload_json) as unknown;
      const normalized = normalizeMachineSummary(parsed);
      if (normalized) summaries.push(normalized);
    } catch { /* skip corrupt summary rows without exposing stored payloads */ }
  }
  return summaries;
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

export async function reconcileActionEventDeviceOnD1(db:D1Database,input:{
 deviceId:unknown;machineName:unknown;reportedAtUtc:unknown;accountId?:unknown;orgId?:unknown;
}):Promise<DeviceProfile|null>{
 const id=typeof input.deviceId==='string'?input.deviceId.trim():'';
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))return null;
 const existing=await getDeviceProfile(db,id);
 const parsed=typeof input.reportedAtUtc==='string'?Date.parse(input.reportedAtUtc):NaN;
 const stamp=Number.isFinite(parsed)?new Date(parsed).toISOString():new Date().toISOString();
 const machineName=typeof input.machineName==='string'&&input.machineName.trim()?input.machineName.trim():existing?.machineName??id;
 if(existing){
  const updated:DeviceProfile={...existing,machineName,
   deviceDisplayName:existing.deviceDisplayName===existing.machineName?machineName:existing.deviceDisplayName,
   lastSeenAt:Date.parse(existing.lastSeenAt)>=Date.parse(stamp)?existing.lastSeenAt:stamp,updatedAt:new Date().toISOString()};
  await upsertDeviceProfile(db,updated);return updated;
 }
 const accountId=typeof input.accountId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.accountId)?input.accountId:null;
 const orgId=typeof input.orgId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.orgId)?input.orgId:null;
 let canLink=false;
 if(accountId&&orgId){
  const [account,org,memberships]=await Promise.all([getAccount(db,accountId),getOrganization(db,orgId),listMembershipsForAccount(db,accountId)]);
  canLink=!!account&&!!org&&memberships.some(m=>m.orgId===orgId&&m.status==='active');
 }
 const profile:DeviceProfile={deviceId:id,orgId:canLink?orgId:null,machineName,deviceDisplayName:machineName,
  platform:'unknown',agentVersion:'unknown',status:canLink?'active':'unlinked',firstSeenAt:stamp,lastSeenAt:stamp,
  currentAccountId:canLink?accountId:null,revokedAt:null,createdAt:stamp,updatedAt:stamp};
 await upsertDeviceProfile(db,profile);
 if(canLink&&accountId&&orgId)await appendGrowthEventOnD1(db,{eventKey:`device_linked:${id}:${accountId}:${orgId}:${stamp}`,
  eventType:'device_linked',accountId,userId:null,deviceId:id,orgId,occurredAtUtc:stamp,source:'telemetry_backfill',
  metadata:{machineName:profile.machineName,platform:profile.platform}});
 return profile;
}
