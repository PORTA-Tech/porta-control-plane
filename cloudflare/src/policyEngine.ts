import type { D1Database, D1PreparedStatement } from './sentReports.js';
import { appendOperatorAuditEventOnD1, incrementAuditMetricOnD1, listDecisionTracesOnD1, readActiveAuditAlertsOnD1 } from './operatorAuditStore.js';

export type PolicyActionType = 'scale_horizontal' | 'restart_pods' | 'traffic_shift';
export interface PolicyMetricSample {
  schema_name: string; metric_name: string; aggregation: 'avg'|'p95'|'p99'|'max'|'min';
  window_seconds: number; value: number;
}
export interface PolicyEvaluationRequest {
  environment: string; service?: string; region?: string; metrics: PolicyMetricSample[];
  timestamp?: string; correlation_id?: string; kill_switch_enabled?: boolean;
}
export interface ServiceExecutionState {
  replicas: number; last_scale_time: string|null; last_policy_trigger: string|null;
  trigger_count_last_hour: number; version: number;
}
interface RuntimeState {
  services: Record<string, ServiceExecutionState>;
  policies: Record<string,{last_trigger_at:string|null;trigger_timestamps:string[]}>;
  intervention_timestamps:string[];
  scale_events:Record<string,Array<{timestamp:string;delta:number}>>;
  traffic_shift_events:Record<string,Array<{timestamp:string;shift:number}>>;
}
interface Policy {
  policy_id:string; priority:number; enabled:boolean;
  resource_scope:{service:string;environment:string;region?:string};
  trigger:{schema_name:string;metric_name:string;aggregation:PolicyMetricSample['aggregation'];window_seconds:number};
  condition:{operator:'>'|'>='|'<'|'<='|'=='|'!=';threshold:number};
  action:
    | {type:'scale_horizontal';min_replicas:number;max_replicas:number;scale_step:number}
    | {type:'restart_pods';max_parallel:number}
    | {type:'traffic_shift';shift_percentage:number;target_cluster:string};
  cool_down_seconds:number; max_triggers_per_hour:number;
}
export interface SignedInterventionCommand {
  command_id:string;policy_id:string;target_service:string;action:PolicyActionType;
  parameters:Record<string,string|number|boolean>;issued_at:string;expires_at:string;
  state_version:number;signature_input_hash:string;
  signature:{algorithm:'Ed25519';key_id:'cp-root-key-01';signature:string};
}
export interface PolicyEvaluationResponse {
  evaluated_at:string;triggered_policy_ids_in_order:string[];blocked_policy_ids:string[];
  signed_commands:SignedInterventionCommand[];states:Record<string,ServiceExecutionState>;
}
const policies:Policy[]=[
 {policy_id:'018f9b74-ff6a-7b10-baa1-6f4e77a2d901',priority:100,enabled:true,
  resource_scope:{service:'payments-api',environment:'prod',region:'us-east-1'},
  trigger:{schema_name:'control.telemetry.metric',metric_name:'cpu_usage_percent',aggregation:'p95',window_seconds:60},
  condition:{operator:'>',threshold:85},action:{type:'scale_horizontal',min_replicas:6,max_replicas:20,scale_step:2},cool_down_seconds:300,max_triggers_per_hour:6},
 {policy_id:'018f9b75-43c2-7e30-91fa-924ae9ab4c33',priority:200,enabled:true,
  resource_scope:{service:'payments-api',environment:'prod'},
  trigger:{schema_name:'control.telemetry.metric',metric_name:'memory_usage_percent',aggregation:'avg',window_seconds:300},
  condition:{operator:'>',threshold:92},action:{type:'restart_pods',max_parallel:1},cool_down_seconds:900,max_triggers_per_hour:2},
 {policy_id:'018f9b76-a2de-7023-bbb3-6a51a911e2d0',priority:50,enabled:true,
  resource_scope:{service:'checkout-api',environment:'prod'},
  trigger:{schema_name:'control.telemetry.metric',metric_name:'http_latency_ms',aggregation:'p99',window_seconds:120},
  condition:{operator:'>',threshold:750},action:{type:'traffic_shift',shift_percentage:20,target_cluster:'checkout-api-prod-green'},cool_down_seconds:600,max_triggers_per_hour:4}
];
const MAX_SCALE_PER_10_MIN=6, MAX_TRAFFIC_SHIFT_PER_HOUR=50, GLOBAL_INTERVENTION_CAP_PER_HOUR=30;
const canonical=(v:unknown):string=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.entries(v as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>JSON.stringify(k)+':'+canonical(x)).join(',')+'}';
async function deterministicUuid(seed:string):Promise<string>{
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(seed)));
 const hex=Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('').slice(0,32);
 // Preserve the original Node engine's UUID-shaped deterministic identifier byte-for-byte:
 // fixed version nibble "4" and fixed variant nibble "a" (not RFC variant normalization).
 return hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-a'+hex.slice(17,20)+'-'+hex.slice(20,32);
}
function pemBytes(pem:string):ArrayBuffer {
 const b64=pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,'');
 const raw=atob(b64);const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
 return bytes.buffer;
}
async function signPayload(payload:unknown,privatePem:string):Promise<{hash:string;signature:string}> {
 if(!privatePem.trim())throw new Error('Control-plane Ed25519 signing private key is not configured');
 const bytes=new TextEncoder().encode(canonical(payload));
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 const hash=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('');
 const key=await crypto.subtle.importKey('pkcs8',pemBytes(privatePem),{name:'Ed25519'},false,['sign']);
 const sig=await crypto.subtle.sign({name:'Ed25519'},key,new TextEncoder().encode(hash));
 let binary='';for(const b of new Uint8Array(sig))binary+=String.fromCharCode(b);
 return {hash,signature:btoa(binary)};
}
function prune(now:number,items:string[],window:number){return items.filter(x=>now-Date.parse(x)<=window);}
function compare(v:number,op:Policy['condition']['operator'],t:number){switch(op){case'>':return v>t;case'>=':return v>=t;case'<':return v<t;case'<=':return v<=t;case'==':return v===t;case'!=':return v!==t;}}
const serviceKey=(env:string,service:string)=>env+'/'+service;
async function loadState(db:D1Database):Promise<RuntimeState>{
 const row=await db.prepare("SELECT state_json FROM policy_engine_runtime_state WHERE state_id='current'").first<{state_json:string}>();
 if(row){try{return JSON.parse(row.state_json) as RuntimeState;}catch{throw new Error('Policy runtime state is corrupt');}}
 return {services:{'prod/payments-api':{replicas:8,last_scale_time:null,last_policy_trigger:null,trigger_count_last_hour:0,version:0},'prod/checkout-api':{replicas:12,last_scale_time:null,last_policy_trigger:null,trigger_count_last_hour:0,version:0}},policies:{},intervention_timestamps:[],scale_events:{},traffic_shift_events:{}};
}
async function trace(db:D1Database,input:Record<string,unknown>,privateKeyPem:string){
 const signed=await signPayload(input,privateKeyPem);
 const signatureJson=JSON.stringify({algorithm:'Ed25519',key_id:'cp-root-key-01',signature:signed.signature});
 await db.prepare(`INSERT OR IGNORE INTO audit_decision_traces
 (trace_id,correlation_id,timestamp,policy_id,state_version,target_service,metrics_snapshot_json,condition_result,action_decision,action_parameters_json,confidence_score,triggered_by,signature_json)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(input.trace_id,input.correlation_id,input.timestamp,input.policy_id,input.state_version,input.target_service,JSON.stringify(input.metrics_snapshot),input.condition_result?1:0,input.action_decision,JSON.stringify(input.action_parameters),input.confidence_score,input.triggered_by,signatureJson).run();
 await incrementAuditMetricOnD1(db,'audit_traces_written_total',1,{target_service:String(input.target_service)});
 const hasCorrelation=typeof input.correlation_id==='string'&&input.correlation_id.length>0;
 await incrementAuditMetricOnD1(db,'correlation_trace_complete_total',hasCorrelation?1:0,{target_service:String(input.target_service)});
 await incrementAuditMetricOnD1(db,'correlation_trace_incomplete_total',hasCorrelation?0:1,{target_service:String(input.target_service)});
 await evaluatePolicyTraceAlertsOnD1(db,{
  trace_id:String(input.trace_id),correlation_id:String(input.correlation_id),timestamp:String(input.timestamp),
  target_service:String(input.target_service)
 });
}

async function shortAlertId(seed:string):Promise<string>{
 const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(seed)));
 return Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('').slice(0,24);
}
async function appendOrUpdatePolicyAlertOnD1(db:D1Database,alert:{
 alert_id:string;alert_type:'high_stress_probability'|'overload_probability'|'intervention_failure'|'policy_version_mismatch'|'latency_breach';
 severity:'warning'|'critical';status:'active'|'resolved';first_seen_at:string;last_seen_at:string;
 target_service:string;correlation_id:string;threshold:string;reason:string;
}):Promise<void>{
 const active=(await readActiveAuditAlertsOnD1(db,5000)).find(item=>item.alert_id===alert.alert_id);
 const record=active?{...active,status:'active' as const,last_seen_at:alert.last_seen_at,
  correlation_id:alert.correlation_id,reason:alert.reason}:alert;
 await db.prepare(`INSERT INTO audit_alert_history
 (history_id,alert_id,alert_type,severity,status,first_seen_at,last_seen_at,target_service,correlation_id,threshold,reason,created_at_utc)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),record.alert_id,record.alert_type,record.severity,
  record.status,record.first_seen_at,record.last_seen_at,record.target_service,record.correlation_id,
  record.threshold,record.reason,new Date().toISOString()).run();
 if(!active)await incrementAuditMetricOnD1(db,'alerts_triggered_total',1,{alert_type:record.alert_type,severity:record.severity});
}
async function evaluatePolicyTraceAlertsOnD1(db:D1Database,trace:{trace_id:string;correlation_id:string;timestamp:string;target_service:string}):Promise<void>{
 const nowMs=Date.parse(trace.timestamp);
 const recent=(await listDecisionTracesOnD1(db,500)).filter(item=>nowMs-Date.parse(item.timestamp)<=300000);
 const stress=recent.filter(item=>Number(item.metrics_snapshot.stress_likelihood??0)>0.9);
 const overload=recent.filter(item=>Number(item.metrics_snapshot.overload_likelihood??0)>0.85);
 const failures=recent.filter(item=>item.action_decision==='blocked'&&String(item.action_parameters.reason??'').toLowerCase().includes('intervention'));
 const versions=recent.filter(item=>String(item.action_parameters.reason??'').toLowerCase().includes('policy_version_mismatch'));
 const latency=recent.filter(item=>Number(item.metrics_snapshot.event_to_console_ms??0)>2000);
 const span=(items:typeof recent)=>items.length>0?(Date.parse(items[items.length-1]!.timestamp)-Date.parse(items[0]!.timestamp))/1000:0;
 if(stress.length&&span(stress)>=30)await appendOrUpdatePolicyAlertOnD1(db,{
  alert_id:await shortAlertId('stress:'+trace.target_service),alert_type:'high_stress_probability',severity:'critical',status:'active',
  first_seen_at:stress[0]!.timestamp,last_seen_at:stress[stress.length-1]!.timestamp,target_service:trace.target_service,
  correlation_id:trace.correlation_id,threshold:'stress_likelihood > 0.9 for >30s',reason:'Sustained stress probability breach'});
 if(overload.length&&span(overload)>=60)await appendOrUpdatePolicyAlertOnD1(db,{
  alert_id:await shortAlertId('overload:'+trace.target_service),alert_type:'overload_probability',severity:'warning',status:'active',
  first_seen_at:overload[0]!.timestamp,last_seen_at:overload[overload.length-1]!.timestamp,target_service:trace.target_service,
  correlation_id:trace.correlation_id,threshold:'overload_likelihood > 0.85 for >60s',reason:'Sustained overload probability breach'});
 if(failures.length>3)await appendOrUpdatePolicyAlertOnD1(db,{
  alert_id:await shortAlertId('intervention-failure:'+trace.target_service),alert_type:'intervention_failure',severity:'critical',status:'active',
  first_seen_at:failures[0]!.timestamp,last_seen_at:failures[failures.length-1]!.timestamp,target_service:trace.target_service,
  correlation_id:trace.correlation_id,threshold:'failed interventions > 3 in 5m',reason:'Repeated intervention failures detected'});
 if(versions.length)await appendOrUpdatePolicyAlertOnD1(db,{
  alert_id:await shortAlertId('policy-version:'+trace.target_service),alert_type:'policy_version_mismatch',severity:'warning',status:'active',
  first_seen_at:versions[0]!.timestamp,last_seen_at:versions[versions.length-1]!.timestamp,target_service:trace.target_service,
  correlation_id:trace.correlation_id,threshold:'agent policy version == control-plane latest',reason:'Policy version mismatch observed'});
 if(latency.length)await appendOrUpdatePolicyAlertOnD1(db,{
  alert_id:await shortAlertId('latency:'+trace.target_service),alert_type:'latency_breach',severity:'warning',status:'active',
  first_seen_at:latency[0]!.timestamp,last_seen_at:latency[latency.length-1]!.timestamp,target_service:trace.target_service,
  correlation_id:trace.correlation_id,threshold:'event->console latency > 2s',reason:'End-to-end latency threshold breached'});
}
async function evaluatePolicyEngineUnlocked(db:D1Database,request:PolicyEvaluationRequest,privateKeyPem:string):Promise<PolicyEvaluationResponse>{
 const now=request.timestamp??new Date().toISOString(),nowMs=Date.parse(now);
 if(!Number.isFinite(nowMs))throw new Error('Invalid policy evaluation timestamp');
 const correlation=request.correlation_id??await deterministicUuid(`corr:${request.environment}:${request.service??'all'}:${now}`),kill=request.kill_switch_enabled??true;
 const state=await loadState(db);state.intervention_timestamps=prune(nowMs,state.intervention_timestamps,3600000);
 const triggered:string[]=[],blocked:string[]=[],commands:SignedInterventionCommand[]=[],commandWrites:D1PreparedStatement[]=[],postCommitTasks:Array<()=>Promise<void>>=[];
 const ordered=policies.filter(p=>p.enabled).sort((a,b)=>a.priority-b.priority||a.policy_id.localeCompare(b.policy_id));
 for(const p of ordered){
  if(p.resource_scope.environment!==request.environment||(request.service&&p.resource_scope.service!==request.service)||(p.resource_scope.region&&request.region&&p.resource_scope.region!==request.region))continue;
  const metric=request.metrics.find(m=>m.schema_name===p.trigger.schema_name&&m.metric_name===p.trigger.metric_name&&m.aggregation===p.trigger.aggregation&&m.window_seconds===p.trigger.window_seconds);
  const key=serviceKey(p.resource_scope.environment,p.resource_scope.service),svc=state.services[key];
  const snap=metric?{[metric.metric_name]:metric.value,[metric.aggregation+'_window']:metric.window_seconds}:{missing_metric:true};
  const condition=!!svc&&!!metric&&compare(metric.value,p.condition.operator,p.condition.threshold);
  const runtime=state.policies[p.policy_id]??{last_trigger_at:null,trigger_timestamps:[]};
  runtime.trigger_timestamps=prune(nowMs,runtime.trigger_timestamps,3600000);state.policies[p.policy_id]=runtime;
  let decision:'blocked'|'skip'|'cooldown'|'intervene'='intervene',reason='';
  if(!svc||!metric){decision='blocked';reason='missing_metric_or_state';}
  else if(!condition){decision='skip';reason='condition_not_met';}
  else if(!kill){decision='blocked';reason='kill_switch_disabled';}
  else if(runtime.last_trigger_at&&nowMs-Date.parse(runtime.last_trigger_at)<p.cool_down_seconds*1000){decision='cooldown';reason='cooldown_active';}
  else if(runtime.trigger_timestamps.length>=p.max_triggers_per_hour){decision='blocked';reason='hourly_trigger_cap';}
  else if(state.intervention_timestamps.length>=GLOBAL_INTERVENTION_CAP_PER_HOUR){decision='blocked';reason='global_intervention_cap';}
  let params:Record<string,string|number|boolean>={};
  if(decision==='intervene'&&svc){
   if(p.action.type==='scale_horizontal'){
    const hist=(state.scale_events[key]??[]).filter(e=>nowMs-Date.parse(e.timestamp)<=600000);state.scale_events[key]=hist;
    const used=hist.reduce((n,e)=>n+e.delta,0),available=Math.max(0,MAX_SCALE_PER_10_MIN-used);
    const next=Math.min(p.action.max_replicas,Math.max(p.action.min_replicas,svc.replicas+Math.min(p.action.scale_step,available)));
    if(available<=0||next<=svc.replicas){decision='blocked';reason='scale_limit_reached';}
    else{const delta=next-svc.replicas;svc.replicas=next;svc.last_scale_time=now;hist.push({timestamp:now,delta});params={desired_replicas:next,reason:'cpu_p95_above_'+p.condition.threshold+'_percent'};}
   }else if(p.action.type==='traffic_shift'){
    const hist=(state.traffic_shift_events[key]??[]).filter(e=>nowMs-Date.parse(e.timestamp)<=3600000);state.traffic_shift_events[key]=hist;
    const used=hist.reduce((n,e)=>n+e.shift,0),available=Math.max(0,MAX_TRAFFIC_SHIFT_PER_HOUR-used),shift=Math.min(p.action.shift_percentage,available);
    if(shift<=0){decision='blocked';reason='traffic_shift_limit_reached';}
    else{hist.push({timestamp:now,shift});params={shift_percentage:shift,target_cluster:p.action.target_cluster};}
   }else params={max_parallel:p.action.max_parallel};
  }
  if(decision==='intervene'&&svc){
   svc.version++;svc.last_policy_trigger=p.policy_id;svc.trigger_count_last_hour++;runtime.last_trigger_at=now;runtime.trigger_timestamps.push(now);state.intervention_timestamps.push(now);
   const base={command_id:await deterministicUuid(`${p.policy_id}:${key}:${svc.version}:${now}`),policy_id:p.policy_id,target_service:p.resource_scope.service,action:p.action.type,parameters:params,issued_at:now,expires_at:new Date(nowMs+300000).toISOString(),state_version:svc.version};
   const signed=await signPayload(base,privateKeyPem);
   const command:SignedInterventionCommand={...base,signature_input_hash:signed.hash,signature:{algorithm:'Ed25519',key_id:'cp-root-key-01',signature:signed.signature}};
   commands.push(command);triggered.push(p.policy_id);
   commandWrites.push(db.prepare(`INSERT INTO signed_intervention_commands(command_id,policy_id,target_service,action,parameters_json,issued_at,expires_at,state_version,signature_input_hash,signature_json,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(command.command_id,command.policy_id,command.target_service,command.action,JSON.stringify(command.parameters),command.issued_at,command.expires_at,command.state_version,command.signature_input_hash,JSON.stringify(command.signature),JSON.stringify(command)));
   const interventionTrace={trace_id:await deterministicUuid(`${p.policy_id}:${now}:intervene`),correlation_id:correlation,timestamp:now,policy_id:p.policy_id,state_version:svc.version,target_service:p.resource_scope.service,metrics_snapshot:snap,condition_result:true,action_decision:'intervene',action_parameters:params,confidence_score:1,triggered_by:'policy-engine-v1'};
   postCommitTasks.push(async()=>{await trace(db,interventionTrace,privateKeyPem);await incrementAuditMetricOnD1(db,'policy_trigger_total',1,{policy_id:p.policy_id});await incrementAuditMetricOnD1(db,'intervention_signed_total',1,{policy_id:p.policy_id});});
  }else{
   blocked.push(p.policy_id);
   await trace(db,{trace_id:await deterministicUuid(`${p.policy_id}:${now}:${decision==='skip'?'skip:condition':decision==='cooldown'?'cooldown':reason==='missing_metric_or_state'?'blocked:missing_metric':reason==='kill_switch_disabled'?'blocked:killswitch':reason==='hourly_trigger_cap'?'blocked:hourly_cap':reason==='global_intervention_cap'?'blocked:global_cap':'blocked:'+reason}`),correlation_id:correlation,timestamp:now,policy_id:p.policy_id,state_version:svc?.version??0,target_service:p.resource_scope.service,metrics_snapshot:snap,condition_result:condition,action_decision:decision,action_parameters:{reason},confidence_score:svc&&metric?1:0,triggered_by:'policy-engine-v1'},privateKeyPem);
   if(decision==='cooldown')await incrementAuditMetricOnD1(db,'policy_cooldown_active_total',1,{policy_id:p.policy_id});
  }
 }
 await incrementAuditMetricOnD1(db,'policy_evaluations_total',ordered.length,{environment:request.environment});
 // D1 batch is transactional: command issuance and the runtime version/cooldown
 // snapshot commit together, so a failed commit cannot leave a command without
 // the matching state (or advance state without its command).
 const stateWrite=db.prepare(`INSERT INTO policy_engine_runtime_state(state_id,state_json,updated_at_utc) VALUES('current',?,?)
 ON CONFLICT(state_id) DO UPDATE SET state_json=excluded.state_json,updated_at_utc=excluded.updated_at_utc`).bind(JSON.stringify(state),new Date().toISOString());
 if(!db.batch)throw new Error('D1 transactional batch support is required for policy evaluation');
 const committed=await db.batch([...commandWrites,stateWrite]);
 if(committed.length!==commandWrites.length+1||committed.some(result=>!result.success))
  throw new Error('Policy command and runtime state transaction failed');
 // Only write successful-intervention traces after the command+state transaction
 // commits. Ancillary audit failures must not turn a committed command into a
 // retryable request that could advance the service version a second time.
 await Promise.allSettled(postCommitTasks.map(task=>task()));
 await appendOperatorAuditEventOnD1(db,'policy-engine','policy.evaluate','policy-engine',{environment:request.environment,triggered:triggered.length,blocked:blocked.length});
 return {evaluated_at:now,triggered_policy_ids_in_order:triggered,blocked_policy_ids:blocked,signed_commands:commands,states:state.services};
}

/**
 * D1 has no interactive transaction spanning reads and writes. Serialize policy
 * evaluations with a durable, leased row so concurrent Worker isolates cannot
 * issue commands from the same stale runtime snapshot. A crashed isolate releases
 * the lock automatically when its lease expires; contention fails closed.
 */
export async function evaluatePolicyEngineOnD1(
  db: D1Database, request: PolicyEvaluationRequest, privateKeyPem: string
): Promise<PolicyEvaluationResponse> {
  const owner = crypto.randomUUID();
  const now = new Date();
  const nowIso = now.toISOString();
  const leaseUntil = new Date(now.getTime() + 120_000).toISOString();
  const acquired = await db.prepare(`
    UPDATE policy_engine_execution_lock
    SET owner_token = ?, lease_until_utc = ?
    WHERE lock_id = 'policy-engine'
      AND (owner_token IS NULL OR lease_until_utc IS NULL OR lease_until_utc <= ?)
  `).bind(owner, leaseUntil, nowIso).run();
  if ((acquired.meta?.changes ?? 0) !== 1) {
    throw new Error('Policy evaluation is already running; retry shortly.');
  }
  try {
    return await evaluatePolicyEngineUnlocked(db, request, privateKeyPem);
  } finally {
    await db.prepare(`
      UPDATE policy_engine_execution_lock
      SET owner_token = NULL, lease_until_utc = NULL
      WHERE lock_id = 'policy-engine' AND owner_token = ?
    `).bind(owner).run();
  }
}

export async function getPolicyEngineStateOnD1(db:D1Database,environment:string,service:string):Promise<ServiceExecutionState|null>{
 const state=await loadState(db);return state.services[serviceKey(environment,service)]??null;
}
