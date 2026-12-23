import type { D1Database } from './sentReports.js';
import type { MachineSummary } from './machineSummaries.js';
function tuple(v:unknown):[number,number,number]|null{if(typeof v!=='string')return null;const m=/^(\d+)\.(\d+)\.(\d+)/.exec(v.trim());return m?[Number(m[1]),Number(m[2]),Number(m[3])]:null;}
function cmp(a:[number,number,number],b:[number,number,number]):number{return a[0]-b[0]||a[1]-b[1]||a[2]-b[2];}
function derive(row:MachineSummary,latest:string|null,now:number){
 const t=Date.parse(String(row.reportedAtUtc));const age=Number.isFinite(t)?(now-t)/1000:Infinity;
 const presence=age<=120?'online':age<=3600?'recent':'offline';
 const version=tuple(row.agentVersion);
 const hasInput=version&&cmp(version,[1,2,82])>=0
  ? row.lastAcceptedInputAgeSeconds!==null&&row.lastAcceptedInputAgeSeconds!==undefined
  : row.activityDetected===true;
 const selfTest=(row as Record<string,unknown>).userAgentSelfTestState??null;
 const latestTuple=tuple(latest),outdated=Boolean(latestTuple&&version&&cmp(version,latestTuple)<0);
 return {presence,offlineSinceUtc:presence==='offline'&&Number.isFinite(t)?row.reportedAtUtc:null,
  hasInputData:hasInput,selfTestEffective:selfTest==='pending'&&presence!=='offline'&&!hasInput?'stale_pending':selfTest,
  agentOutdated:outdated,latestKnownAgentVersion:latest};
}
async function join(db:D1Database,row:MachineSummary,latest:string|null,now:number){
 const [account,device,org,membership]=await Promise.all([
  typeof row.accountId==='string'?db.prepare('SELECT display_name,primary_email FROM accounts WHERE account_id=? LIMIT 1').bind(row.accountId).first<{display_name:string;primary_email:string}>():null,
  typeof row.deviceId==='string'?db.prepare('SELECT status,revoked_at FROM devices WHERE device_id=? LIMIT 1').bind(row.deviceId).first<{status:string;revoked_at:string|null}>():null,
  typeof row.orgId==='string'?db.prepare('SELECT org_name FROM organizations WHERE org_id=? LIMIT 1').bind(row.orgId).first<{org_name:string}>():null,
  typeof row.accountId==='string'&&typeof row.orgId==='string'?db.prepare(`SELECT role,status FROM memberships WHERE account_id=? AND org_id=? ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'invited' THEN 1 ELSE 2 END LIMIT 1`).bind(row.accountId,row.orgId).first<{role:string;status:string}>():null
 ]);
 return {...row,displayName:account?.display_name??null,primaryEmail:account?.primary_email??null,
  orgName:org?.org_name??null,role:membership?.role??null,deviceStatus:device?.status??null,
  deviceRevokedAt:device?.revoked_at??null,...derive(row,latest,now)};
}
export async function listJoinedMachineSummariesOnD1(db:D1Database):Promise<Record<string,unknown>[]>{
 const result=await db.prepare('SELECT payload_json FROM machine_summaries ORDER BY reported_at_utc DESC,machine_id ASC').all<{payload_json:string|MachineSummary}>();
 const rows=(result.results??[]).map(r=>typeof r.payload_json==='string'?JSON.parse(r.payload_json) as MachineSummary:r.payload_json);
 let latest:string|null=null,latestT:[number,number,number]|null=null;
 for(const r of rows){const t=tuple(r.agentVersion);if(t&&(!latestT||cmp(t,latestT)>0)){latestT=t;latest=r.agentVersion.trim();}}
 const now=Date.now();return Promise.all(rows.map(r=>join(db,r,latest,now)));
}
export async function getJoinedMachineSummaryOnD1(db:D1Database,machineId:string):Promise<Record<string,unknown>|null>{
 const row=await db.prepare('SELECT payload_json FROM machine_summaries WHERE machine_id=? LIMIT 1').bind(machineId).first<{payload_json:string|MachineSummary}>();
 if(!row)return null;const all=await listJoinedMachineSummariesOnD1(db);
 const latest=(all[0] as Record<string,unknown>|undefined)?.latestKnownAgentVersion;
 return join(db,typeof row.payload_json==='string'?JSON.parse(row.payload_json) as MachineSummary:row.payload_json,
  typeof latest==='string'?latest:null,Date.now());
}
export async function listMachineUptimeOnD1(db:D1Database,machineId:string,sinceUtc:string):Promise<Array<Record<string,unknown>>>{
 const result=await db.prepare(`SELECT machine_id AS machineId,sampled_at_utc AS sampledAtUtc,agent_running AS agentRunning,
 user_session_connected AS userSessionConnected,activity_detected AS activityDetected FROM machine_uptime_samples
 WHERE machine_id=? AND sampled_at_utc>=? ORDER BY sampled_at_utc ASC`).bind(machineId,sinceUtc).all<Record<string,unknown>>();
 return result.results??[];
}
export async function listDailyStatsForAccountOnD1(db:D1Database,accountId:string,limit=90):Promise<Array<Record<string,unknown>>>{
 const capped=Math.max(1,Math.min(Math.trunc(limit)||90,90));
 const result=await db.prepare('SELECT * FROM daily_stats WHERE account_id=? ORDER BY date_local DESC LIMIT ?').bind(accountId,capped).all<Record<string,unknown>>();
 return (result.results??[]).map(r=>({...r,
  topApps:parseJson(r.top_apps),labelsByTarget:parseJson(r.labels_by_target)}));
}
function parseJson(value:unknown):unknown{if(typeof value!=='string')return value??[];try{return JSON.parse(value);}catch{return [];}}
