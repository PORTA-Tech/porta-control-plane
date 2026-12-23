import type { D1Database } from './sentReports.js';
import { appendGrowthEventOnD1 } from './growthEvents.js';
import type { MachineSummary } from './machineSummaries.js';

function versionAtLeast(value:unknown,major:number,minor:number,patch:number):boolean{
 if(typeof value!=='string')return false;const m=/^(\d+)\.(\d+)\.(\d+)/.exec(value.trim());if(!m)return false;
 const v=[Number(m[1]),Number(m[2]),Number(m[3])];return v[0]!>major||(v[0]===major&&(v[1]!>minor||(v[1]===minor&&v[2]!>=patch)));
}
export function hasTrustworthySummaryActivity(report:MachineSummary):boolean{
 if(report.activityDetected===true)return true;
 return versionAtLeast(report.agentVersion,1,2,82)&&typeof report.lastAcceptedInputAgeSeconds==='number'&&
  Number.isFinite(report.lastAcceptedInputAgeSeconds)&&report.lastAcceptedInputAgeSeconds<3600;
}
async function growthEligible(db:D1Database,accountId:string,email:string):Promise<boolean>{
 const user=await db.prepare('SELECT source,status,account_id FROM auth_users WHERE LOWER(user_id)=LOWER(?) LIMIT 1').bind(email).first<{source:string;status:string;account_id:string}>();
 if(!user)return email.includes('@');
 return user.account_id===accountId&&user.source==='custom'&&user.status==='active';
}
export async function recordMachineInstalledOnD1(db:D1Database,report:MachineSummary,accountId:string|null,orgId:string|null):Promise<void>{
 await appendGrowthEventOnD1(db,{eventKey:`machine_installed:${report.machineId}`,eventType:'machine_installed',
  accountId,userId:null,deviceId:typeof report.deviceId==='string'?report.deviceId:null,orgId,
  machineId:report.machineId,occurredAtUtc:report.reportedAtUtc,source:'machine_summary',
  metadata:{agentVersion:report.agentVersion}});
}
export async function recordActiveDayAndMaybeActivateOnD1(db:D1Database,input:{
 accountId:string;orgId:string|null;report:MachineSummary;
}):Promise<void>{
 const {accountId,orgId,report}=input;
 const account=await db.prepare('SELECT primary_email FROM accounts WHERE account_id=? LIMIT 1').bind(accountId).first<{primary_email:string}>();
 if(!account||!await growthEligible(db,accountId,account.primary_email))return;
 const activityRaw=typeof report.lastActivityUtc==='string'&&report.lastActivityUtc.trim()?report.lastActivityUtc:report.reportedAtUtc;
 const parsed=Date.parse(activityRaw);const activityAt=Number.isFinite(parsed)?new Date(parsed).toISOString():new Date().toISOString();
 const activityDate=activityAt.slice(0,10),machineId=report.machineId;
 await db.prepare(`INSERT INTO account_active_day(account_id,activity_date,first_activity_at_utc,last_activity_at_utc,last_machine_id,source_count,updated_at_utc)
 VALUES(?,?,?,?,?,1,?) ON CONFLICT(account_id,activity_date) DO UPDATE SET
 first_activity_at_utc=MIN(account_active_day.first_activity_at_utc,excluded.first_activity_at_utc),
 last_activity_at_utc=MAX(account_active_day.last_activity_at_utc,excluded.last_activity_at_utc),
 last_machine_id=CASE WHEN excluded.last_activity_at_utc>=account_active_day.last_activity_at_utc THEN excluded.last_machine_id ELSE account_active_day.last_machine_id END,
 source_count=account_active_day.source_count+1,updated_at_utc=excluded.updated_at_utc`)
 .bind(accountId,activityDate,activityAt,activityAt,machineId,activityAt).run();
 const activeDay=await db.prepare('SELECT first_activity_at_utc,last_activity_at_utc,source_count FROM account_active_day WHERE account_id=? AND activity_date=? LIMIT 1')
  .bind(accountId,activityDate).first<{first_activity_at_utc:string;last_activity_at_utc:string;source_count:number}>();
 if(!activeDay)return;
 await appendGrowthEventOnD1(db,{eventKey:`account_active_day:${accountId}:${activityDate}`,eventType:'account_active_day',
  accountId,userId:account.primary_email,orgId,machineId,occurredAtUtc:activeDay.last_activity_at_utc,
  activityDate,source:'machine_summary',metadata:{sourceCount:activeDay.source_count,activityDetected:report.activityDetected,
  trustTier:String(report.trustTier??''),focusEpisodeState:String(report.focusEpisodeState??'')}});
 const already=await db.prepare('SELECT event_id FROM growth_events WHERE event_key=? LIMIT 1').bind(`account_activated:${accountId}`).first<{event_id:string}>();
 if(already)return;
 const activeDays=await db.prepare('SELECT activity_date,first_activity_at_utc FROM account_active_day WHERE account_id=? ORDER BY first_activity_at_utc ASC')
  .bind(accountId).all<{activity_date:string;first_activity_at_utc:string}>();
 const earliest=activeDays.results?.[0];if(!earliest)return;
 const memberships=await db.prepare(`SELECT membership_id,org_id,joined_at,created_at FROM memberships WHERE account_id=? AND status='active'`)
  .bind(accountId).all<{membership_id:string;org_id:string;joined_at:string|null;created_at:string}>();
 if(!memberships.results?.length)return;
 const devices=await db.prepare(`SELECT device_id,org_id,updated_at FROM devices WHERE current_account_id=? AND status='active' AND org_id IS NOT NULL`)
  .bind(accountId).all<{device_id:string;org_id:string;updated_at:string}>();
 const consents=await db.prepare(`SELECT device_id,org_id,consent_state,consented_at,updated_at FROM consent_records
  WHERE account_id=? AND scope='device_capture' ORDER BY updated_at DESC`).bind(accountId)
  .all<{device_id:string|null;org_id:string|null;consent_state:string;consented_at:string;updated_at:string}>();
 let winner:{at:string;deviceId:string;orgId:string;membershipId:string}|null=null;
 for(const device of devices.results??[]){
  const membership=memberships.results.find(m=>m.org_id===device.org_id);if(!membership)continue;
  const consent=consents.results?.find(x=>x.device_id===device.device_id&&x.org_id===device.org_id);if(!consent||consent.consent_state!=='accepted')continue;
  const dates=[membership.joined_at??membership.created_at,device.updated_at,consent.consented_at||consent.updated_at,earliest.first_activity_at_utc].map(x=>Date.parse(x)).filter(Number.isFinite);
  const at=new Date(Math.max(...dates)).toISOString();
  if(!winner||Date.parse(at)<Date.parse(winner.at))winner={at,deviceId:device.device_id,orgId:device.org_id,membershipId:membership.membership_id};
 }
 if(!winner)return;
 await appendGrowthEventOnD1(db,{eventKey:`account_activated:${accountId}`,eventType:'account_activated',
  accountId,userId:account.primary_email,deviceId:winner.deviceId,orgId:winner.orgId,
  occurredAtUtc:winner.at,activityDate:earliest.activity_date,source:'growth_activation',
  metadata:{activeDayCount:activeDays.results?.length??0,membershipId:winner.membershipId,deviceId:winner.deviceId,orgId:winner.orgId}});
}
