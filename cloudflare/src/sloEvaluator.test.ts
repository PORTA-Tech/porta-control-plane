import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
import { evaluateSLOGatesOnD1, type SLOMetricsOnD1 } from './sloEvaluator.js';

function makeDb(initialRolloutState: string | null = null) {
  const samples: Array<{ cohort_id:string; sampled_at_ms:number; metrics_json:string }> = [];
  const gates = new Map<string,{tripped:number;healthy_since_ms:number|null}>();
  const transitions: Array<{from:string;to:string}> = [];
  const audits: string[] = [];
  let rolloutState = initialRolloutState;
  let cooldown: string | null = null;
  let lockOwner: string | null = null;
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values=args; return statement; },
        async first<T>() {
          if (sql.includes('FROM slo_gate_state')) return (gates.get(String(values[0])) ?? null) as T | null;
          if (sql.includes('FROM rollout_runtime_state')) return (rolloutState ? {rollout_state:rolloutState,cooldown_until_utc:cooldown} : null) as T | null;
          if (sql.includes('FROM config_runtime_state')) return null;
          return null;
        },
        async all<T>() {
          if (sql.includes('FROM slo_metric_samples')) {
            const rows=samples.filter(x=>x.cohort_id===String(values[0])&&x.sampled_at_ms>=Number(values[1]))
              .sort((a,b)=>a.sampled_at_ms-b.sampled_at_ms).map(x=>({metrics_json:x.metrics_json}));
            return {success:true,results:rows as T[]};
          }
          return {success:true,results:[] as T[]};
        },
        async run() {
          if (sql.includes('UPDATE slo_evaluation_lock')) {
            if (sql.includes('SET owner_token=NULL')) {
              if (lockOwner!==String(values[0])) return {success:true,meta:{changes:0}};
              lockOwner=null;return {success:true,meta:{changes:1}};
            }
            if(lockOwner!==null)return {success:true,meta:{changes:0}};
            lockOwner=String(values[0]);return {success:true,meta:{changes:1}};
          }
          if (sql.includes('DELETE FROM slo_metric_samples')) {
            for(let i=samples.length-1;i>=0;i--)if(samples[i]!.cohort_id===String(values[0])&&samples[i]!.sampled_at_ms<Number(values[1]))samples.splice(i,1);
          } else if (sql.includes('INSERT INTO slo_metric_samples')) {
            samples.push({cohort_id:String(values[1]),sampled_at_ms:Number(values[2]),metrics_json:String(values[5])});
          } else if (sql.includes('INSERT INTO slo_gate_state')) {
            gates.set(String(values[0]),{tripped:Number(values[1]),healthy_since_ms:values[2]===null?null:Number(values[2])});
          } else if (sql.includes('INSERT INTO rollout_transitions')) {
            if (sql.includes("'ROLLED_BACK','COOLDOWN'")) transitions.push({from:'ROLLED_BACK',to:'COOLDOWN'}); else transitions.push({from:String(values[1]),to:String(values[2])});
          } else if (sql.includes('INSERT INTO rollout_runtime_state')) {
            rolloutState=String(values[0]);cooldown=null;
          } else if (sql.includes("UPDATE rollout_runtime_state SET rollout_state='COOLDOWN'")) {
            rolloutState='COOLDOWN';cooldown=String(values[0]);
          } else if (sql.includes("UPDATE rollout_runtime_state SET rollout_state='IDLE'")) {
            rolloutState='IDLE';cooldown=null;
          } else if (sql.includes('INSERT INTO operator_audit_events')) {
            audits.push(String(values[2]));
          }
          return {success:true,meta:{changes:1}};
        }
      };
      return statement as unknown as D1PreparedStatement;
    },
    async batch(statements: D1PreparedStatement[]) {
      return Promise.all(statements.map(statement=>statement.run()));
    }
  } as unknown as D1Database;
  return {db,samples,gates,transitions,audits,getRollout:()=>rolloutState};
}
const sample=(cohortId:string,values:Partial<SLOMetricsOnD1>={}):SLOMetricsOnD1=>({
  cohortId,windowStartUtc:'2026-12-23T10:00:00.000Z',windowEndUtc:'2026-12-23T10:01:00.000Z',
  errorRatePct:0.1,p99LatencyMs:100,degradationRatePct:0.2,heartbeatGapIntervals:0,...values
});

describe('D1 SLO evaluator',()=>{
  it('persists rolling samples and trips a gate only once',async()=>{
    const {db,gates,audits}=makeDb('IDLE');
    const first=await evaluateSLOGatesOnD1(db,sample('canary-1',{errorRatePct:0.9,p99LatencyMs:260,degradationRatePct:1.3,heartbeatGapIntervals:3}),'operator',{},Date.parse('2026-12-23T10:01:00.000Z'));
    expect(first.breached).toBe(true);expect(first.triggerAction).toBe(true);expect(first.tripped).toBe(true);
    expect(first.autoAction).toBeUndefined();
    expect(gates.get('canary-1')?.tripped).toBe(1);
    expect(audits).toContain('slo.gate_tripped');
    const second=await evaluateSLOGatesOnD1(db,sample('canary-1',{errorRatePct:0.9,p99LatencyMs:260,degradationRatePct:1.3,heartbeatGapIntervals:3}),'operator',{},Date.parse('2026-12-23T10:02:00.000Z'));
    expect(second.triggerAction).toBe(false);expect(second.tripped).toBe(true);
  });
  it('runs the source rollout auto-halt/rollback sequence for a first breach while monitoring',async()=>{
    const {db,transitions}=makeDb('MONITORING');
    const result=await evaluateSLOGatesOnD1(db,sample('canary-5',{errorRatePct:1}),'operator',{},Date.parse('2026-12-23T10:01:00.000Z'));
    expect(result.autoAction).toMatchObject({actionTaken:true,fromState:'MONITORING',toState:'COOLDOWN',rollbackApplied:false});
    expect(result.rolloutState).toBe('COOLDOWN');
    expect(transitions.map(x=>x.to)).toEqual(['HALTED','ROLLED_BACK','COOLDOWN']);
  });
});
