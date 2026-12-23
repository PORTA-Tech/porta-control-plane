import type { D1Database } from './sentReports.js';
import { listPresenceOnD1 } from './agentPresence.js';
import { appendOperatorAuditEventOnD1 } from './operatorAuditStore.js';

type CohortId='stable'|'canary-1'|'canary-5'|'internal'|'experimental';
type CohortWindow='15m'|'1h'|'6h'|'24h';
type Metric='error_rate'|'p99_latency'|'degradation_rate';
type Severity='warning'|'critical';
type Confidence='low'|'medium'|'high';
interface TrendPoint {timestamp_utc:string;error_rate_pct:number;p99_latency_ms:number;degradation_rate_pct:number}
interface EventView {
 event_id:string;correlation_id:string;type:'COHORT_REGRESSION';cohort_id:CohortId;baseline_cohort_id:CohortId;
 metric:Metric;delta:number;threshold:number;severity:Severity;confidence:Confidence;machine_count:number;
 window:CohortWindow;triggered_at:string;last_seen_at:string;state:'active'|'resolved';reason:string;resolved_at?:string;
}
interface RowView {
 cohort_id:CohortId;machine_count:number;error_rate_pct:number;p50_latency_ms:number;p95_latency_ms:number;
 p99_latency_ms:number;degradation_rate_pct:number;config_distribution:Record<string,number>;
 delta_error_rate_pct:number;delta_p99_latency_ms:number;delta_degradation_rate_pct:number;
 confidence:Confidence;trend:TrendPoint[];active_event_count:number;
}
export interface CohortEvaluationViewOnD1 {
 generated_at:string;source:'cohort_evaluation_engine';baseline_cohort_id:CohortId;window:CohortWindow;
 thresholds:{p99_latency_delta_ms:number;error_rate_delta_pct:number;degradation_rate_delta_pct:number};
 rows:RowView[];active_events:EventView[];recent_events:EventView[];
}
const ORDER:CohortId[]=['stable','canary-1','canary-5','internal','experimental'];
const BASE_LATENCY:Record<CohortId,number>={stable:46,'canary-1':54,'canary-5':57,internal:42,experimental:62};
const round=(v:number,d=3)=>Math.round(v*10**d)/10**d;
function setting(env:Record<string,unknown>,key:string,fallback:number){const n=Number(env[key]);return Number.isFinite(n)&&n>=0?n:fallback;}
function parseWindow(v:string|undefined):CohortWindow{return v==='15m'||v==='1h'||v==='6h'||v==='24h'?v:'1h';}
function parseBaseline(v:string|undefined):CohortId{return ORDER.includes(v as CohortId)?v as CohortId:'stable';}
function cohortForAgentId(id:string):CohortId{
 const hash=Array.from(id).reduce((acc,ch)=>((acc*33)^ch.charCodeAt(0))>>>0,5381),bucket=hash%100;
 if(bucket<90)return 'stable';if(bucket<91)return 'canary-1';if(bucket<96)return 'canary-5';if(bucket<98)return 'internal';return 'experimental';
}
function confidence(n:number):Confidence{return n>100?'high':n>=20?'medium':'low';}
function severity(delta:number,threshold:number):Severity{return threshold<=0?'warning':delta/threshold>=2?'critical':'warning';}
function label(metric:Metric){return metric==='p99_latency'?'Delta P99 Latency':metric==='error_rate'?'Delta Error Rate':'Delta Degradation';}
function formatThreshold(metric:Metric,v:number){return metric==='p99_latency'?'+'+Math.round(v)+'ms':'+'+round(v,3)+'%';}
function formatDelta(metric:Metric,v:number){return metric==='p99_latency'?(v>=0?'+':'')+Math.round(v)+'ms':(v>=0?'+':'')+round(v,3)+'%';}
function windowConfig(w:CohortWindow){if(w==='15m')return{windowMs:900000,bucketMs:150000,points:6};if(w==='1h')return{windowMs:3600000,bucketMs:300000,points:12};if(w==='6h')return{windowMs:21600000,bucketMs:1800000,points:12};return{windowMs:86400000,bucketMs:3600000,points:24};}
function eventKey(c:CohortId,b:CohortId,m:Metric,w:CohortWindow){return c+'|'+b+'|'+m+'|'+w;}
function mapEvent(r:Record<string,unknown>):EventView{return{
 event_id:String(r.event_id),correlation_id:String(r.correlation_id),type:'COHORT_REGRESSION',
 cohort_id:r.cohort_id as CohortId,baseline_cohort_id:r.baseline_cohort_id as CohortId,metric:r.metric as Metric,
 delta:Number(r.delta),threshold:Number(r.threshold),severity:r.severity as Severity,confidence:r.confidence as Confidence,
 machine_count:Number(r.machine_count),window:r.window as CohortWindow,triggered_at:String(r.triggered_at),
 last_seen_at:String(r.last_seen_at),state:r.state as 'active'|'resolved',reason:String(r.reason),
 ...(typeof r.resolved_at==='string'?{resolved_at:r.resolved_at}:{})
};}
async function aggregateRows(db:D1Database,env:Record<string,unknown>,nowMs:number):Promise<RowView[]>{
 const staleMs=setting(env,'NODE_STALE_HEARTBEAT_SECONDS',30)*1000;
 const groups=new Map<CohortId,{machines:number;degraded:number;stale:number;invalid:number;configs:Record<string,number>}>();
 for(const id of ORDER)groups.set(id,{machines:0,degraded:0,stale:0,invalid:0,configs:{}});
 for(const p of await listPresenceOnD1(db)){
  const id=cohortForAgentId(p.agentId),g=groups.get(id)!;g.machines++;
  const hb=Date.parse(p.lastHeartbeatUtc),stale=!Number.isFinite(hb)||nowMs-hb>staleMs,invalid=!p.signatureValidity;
  if(stale)g.stale++;if(invalid)g.invalid++;if(stale||invalid)g.degraded++;
  const key=String(p.configSeq);g.configs[key]=(g.configs[key]??0)+1;
 }
 return ORDER.map(id=>{
  const g=groups.get(id)!,n=g.machines,dr=n?g.degraded/n:0,sr=n?g.stale/n:0,ir=n?g.invalid/n:0;
  const error=round(dr*.8+sr*.2),degradation=round(dr*2);
  const p99=n?Math.max(1,Math.round(BASE_LATENCY[id]+dr*120+sr*180+ir*90)):0;
  return{cohort_id:id,machine_count:n,error_rate_pct:error,p50_latency_ms:p99?Math.max(1,Math.round(p99*.41)):0,
   p95_latency_ms:p99?Math.max(1,Math.round(p99*.72)):0,p99_latency_ms:p99,degradation_rate_pct:degradation,
   config_distribution:g.configs,delta_error_rate_pct:0,delta_p99_latency_ms:0,delta_degradation_rate_pct:0,
   confidence:confidence(n),trend:[],active_event_count:0};
 });
}
async function appendTrend(db:D1Database,rows:RowView[],nowMs:number){
 const floor=nowMs-86400000;
 for(const r of rows){
  await db.prepare('DELETE FROM cohort_trend_samples WHERE cohort_id=? AND sampled_at_ms<?').bind(r.cohort_id,floor).run();
  await db.prepare('INSERT INTO cohort_trend_samples(sample_id,cohort_id,sampled_at_ms,error_rate_pct,p99_latency_ms,degradation_rate_pct) VALUES(?,?,?,?,?,?)')
   .bind(crypto.randomUUID(),r.cohort_id,nowMs,r.error_rate_pct,r.p99_latency_ms,r.degradation_rate_pct).run();
 }
}
async function trendFor(db:D1Database,id:CohortId,w:CohortWindow,nowMs:number):Promise<TrendPoint[]>{
 const cfg=windowConfig(w),floor=nowMs-cfg.windowMs;
 const result=await db.prepare('SELECT sampled_at_ms,error_rate_pct,p99_latency_ms,degradation_rate_pct FROM cohort_trend_samples WHERE cohort_id=? AND sampled_at_ms>=? ORDER BY sampled_at_ms')
  .bind(id,floor).all<{sampled_at_ms:number;error_rate_pct:number;p99_latency_ms:number;degradation_rate_pct:number}>();
 const samples=result.results??[],points:TrendPoint[]=[];
 let ce=0,cp=0,cd=0;
 for(let i=0;i<cfg.points;i++){
  const start=floor+i*cfg.bucketMs,end=start+cfg.bucketMs;
  const bucket=samples.filter(x=>x.sampled_at_ms>=start&&x.sampled_at_ms<end);
  if(bucket.length){ce=bucket.reduce((a,x)=>a+x.error_rate_pct,0)/bucket.length;cp=Math.max(...bucket.map(x=>x.p99_latency_ms));cd=bucket.reduce((a,x)=>a+x.degradation_rate_pct,0)/bucket.length;}
  points.push({timestamp_utc:new Date(Math.min(end,nowMs)).toISOString(),error_rate_pct:round(ce),p99_latency_ms:Math.max(0,Math.round(cp)),degradation_rate_pct:round(cd)});
 }
 return points;
}
async function upsertEvent(db:D1Database,actor:string,now:string,row:RowView,baseline:CohortId,metric:Metric,delta:number,threshold:number,w:CohortWindow):Promise<EventView>{
 const key=eventKey(row.cohort_id,baseline,metric,w);
 const found=await db.prepare("SELECT * FROM cohort_regression_events WHERE active_key=? AND state='active' LIMIT 1").bind(key).first<Record<string,unknown>>();
 const sev=severity(delta,threshold),reason=label(metric)+' '+formatDelta(metric,delta)+' exceeded '+formatThreshold(metric,threshold)+' vs baseline '+baseline+'.';
 if(found){
  await db.prepare('UPDATE cohort_regression_events SET delta=?,threshold=?,severity=?,confidence=?,machine_count=?,last_seen_at=?,reason=? WHERE event_id=?')
   .bind(round(delta,metric==='p99_latency'?0:3),round(threshold,metric==='p99_latency'?0:3),sev,row.confidence,row.machine_count,now,reason,found.event_id).run();
  return {...mapEvent(found),delta:round(delta,metric==='p99_latency'?0:3),threshold:round(threshold,metric==='p99_latency'?0:3),severity:sev,confidence:row.confidence,machine_count:row.machine_count,last_seen_at:now,reason};
 }
 const event:EventView={event_id:crypto.randomUUID(),correlation_id:crypto.randomUUID(),type:'COHORT_REGRESSION',cohort_id:row.cohort_id,
  baseline_cohort_id:baseline,metric,delta:round(delta,metric==='p99_latency'?0:3),threshold:round(threshold,metric==='p99_latency'?0:3),
  severity:sev,confidence:row.confidence,machine_count:row.machine_count,window:w,triggered_at:now,last_seen_at:now,state:'active',reason};
 await db.prepare("INSERT INTO cohort_regression_events(event_id,active_key,correlation_id,type,cohort_id,baseline_cohort_id,metric,delta,threshold,severity,confidence,machine_count,window,triggered_at,last_seen_at,state,reason,resolved_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',?,NULL)")
  .bind(event.event_id,key,event.correlation_id,event.type,event.cohort_id,event.baseline_cohort_id,event.metric,event.delta,event.threshold,event.severity,event.confidence,event.machine_count,event.window,event.triggered_at,event.last_seen_at,event.reason).run();
 await appendOperatorAuditEventOnD1(db,actor,'cohort.regression_triggered','cohort_evaluator',{cohortId:event.cohort_id,baselineCohortId:baseline,metric,delta:event.delta,threshold:event.threshold,severity:sev,confidence:event.confidence,window:w,correlationId:event.correlation_id});
 return event;
}
async function resolveEvent(db:D1Database,actor:string,now:string,cohort:CohortId,baseline:CohortId,metric:Metric,w:CohortWindow){
 const key=eventKey(cohort,baseline,metric,w);
 const found=await db.prepare("SELECT * FROM cohort_regression_events WHERE active_key=? AND state='active' LIMIT 1").bind(key).first<Record<string,unknown>>();
 if(!found)return;
 await db.prepare("UPDATE cohort_regression_events SET state='resolved',last_seen_at=?,resolved_at=? WHERE event_id=?").bind(now,now,found.event_id).run();
 const e=mapEvent({...found,state:'resolved',last_seen_at:now,resolved_at:now});
 await appendOperatorAuditEventOnD1(db,actor,'cohort.regression_resolved','cohort_evaluator',{cohortId:e.cohort_id,baselineCohortId:baseline,metric,delta:e.delta,threshold:e.threshold,severity:e.severity,confidence:e.confidence,window:w,correlationId:e.correlation_id});
}
async function evaluateCohortsUnlocked(db:D1Database,input:{window?:string;baselineCohortId?:string;actorId?:string},env:Record<string,unknown>,nowMs=Date.now()):Promise<CohortEvaluationViewOnD1>{
 const now=new Date(nowMs).toISOString(),actor=input.actorId??'system',w=parseWindow(input.window),baseline=parseBaseline(input.baselineCohortId);
 const thresholds={p99_latency_delta_ms:setting(env,'COHORT_TRIGGER_DELTA_P99_MS',20),error_rate_delta_pct:setting(env,'COHORT_TRIGGER_DELTA_ERROR_RATE_PCT',.5),degradation_rate_delta_pct:setting(env,'COHORT_TRIGGER_DELTA_DEGRADATION_PCT',1)};
 const rows=await aggregateRows(db,env,nowMs);await appendTrend(db,rows,nowMs);
 const base=rows.find(x=>x.cohort_id===baseline)??rows.find(x=>x.cohort_id==='stable')??rows[0]!;
 const active:EventView[]=[];
 for(const row of rows){
  const de=round(row.error_rate_pct-base.error_rate_pct),dp=Math.round(row.p99_latency_ms-base.p99_latency_ms),dd=round(row.degradation_rate_pct-base.degradation_rate_pct);
  row.delta_error_rate_pct=de;row.delta_p99_latency_ms=dp;row.delta_degradation_rate_pct=dd;
  if(row.cohort_id!==base.cohort_id&&row.machine_count>0){
   if(dp>thresholds.p99_latency_delta_ms)active.push(await upsertEvent(db,actor,now,row,base.cohort_id,'p99_latency',dp,thresholds.p99_latency_delta_ms,w));else await resolveEvent(db,actor,now,row.cohort_id,base.cohort_id,'p99_latency',w);
   if(de>thresholds.error_rate_delta_pct)active.push(await upsertEvent(db,actor,now,row,base.cohort_id,'error_rate',de,thresholds.error_rate_delta_pct,w));else await resolveEvent(db,actor,now,row.cohort_id,base.cohort_id,'error_rate',w);
   if(dd>thresholds.degradation_rate_delta_pct)active.push(await upsertEvent(db,actor,now,row,base.cohort_id,'degradation_rate',dd,thresholds.degradation_rate_delta_pct,w));else await resolveEvent(db,actor,now,row.cohort_id,base.cohort_id,'degradation_rate',w);
  }else{
   await resolveEvent(db,actor,now,row.cohort_id,base.cohort_id,'p99_latency',w);
   await resolveEvent(db,actor,now,row.cohort_id,base.cohort_id,'error_rate',w);
   await resolveEvent(db,actor,now,row.cohort_id,base.cohort_id,'degradation_rate',w);
  }
  row.trend=await trendFor(db,row.cohort_id,w,nowMs);
 }
 const unique=[...new Map(active.map(e=>[e.event_id,e])).values()];
 const count=new Map<CohortId,number>();for(const e of unique)count.set(e.cohort_id,(count.get(e.cohort_id)??0)+1);
 for(const row of rows)row.active_event_count=count.get(row.cohort_id)??0;
 const recentResult=await db.prepare('SELECT * FROM cohort_regression_events WHERE baseline_cohort_id=? AND window=? ORDER BY last_seen_at DESC LIMIT 60')
  .bind(base.cohort_id,w).all<Record<string,unknown>>();
 const recent=(recentResult.results??[]).map(mapEvent);
 return {generated_at:now,source:'cohort_evaluation_engine',baseline_cohort_id:base.cohort_id,window:w,thresholds,rows,
  active_events:unique.sort((a,b)=>Date.parse(b.last_seen_at)-Date.parse(a.last_seen_at)),recent_events:recent};
}

export async function evaluateCohortsOnD1(
 db:D1Database,input:{window?:string;baselineCohortId?:string;actorId?:string},env:Record<string,unknown>,nowMs=Date.now()
):Promise<CohortEvaluationViewOnD1>{
 const owner=crypto.randomUUID(),now=new Date(nowMs),lease=new Date(now.getTime()+120000).toISOString();
 const acquired=await db.prepare("UPDATE cohort_evaluation_lock SET owner_token=?,lease_until_utc=? WHERE lock_id='cohort-evaluation' AND (owner_token IS NULL OR lease_until_utc IS NULL OR lease_until_utc<=?)")
  .bind(owner,lease,now.toISOString()).run();
 if((acquired.meta?.changes??0)!==1)throw new Error('Cohort evaluation is already running; retry shortly.');
 try{return await evaluateCohortsUnlocked(db,input,env,nowMs);}
 finally{await db.prepare("UPDATE cohort_evaluation_lock SET owner_token=NULL,lease_until_utc=NULL WHERE lock_id='cohort-evaluation' AND owner_token=?").bind(owner).run();}
}
