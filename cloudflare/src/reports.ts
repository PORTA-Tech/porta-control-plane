import { buildReportPage, type ReportPage, type ReportTask, type ReportTaskStatus } from '../../src/core/reportPageBuilder.js';
import { buildCarrierEmail } from '../../src/core/reportCarrierEmail.js';
import { getAccount } from './identityStores.js';
import { allowDeviceAccountAccess, requireDeviceAuth } from './deviceAuth.js';
import { claimReportForSend, deleteSentReport, markReportOutcome, type D1Database } from './sentReports.js';

const FROM_ADDRESS='reports@useporta.com';
const SYNTHETIC_DOMAIN='@porta.internal';
type Env={RESEND_API_KEY?:string;PORTA_PUBLIC_BASE_URL?:string;PORTA_DEVICE_AUTH_MODE?:string;ANTHROPIC_API_KEY?:string;DB:D1Database};
const str=(v:unknown)=>typeof v==='string'?v.trim():'';
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:0;
const isSynthetic=(v:string)=>v.toLowerCase().endsWith(SYNTHETIC_DOMAIN);
function validEmail(v:string):boolean{const at=v.indexOf('@');return v.length>0&&at>0&&at===v.lastIndexOf('@')&&at<v.length-1&&v.indexOf('.',at)>at+1&&!v.endsWith('.')&&!/\s/.test(v);}
function status(v:unknown):ReportTaskStatus{const s=str(v);return (['planned','in_progress','done','blocked'] as string[]).includes(s)?s as ReportTaskStatus:'planned';}
function pageFromBody(body:Record<string,unknown>,fromName:string,sentOn:string):ReportPage|null{
 const projectName=str(body.projectName),start=str(body.rangeStartLocal),end=str(body.rangeEndLocal);
 if(!projectName||!start||!end)return null;
 const raw=Array.isArray(body.lines)?body.lines:[];
 const refs=new Map<string,{label:string;slot:number}>();
 const tasks:ReportTask[]=raw.map(x=>{const l=(x??{}) as Record<string,unknown>;const label=str(l.clientLabel);const slot=Math.trunc(num(l.colourSlot));refs.set(str(l.lineId),{label,slot});return {label,status:status(l.status),hours:num(l.hours),colourSlot:slot,result:str(l.result),dates:str(l.dates),blockedReason:str(l.blockedReason)};}).filter(x=>x.label.length>0);
 if(!tasks.length)return null;
 const daily=(Array.isArray(body.daily)?body.daily:[]).map(x=>{const d=(x??{}) as Record<string,unknown>;const seg=Array.isArray(d.segments)?d.segments:[];return {label:str(d.dateLabel)||str(d.dateLocal),hours:num(d.hours),segments:seg.map(y=>{const s=(y??{}) as Record<string,unknown>;const ref=refs.get(str(s.lineId));return {taskLabel:ref?.label??'',colourSlot:ref?.slot??0,hours:num(s.hours)};}).filter(x=>x.hours>0)};});
 return {projectName,period:`${start} – ${end}`,preparedBy:fromName,sentOn,summary:str(body.summary),tasks,days:daily,nextSteps:(Array.isArray(body.nextSteps)?body.nextSteps:[]).map(str).filter(Boolean)};
}
async function sender(db:D1Database,accountId:string):Promise<{ok:true;fromName:string;replyTo:string}|{ok:false;reason:string}>{
 const a=await getAccount(db,accountId);if(!a)return {ok:false,reason:'account_not_found'};
 const fromName=str(a.displayName),replyTo=str(a.primaryEmail);
 if(!fromName)return {ok:false,reason:'from_name_missing'};
 if(isSynthetic(replyTo))return {ok:false,reason:'reply_to_synthetic'};
 if(!validEmail(replyTo))return {ok:false,reason:'reply_to_invalid'};
 return {ok:true,fromName,replyTo};
}
async function token():Promise<string>{const b=crypto.getRandomValues(new Uint8Array(32));let s='';for(const x of b)s+=String.fromCharCode(x);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');}
async function sendResend(env:Env,input:{to:string;subject:string;html:string;fromName:string;replyTo:string}):Promise<boolean>{
 if(!env.RESEND_API_KEY)return false;
 const safeName=input.fromName.replace(/["<>\r\n]/g,'').trim()||'Ari by Porta';
 try{
  const r=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env.RESEND_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({from:`${safeName} <${FROM_ADDRESS}>`,to:[input.to],subject:input.subject,html:input.html,reply_to:input.replyTo})});
  return r.ok;
 }catch{return false;}
}
function json(body:unknown,statusCode=200):Response{return new Response(JSON.stringify(body),{status:statusCode,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});}
export async function handleReports(request:Request,env:Env):Promise<Response|null>{
 const u=new URL(request.url),method=request.method.toUpperCase(),p=u.pathname;
 if(!p.startsWith('/api/reports/'))return null;
 const auth=await requireDeviceAuth(env.DB,request,env);
 if(!auth.allowed)return json(auth.body,auth.status);
 const identity=auth.identity;
 const accountIdFor=(b:Record<string,unknown>)=>str(b.accountId);
 if(method==='GET'&&p==='/api/reports/sender'){
  const accountId=str(u.searchParams.get('accountId'));if(!accountId)return json({success:false,reason:'account_id_required'},400);
  const access=await allowDeviceAccountAccess(env.DB,identity,accountId,env);if(!access.allowed)return json({success:false,reason:'device_account_mismatch'},403);
  const s=await sender(env.DB,accountId);return s.ok?json({success:true,fromName:s.fromName,fromAddress:FROM_ADDRESS,replyTo:s.replyTo}):json({success:false,reason:s.reason});
 }
 if(method==='POST'&&p==='/api/reports/summary'){
  let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({success:false,reason:'invalid_json'},400);}
  const accountId=str(body.accountId);if(!accountId)return json({success:false,reason:'account_id_required'},400);
  const access=await allowDeviceAccountAccess(env.DB,identity,accountId,env);if(!access.allowed)return json({success:false,reason:'device_account_mismatch'},403);
  const raw=Array.isArray(body.tasks)?body.tasks:[];
  const tasks=raw.map(x=>{const t=(x??{}) as Record<string,unknown>;return {clientLabel:str(t.clientLabel),status:status(t.status),hours:num(t.hours),result:str(t.result),blockedReason:str(t.blockedReason)};}).filter(t=>t.clientLabel.length>0);
  if(!tasks.length)return json({success:false,reason:'nothing_to_summarise'});
  if(!env.ANTHROPIC_API_KEY)return json({success:false,reason:'draft_unavailable'});
  const facts=[`Project: ${str(body.projectName)}`,`Period: ${str(body.rangeStartLocal)} to ${str(body.rangeEndLocal)}`,'','Tasks:',...tasks.flatMap(t=>[`- ${t.clientLabel}`,`  status: ${t.status}`,`  hours: ${t.hours}`,...(t.result?[ `  result: ${t.result}` ]:[]),...(t.status==='blocked'&&t.blockedReason?[ `  waiting on: ${t.blockedReason}` ]:[])])].join('\\n');
  const system='You write the opening summary of a progress report that a freelancer sends to a paying client. You know only the project name, period, and each task client-facing label, status, hours, and the freelancer\'s own one-line result. Write one paragraph of 3–5 sentences in plain professional English. Lead with completed outcomes; mention in-progress or blocked work accurately. Never invent facts or describe focus, productivity, or app usage. Do not list hours. Write as the freelancer, without greeting, sign-off, heading, or bullets. If facts are thin, say only what is certain.';
  try{
   const r=await fetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:{'x-api-key':env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01','content-type':'application/json'},body:JSON.stringify({model:'claude-opus-5',max_tokens:700,system,messages:[{role:'user',content:`Draft the summary for this report.\\n\\n${facts}`} ]}),signal:AbortSignal.timeout(30000)});
   if(!r.ok)return json({success:false,reason:'draft_unavailable'});
   const data=await r.json() as {content?:Array<{type?:string;text?:string}>;stop_reason?:string};
   if(data.stop_reason==='refusal')return json({success:false,reason:'draft_unavailable'});
   const summary=(data.content??[]).filter(x=>x.type==='text').map(x=>x.text??'').join('').trim();
   return summary?json({success:true,summary}):json({success:false,reason:'draft_unavailable'});
  }catch{return json({success:false,reason:'draft_unavailable'});}
 }
 if(method==='POST'&&(p==='/api/reports/preview'||p==='/api/reports/send')){
  let body:Record<string,unknown>;try{body=await request.json() as Record<string,unknown>;}catch{return json({success:false,reason:'invalid_json'},400);}
  const accountId=accountIdFor(body);if(!accountId)return json({success:false,reason:'account_id_required'},400);
  const access=await allowDeviceAccountAccess(env.DB,identity,accountId,env);if(!access.allowed)return json({success:false,reason:'device_account_mismatch'},403);
  const s=await sender(env.DB,accountId);if(!s.ok)return json({success:false,reason:s.reason});
  if(p.endsWith('/preview')){
   const page=pageFromBody(body,s.fromName,'Preview — not yet sent');if(!page)return json({success:false,reason:'invalid_report'},400);
   return json({success:true,subject:`${page.projectName} — progress report, ${page.period}`,html:buildReportPage(page),fromName:s.fromName,fromAddress:FROM_ADDRESS,replyTo:s.replyTo});
  }
  const reportId=str(body.reportId),recipientEmail=str(body.recipientEmail);
  if(!reportId||!recipientEmail)return json({success:false,reason:'missing_required_fields'},400);
  if(isSynthetic(recipientEmail)||!validEmail(recipientEmail))return json({success:false,reason:'recipient_invalid'});
  const base=(env.PORTA_PUBLIC_BASE_URL??'').replace(/\/+$/,'');
  if(!base||base==='https://porta-control-plane.onrender.com')return json({success:false,reason:'report_base_url_not_configured'});
  const page=pageFromBody(body,s.fromName,`Sent ${new Date().toISOString().slice(0,10)}`);if(!page)return json({success:false,reason:'invalid_report'},400);
  const pageToken=await token(),pageHtml=buildReportPage(page),reportUrl=`${base}/r/${pageToken}`;
  const claimed=await claimReportForSend(env.DB,{reportId,accountId,deviceId:str(body.deviceId)||identity.authenticatedDeviceId||'',machineId:str(body.machineId),projectName:page.projectName,rangeStartLocal:str(body.rangeStartLocal),rangeEndLocal:str(body.rangeEndLocal),recipientEmail,recipientName:str(body.recipientName),fromName:s.fromName,replyTo:s.replyTo,totalHours:num(body.totalHours),daysWorked:Math.trunc(num(body.daysWorked)),tasksCompleted:Math.trunc(num(body.tasksCompleted)),tasksTotal:Math.trunc(num(body.tasksTotal)),linesJson:JSON.stringify(page.tasks),dailyJson:JSON.stringify(page.days),requestedAtUtc:str(body.requestedAtUtc)||new Date().toISOString(),sentAtUtc:'',sendState:'pending',sendError:'',pageToken,pageHtml,summary:page.summary});
  if(!claimed)return json({success:false,reason:'already_sent',reportId});
  const carrier=buildCarrierEmail({projectName:page.projectName,rangeStartLocal:str(body.rangeStartLocal),rangeEndLocal:str(body.rangeEndLocal),reportUrl,fromName:s.fromName});
  const sent=await sendResend(env,{to:recipientEmail,subject:carrier.subject,html:carrier.html,fromName:s.fromName,replyTo:s.replyTo});
  const sentAt=new Date().toISOString();await markReportOutcome(env.DB,reportId,sent,sentAt,sent?'':'resend_rejected');
  return sent?json({success:true,reportId,sentAtUtc:sentAt,reportUrl}):json({success:false,reason:'send_failed',reportId});
 }
 const match=/^\/api\/reports\/([^/]+)$/.exec(p);
 if(method==='DELETE'&&match){
  const reportId=decodeURIComponent(match[1]??''),accountId=str(u.searchParams.get('accountId'));if(!reportId||!accountId)return json({success:false,reason:'missing_required_fields'},400);
  const access=await allowDeviceAccountAccess(env.DB,identity,accountId,env);if(!access.allowed)return json({success:false,reason:'device_account_mismatch'},403);
  const deleted=await deleteSentReport(env.DB,reportId,accountId);if(!deleted)return json({success:false,reason:'not_your_report'},403);
  return json({success:true,reportId});
 }
 return null;
}
