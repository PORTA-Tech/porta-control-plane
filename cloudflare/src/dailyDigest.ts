import { getAccount } from './identityStores.js';
import { requireDeviceAuth,allowDeviceAccountAccess } from './deviceAuth.js';
import { appendDigestLogEntryOnD1,wasDigestSentForAccountOnD1,claimDailyDigestSendOnD1,finishDailyDigestSendOnD1 } from './digestLogs.js';
import { buildDigestEmail,type DailyDigestPayload,type DigestMissingField } from './digestEmailBuilder.js';
import { getUserHistoryOnD1,recomputeUserHistoryOnD1 } from './userHistory.js';
import { upsertDailyStatsOnD1,normalizeGoalText,normalizeMiddayAnswer } from './dailyStats.js';
import { hasReportableTrackedTime,isWithinAgentDigestSendWindow,isFutureDubaiDate } from './digestSendWindow.js';
import type { D1Database } from './sentReports.js';
type Env={DB:D1Database;RESEND_API_KEY?:string;ANTHROPIC_API_KEY?:string;PORTA_DEVICE_AUTH_MODE?:string;PORTA_PUBLIC_BASE_URL?:string};
const str=(v:unknown,max=500)=>typeof v==='string'?v.trim().slice(0,max):'';
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?Math.max(0,v):0;
const opt=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim():null;
const isDay=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function parseApps(v:unknown):Array<{label:string;seconds:number;category?:number}>{
 if(!Array.isArray(v))return [];return v.slice(0,30).filter(x=>!!x&&typeof x==='object').map(x=>{const a=x as Record<string,unknown>;return {label:str(a.label,80),seconds:num(a.seconds),category:typeof a.category==='number'&&Number.isFinite(a.category)?Math.trunc(a.category):0};}).filter(x=>x.label&&x.seconds>0);
}
function parseTasks(v:unknown):NonNullable<DailyDigestPayload['tasks']>{
 if(!Array.isArray(v))return [];return v.slice(0,20).filter(x=>!!x&&typeof x==='object').map(x=>{const t=x as Record<string,unknown>;return {title:str(t.title,160),plannedSeconds:num(t.plannedSeconds),actualSeconds:num(t.actualSeconds),offtaskSeconds:num(t.offtaskSeconds),state:str(t.state,30),...(opt(t.deferredUntilDay)?{deferredUntilDay:opt(t.deferredUntilDay)!}:{})};}).filter(x=>x.title&&x.plannedSeconds>0);
}
function parseTimeline(v:unknown):NonNullable<DailyDigestPayload['dayTimeline']>{
 if(!Array.isArray(v))return [];return v.slice(0,24).filter(x=>!!x&&typeof x==='object').map(x=>{const t=x as Record<string,unknown>;return {hourLocal:Math.trunc(num(t.hourLocal)),focusSeconds:num(t.focusSeconds),activeSeconds:num(t.activeSeconds),awaySeconds:num(t.awaySeconds)};}).filter(x=>x.hourLocal>=0&&x.hourLocal<=23);
}
function parseMissing(v:unknown):DigestMissingField[]{
 const allowed:DigestMissingField[]=['gaming','socialMedia','contextSwitches','streak','fragmentation'];
 return Array.isArray(v)?v.filter((x):x is DigestMissingField=>typeof x==='string'&&allowed.includes(x as DigestMissingField)):[];
}
function payloadFromBody(b:Record<string,unknown>,accountId:string,machineId:string):DailyDigestPayload{
 const payload:DailyDigestPayload={accountId,deviceId:str(b.deviceId,128),machineId,dateLocal:str(b.dateLocal,10),
  timezoneOffsetMinutes:typeof b.timezoneOffsetMinutes==='number'?Math.trunc(b.timezoneOffsetMinutes):0,
  reportedAtUtc:str(b.reportedAtUtc,40),trackedSeconds:num(b.trackedSeconds),focusSeconds:num(b.focusSeconds),
  focusQualityScore:num(b.focusQualityScore),distractionSeconds:num(b.distractionSeconds),awaySeconds:num(b.awaySeconds),
  contextExcursionSeconds:num(b.contextExcursionSeconds),longestFocusStreakSeconds:num(b.longestFocusStreakSeconds),
  fragmentationEpisodeCount:num(b.fragmentationEpisodeCount),socialMediaLoopCount:num(b.socialMediaLoopCount),
  gamingEpisodeCount:num(b.gamingEpisodeCount),socialMediaSeconds:num(b.socialMediaSeconds),gamingLauncherSeconds:num(b.gamingLauncherSeconds),
  gamingActiveSeconds:num(b.gamingActiveSeconds),passiveConsumptionSeconds:num(b.passiveConsumptionSeconds),
  commMonitoringReturnCount:num(b.commMonitoringReturnCount),socialMediaReturnCount:num(b.socialMediaReturnCount),
  overloadEpisodeCount:num(b.overloadEpisodeCount),breaksTakenCount:num(b.breaksTakenCount),breaksSuggestedCount:num(b.breaksSuggestedCount),
  mostDistractedHourLabel:str(b.mostDistractedHourLabel,30)||'n/a',developmentSeconds:num(b.developmentSeconds),
  productivitySeconds:num(b.productivitySeconds),communicationSeconds:num(b.communicationSeconds),entertainmentSeconds:num(b.entertainmentSeconds),
  firstFocusBlockUtc:opt(b.firstFocusBlockUtc),peakPressureUtc:opt(b.peakPressureUtc),
  pressureAvgPct:num(b.pressureAvgPct),avgDistractionEpisodeDurationSeconds:num(b.avgDistractionEpisodeDurationSeconds),
  contextSwitchCount:num(b.contextSwitchCount),preLongestDistractionFocusSeconds:num(b.preLongestDistractionFocusSeconds),
  missingFields:parseMissing(b.missingFields),goal:normalizeGoalText(b.goal),middayAnswer:normalizeMiddayAnswer(b.middayAnswer)};
 const apps=parseApps(b.topApps),tasks=parseTasks(b.tasks),timeline=parseTimeline(b.dayTimeline);
 if(apps.length)payload.topApps=apps;if(tasks.length)payload.tasks=tasks;if(timeline.length)payload.dayTimeline=timeline;
 return payload;
}
async function sendEmail(env:Env,to:string,subject:string,html:string):Promise<boolean>{
 if(!env.RESEND_API_KEY)return false;
 try{const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},
  body:JSON.stringify({from:'Ari by Porta <ari@useporta.com>',to:[to],subject,html})});return r.ok;}catch{return false;}
}
function json(body:unknown,status=200):Response{return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});}
async function writeStats(db:D1Database,accountId:string,b:Record<string,unknown>,payload:DailyDigestPayload):Promise<void>{
 const ok=await upsertDailyStatsOnD1(db,accountId,{...b,...payload,firstFocusBlockUtc:payload.firstFocusBlockUtc,
  peakPressureUtc:payload.peakPressureUtc,topApps:payload.topApps??[],goal:payload.goal,middayAnswer:payload.middayAnswer});
 if(ok)await recomputeUserHistoryOnD1(db,accountId);
}
export async function handleDailyDigest(request:Request,env:Env):Promise<Response|null>{
 const url=new URL(request.url);if(url.pathname!=='/api/agent/daily-digest'||request.method.toUpperCase()!=='POST')return null;
 const auth=await requireDeviceAuth(env.DB,request,env);if(!auth.allowed)return json(auth.body,auth.status);
 let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:'invalid_json'},400);}
 const accountId=str(body.accountId,64),machineId=str(body.machineId,128),dateLocal=str(body.dateLocal,10),trackedSeconds=num(body.trackedSeconds);
 if(!accountId)return json({error:'accountId is required'},400);
 const access=await allowDeviceAccountAccess(env.DB,auth.identity,accountId,env);if(!access.allowed)return json({error:'device_account_mismatch'},403);
 if(!isDay(dateLocal))return json({error:'dateLocal must be YYYY-MM-DD'},400);
 const guard=!isWithinAgentDigestSendWindow()?'outside_send_window':isFutureDubaiDate(dateLocal)?'future_date_local':null;
 if(guard)return json({accepted:true,sent:false,reason:guard},202);
 const profile=await getAccount(env.DB,accountId);
 if(!profile){await appendDigestLogEntryOnD1(env.DB,{machineId,accountId,dateLocal,trackedSeconds,fired:false,failureReason:'account_not_found',sentAtUtc:new Date().toISOString()});
  return json({accepted:true,sent:false,reason:'account_not_found'},202);}
 if(!profile.primaryEmail){await appendDigestLogEntryOnD1(env.DB,{machineId,accountId,dateLocal,trackedSeconds,fired:false,failureReason:'email_not_set',sentAtUtc:new Date().toISOString()});
  return json({accepted:true,sent:false,reason:'no_email'},202);}
 const payload=payloadFromBody(body,accountId,machineId);
 if(!hasReportableTrackedTime(trackedSeconds)){
  await appendDigestLogEntryOnD1(env.DB,{machineId,accountId,dateLocal,trackedSeconds,fired:false,failureReason:'under_1h',sentAtUtc:new Date().toISOString()});
  if(trackedSeconds>0){try{await writeStats(env.DB,accountId,body,payload);}catch{/* preserve skipped response; stats can be retried */}}
  return json({skipped:true,reason:'under_1h'},200);
 }
 if(await wasDigestSentForAccountOnD1(env.DB,accountId,dateLocal)){
  try{await writeStats(env.DB,accountId,body,payload);}catch{/* duplicate email suppression must not suppress stats refresh */}
  return json({accepted:true,sent:false,reason:'already_sent'},200);
 }
 const claimed=await claimDailyDigestSendOnD1(env.DB,accountId,dateLocal,machineId);
 if(!claimed){
  if(await wasDigestSentForAccountOnD1(env.DB,accountId,dateLocal)){
   try{await writeStats(env.DB,accountId,body,payload);}catch{/* preserve digest idempotency */}
   return json({accepted:true,sent:false,reason:'already_sent'},200);
  }
  try{await writeStats(env.DB,accountId,body,payload);}catch{/* preserve claim response */}
  return json({accepted:true,sent:false,reason:'send_in_progress'},202);
 }
 const history=await getUserHistoryOnD1(env.DB,accountId);
 const base=(env.PORTA_PUBLIC_BASE_URL??url.origin).replace(/\/$/,'');
 const {subject,html}=await buildDigestEmail(payload,base+'/launch',history,profile.firstName??null,env.DB,env.ANTHROPIC_API_KEY??'');
 const sent=await sendEmail(env,profile.primaryEmail,subject,html),stamp=new Date().toISOString();
 await finishDailyDigestSendOnD1(env.DB,accountId,dateLocal,sent,sent?null:'send_failed');
 await appendDigestLogEntryOnD1(env.DB,{machineId,accountId,dateLocal,trackedSeconds,fired:sent,failureReason:sent?null:'send_failed',sentAtUtc:stamp});
 try{await writeStats(env.DB,accountId,body,payload);}catch{/* email result is authoritative; stats can be retried */}
 return json({accepted:true,sent,...(!sent?{reason:'send_failed'}:{})},202);
}

