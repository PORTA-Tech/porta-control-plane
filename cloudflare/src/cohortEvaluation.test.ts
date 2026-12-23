import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
import { evaluateCohortsOnD1 } from './cohortEvaluation.js';

function cohort(id:string){const h=Array.from(id).reduce((a,c)=>((a*33)^c.charCodeAt(0))>>>0,5381),b=h%100;return b<90?'stable':b<91?'canary-1':b<96?'canary-5':b<98?'internal':'experimental';}
function agentFor(target:string){for(let i=0;i<100000;i++){const id='cohort-test-'+i;if(cohort(id)===target)return id;}throw new Error('No agent ID found');}
function makeDb(presence:Array<Record<string,unknown>>){
 const trends:Array<Record<string,unknown>>=[],events:Array<Record<string,unknown>>=[],audits:string[]=[];
 let lock:string|null=null;
 const db={
  prepare(sql:string){
   let values:unknown[]=[];
   const stmt={
    bind(...args:unknown[]){values=args;return stmt;},
    async first<T>(){
     if(sql.includes('FROM cohort_regression_events WHERE active_key'))return (events.find(e=>e.active_key===String(values[0])&&e.state==='active')??null) as T|null;
     return null;
    },
    async all<T>(){
     if(sql.includes('FROM agent_presence'))return {success:true,results:presence as T[]};
     if(sql.includes('FROM cohort_trend_samples'))return {success:true,results:trends.filter(x=>x.cohort_id===String(values[0])&&Number(x.sampled_at_ms)>=Number(values[1])) as T[]};
     if(sql.includes('FROM cohort_regression_events WHERE baseline_cohort_id'))return {success:true,results:events.filter(x=>x.baseline_cohort_id===String(values[0])&&x.window===String(values[1])).sort((a,b)=>String(b.last_seen_at).localeCompare(String(a.last_seen_at))).slice(0,60) as T[]};
     return {success:true,results:[] as T[]};
    },
    async run(){
     if(sql.includes('UPDATE cohort_evaluation_lock')){
      if(sql.includes('SET owner_token=NULL')){if(lock!==String(values[0]))return{success:true,meta:{changes:0}};lock=null;return{success:true,meta:{changes:1}};}
      if(lock!==null)return{success:true,meta:{changes:0}};lock=String(values[0]);return{success:true,meta:{changes:1}};
     }
     if(sql.includes('DELETE FROM cohort_trend_samples')){
      for(let i=trends.length-1;i>=0;i--)if(trends[i]!.cohort_id===String(values[0])&&Number(trends[i]!.sampled_at_ms)<Number(values[1]))trends.splice(i,1);
     }else if(sql.includes('INSERT INTO cohort_trend_samples')){
      trends.push({sample_id:values[0],cohort_id:values[1],sampled_at_ms:values[2],error_rate_pct:values[3],p99_latency_ms:values[4],degradation_rate_pct:values[5]});
     }else if(sql.includes('INSERT INTO cohort_regression_events')){
      events.push({event_id:values[0],active_key:values[1],correlation_id:values[2],type:values[3],cohort_id:values[4],baseline_cohort_id:values[5],metric:values[6],delta:values[7],threshold:values[8],severity:values[9],confidence:values[10],machine_count:values[11],window:values[12],triggered_at:values[13],last_seen_at:values[14],state:'active',reason:values[15],resolved_at:null});
     }else if(sql.includes('UPDATE cohort_regression_events SET delta=')){
      const e=events.find(x=>x.event_id===values[7]);if(e)Object.assign(e,{delta:values[0],threshold:values[1],severity:values[2],confidence:values[3],machine_count:values[4],last_seen_at:values[5],reason:values[6]});
     }else if(sql.includes("UPDATE cohort_regression_events SET state='resolved'")){
      const e=events.find(x=>x.event_id===values[2]);if(e)Object.assign(e,{state:'resolved',last_seen_at:values[0],resolved_at:values[1]});
     }else if(sql.includes('INSERT INTO operator_audit_events'))audits.push(String(values[2]));
     return {success:true,meta:{changes:1}};
    }
   };
   return stmt as unknown as D1PreparedStatement;
  },
  async batch(statements:D1PreparedStatement[]){return Promise.all(statements.map(x=>x.run()));}
 } as unknown as D1Database;
 return {db,trends,events,audits};
}
describe('D1 cohort evaluation',()=>{
 it('persists trends and detects a canary regression against stable',async()=>{
  const now=Date.parse('2026-12-23T10:00:00.000Z');
  const presence=[
   {agentId:agentFor('stable'),lastHeartbeatUtc:new Date(now).toISOString(),heartbeatCount:1,configSeq:1,configVersion:'v1',signatureValidity:true},
   {agentId:agentFor('canary-1'),lastHeartbeatUtc:new Date(now).toISOString(),heartbeatCount:1,configSeq:2,configVersion:'v2',signatureValidity:false}
  ];
  const {db,trends,events,audits}=makeDb(presence);
  const result=await evaluateCohortsOnD1(db,{window:'1h',baselineCohortId:'stable',actorId:'operator'},{},now);
  const canary=result.rows.find(x=>x.cohort_id==='canary-1')!;
  expect(result.rows).toHaveLength(5);
  expect(canary.machine_count).toBe(1);
  expect(canary.active_event_count).toBeGreaterThan(0);
  expect(result.active_events.length).toBeGreaterThan(0);
  expect(trends).toHaveLength(5);
  expect(events.length).toBe(result.active_events.length);
  expect(audits).toContain('cohort.regression_triggered');
 });
});
