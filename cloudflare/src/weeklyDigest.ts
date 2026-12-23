import { getAccount } from './identityStores.js';
import { requireDeviceAuth,allowDeviceAccountAccess } from './deviceAuth.js';
import { appendWeeklyDigestLogEntryOnD1,wasWeeklyDigestSentForAccountOnD1,claimWeeklyDigestSendOnD1,finishWeeklyDigestSendOnD1 } from './digestLogs.js';
import { buildWeeklyDigestEmail,type WeeklyDigestPayload } from './weeklyDigestBuilder.js';
import type { D1Database } from './sentReports.js';
type Env={DB:D1Database;RESEND_API_KEY?:string;PORTA_DEVICE_AUTH_MODE?:string;PORTA_PUBLIC_BASE_URL?:string};
const str=(v:unknown,max=300)=>typeof v==='string'?v.trim().slice(0,max):'';
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?Math.max(0,v):0;
const isoDay=(v:string)=>/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function futureDubaiDate(date:string):boolean{
 const dubaiNow=new Date(Date.now()+4*60*60*1000).toISOString().slice(0,10);return date>dubaiNow;
}
function weeklyPayload(b:Record<string,unknown>):WeeklyDigestPayload{
 const days=(Array.isArray(b.days)?b.days:[]).slice(0,7).filter(x=>!!x&&typeof x==='object').map(x=>{
  const d=x as Record<string,unknown>;return {dateLocal:str(d.dateLocal,10),label:str(d.label,3),focusSeconds:num(d.focusSeconds),worked:d.worked===true};
 });
 const finished=(Array.isArray(b.finished)?b.finished:[]).slice(0,30).filter(x=>!!x&&typeof x==='object').map(x=>{
  const t=x as Record<string,unknown>;return {title:str(t.title,160),project:str(t.project,100),seconds:num(t.seconds)};
 }).filter(x=>x.title);
 const carried=(Array.isArray(b.carried)?b.carried:[]).slice(0,30).filter(x=>!!x&&typeof x==='object').map(x=>{
  const t=x as Record<string,unknown>;return {title:str(t.title,160),project:str(t.project,100),seconds:num(t.seconds),daysOpen:Math.trunc(num(t.daysOpen))};
 }).filter(x=>x.title);
 const projects=(Array.isArray(b.projects)?b.projects:[]).slice(0,20).filter(x=>!!x&&typeof x==='object').map(x=>{
  const p=x as Record<string,unknown>;return {name:str(p.name,100),seconds:num(p.seconds)};
 }).filter(x=>x.name);
 const missing=(Array.isArray(b.missingFields)?b.missingFields:[]).filter(x=>['focus','away','tracked','bestDay'].includes(String(x))) as Array<'focus'|'away'|'tracked'|'bestDay'>;
 return {accountId:str(b.accountId,64),deviceId:str(b.deviceId,128),machineId:str(b.machineId,128),
  weekStartLocal:str(b.weekStartLocal,10),weekEndLocal:str(b.weekEndLocal,10),timezoneOffsetMinutes:Math.trunc(num(b.timezoneOffsetMinutes)),
  reportedAtUtc:str(b.reportedAtUtc,40),plannedCount:Math.trunc(num(b.plannedCount)),finishedCount:Math.trunc(num(b.finishedCount)),
  trackedSeconds:num(b.trackedSeconds),focusSeconds:num(b.focusSeconds),awaySeconds:num(b.awaySeconds),days,finished,carried,projects,
  ariTake:str(b.ariTake,1200)||null,missingFields:missing};
}
async function sendEmail(env:Env,to:string,subject:string,html:string):Promise<boolean>{
 if(!env.RESEND_API_KEY)return false;
 try{
  const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json'},
   body:JSON.stringify({from:'Ari by Porta <ari@useporta.com>',to:[to],subject,html})});
  return r.ok;
 }catch{return false;}
}
function json(body:unknown,status=200):Response{return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});}
export async function handleWeeklyDigest(request:Request,env:Env):Promise<Response|null>{
 const url=new URL(request.url);if(url.pathname!=='/api/agent/weekly-digest'||request.method.toUpperCase()!=='POST')return null;
 const auth=await requireDeviceAuth(env.DB,request,env);if(!auth.allowed)return json(auth.body,auth.status);
 let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({error:'invalid_json'},400);}
 const payload=weeklyPayload(body),accountId=payload.accountId??'',machineId=payload.machineId??'',weekStart=payload.weekStartLocal,weekEnd=payload.weekEndLocal;
 if(!accountId)return json({error:'accountId is required'},400);
 const access=await allowDeviceAccountAccess(env.DB,auth.identity,accountId,env);if(!access.allowed)return json({error:'device_account_mismatch'},403);
 if(!isoDay(weekStart)||!isoDay(weekEnd))return json({error:'weekStartLocal and weekEndLocal must be YYYY-MM-DD'},400);
 if(weekEnd<weekStart)return json({error:'weekEndLocal must not precede weekStartLocal'},400);
 if(futureDubaiDate(weekEnd))return json({accepted:true,sent:false,reason:'future_week_end'},202);
 const profile=await getAccount(env.DB,accountId);
 if(!profile?.primaryEmail){
  await appendWeeklyDigestLogEntryOnD1(env.DB,{machineId,accountId,weekEndLocal:weekEnd,trackedSeconds:payload.trackedSeconds,fired:false,failureReason:'no_profile',sentAtUtc:new Date().toISOString()});
  return json({accepted:true,sent:false,reason:'no_profile'},202);
 }
 if(await wasWeeklyDigestSentForAccountOnD1(env.DB,accountId,weekEnd))return json({accepted:true,sent:false,reason:'already_sent'},200);
 const claimed=await claimWeeklyDigestSendOnD1(env.DB,accountId,weekEnd,machineId);
 if(!claimed)return json({accepted:true,sent:false,reason:'send_in_progress'},202);
 const base=(env.PORTA_PUBLIC_BASE_URL??new URL(request.url).origin).replace(/\/$/,'');
 const {subject,html}=buildWeeklyDigestEmail(payload,base+'/launch');
 const sent=await sendEmail(env,profile.primaryEmail,subject,html);
 const stamp=new Date().toISOString();
 await finishWeeklyDigestSendOnD1(env.DB,accountId,weekEnd,sent,sent?null:'send_failed');
 await appendWeeklyDigestLogEntryOnD1(env.DB,{machineId,accountId,weekEndLocal:weekEnd,trackedSeconds:payload.trackedSeconds,fired:sent,failureReason:sent?null:'send_failed',sentAtUtc:stamp});
 return json({accepted:true,sent,...(!sent?{reason:'send_failed'}:{})});
}