type FallbackStatsRow={
 account_id:string;date_local:string;tracked_seconds:number;focus_seconds:number;focus_score:number;
 longest_streak_seconds:number;distraction_seconds:number;distraction_count:number;
 avg_distraction_duration_seconds:number;context_switch_count:number;overload_events:number;
 breaks_taken:number;breaks_suggested:number;social_media_loops:number;social_media_seconds:number;
 away_seconds:number;pressure_avg_pct:number;first_focus_utc:string|null;peak_pressure_utc:string|null;
 most_distracted_hour:number|null;top_apps:string|null;goal:string|null;midday_answer:string|null;
};
function storedTopApps(value:string|null):Array<{label:string;seconds:number;category?:number}>{
 if(!value)return [];try{return parseApps(JSON.parse(value));}catch{return [];}
}
function fallbackPayload(r:FallbackStatsRow,now:Date):DailyDigestPayload{
 const hour=r.most_distracted_hour;
 return {accountId:r.account_id,deviceId:'',machineId:'server-cron',dateLocal:r.date_local,
  timezoneOffsetMinutes:240,reportedAtUtc:now.toISOString(),trackedSeconds:r.tracked_seconds,
  focusSeconds:r.focus_seconds,focusQualityScore:r.focus_score/100,distractionSeconds:r.distraction_seconds,
  awaySeconds:r.away_seconds,contextExcursionSeconds:0,longestFocusStreakSeconds:r.longest_streak_seconds,
  fragmentationEpisodeCount:r.distraction_count,socialMediaLoopCount:r.social_media_loops,gamingEpisodeCount:0,
  socialMediaSeconds:r.social_media_seconds,gamingLauncherSeconds:0,gamingActiveSeconds:0,passiveConsumptionSeconds:0,
  commMonitoringReturnCount:0,socialMediaReturnCount:r.social_media_loops,overloadEpisodeCount:r.overload_events,
  breaksTakenCount:r.breaks_taken,breaksSuggestedCount:r.breaks_suggested,
  mostDistractedHourLabel:hour===null||hour<0?'n/a':String(hour).padStart(2,'0')+':00-'+String(hour).padStart(2,'0')+':59',
  developmentSeconds:0,productivitySeconds:0,communicationSeconds:0,entertainmentSeconds:0,
  firstFocusBlockUtc:r.first_focus_utc,peakPressureUtc:r.peak_pressure_utc,pressureAvgPct:r.pressure_avg_pct,
  avgDistractionEpisodeDurationSeconds:r.avg_distraction_duration_seconds,contextSwitchCount:r.context_switch_count,
  preLongestDistractionFocusSeconds:0,missingFields:['gaming','contextSwitches'],topApps:storedTopApps(r.top_apps),
  goal:r.goal,middayAnswer:r.midday_answer,isServerFallback:true};
}
/** Server-side fallback for the daily digest when the desktop agent was offline at its send window. */
export async function runDailyDigestFallbackOnD1(db:D1Database,env:Env,now=new Date()):Promise<{sent:number;skipped:number;failed:number}>{
 const dubaiToday=new Date(now.getTime()+4*60*60*1000);
 dubaiToday.setUTCDate(dubaiToday.getUTCDate()-1);
 const dateLocal=dubaiToday.toISOString().slice(0,10);
 const result=await db.prepare('SELECT * FROM daily_stats WHERE date_local=? AND tracked_seconds>=3600 ORDER BY account_id')
  .bind(dateLocal).all<FallbackStatsRow>();
 let sent=0,skipped=0,failed=0;
 for(const stats of result.results??[]){
  const accountId=stats.account_id;
  try{
   if(await wasDigestSentForAccountOnD1(db,accountId,dateLocal)){skipped++;continue;}
   const profile=await getAccount(db,accountId);
   if(!profile?.primaryEmail){skipped++;continue;}
   const claimed=await claimDailyDigestSendOnD1(db,accountId,dateLocal,'server-cron',now);
   if(!claimed){skipped++;continue;}
   const payload=fallbackPayload(stats,now),history=await getUserHistoryOnD1(db,accountId);
   const base=(env.PORTA_PUBLIC_BASE_URL??'https://reporta-control-plane-staging.workers.dev').replace(/\/$/,'');
   const {subject,html}=await buildDigestEmail(payload,base+'/launch',history,profile.firstName??null,db,env.ANTHROPIC_API_KEY??'');
   const delivered=await sendEmail(env,profile.primaryEmail,subject,html);
   await finishDailyDigestSendOnD1(db,accountId,dateLocal,delivered,delivered?null:'send_failed',now);
   await appendDigestLogEntryOnD1(db,{machineId:'server-cron',accountId,dateLocal,trackedSeconds:stats.tracked_seconds,
    fired:delivered,failureReason:delivered?null:'send_failed',sentAtUtc:now.toISOString()});
   if(delivered){sent++;await recomputeUserHistoryOnD1(db,accountId);}else failed++;
  }catch{failed++;}
 }
 return {sent,skipped,failed};
}
