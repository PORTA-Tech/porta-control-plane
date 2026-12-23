import type { D1Database } from './sentReports.js';
import { appendOperatorAuditEventOnD1 } from './operatorAuditStore.js';

export interface SLOMetricsOnD1 {
  windowStartUtc: string;
  windowEndUtc: string;
  cohortId: string;
  errorRatePct: number;
  p99LatencyMs: number;
  degradationRatePct: number;
  heartbeatGapIntervals: number;
}
interface Thresholds {
  errorRatePct: number;
  p99LatencyMs: number;
  degradationRatePct: number;
  heartbeatGapIntervals: number;
}
interface Config {
  trigger: Thresholds;
  recovery: Thresholds;
  rollingWindowMs: number;
  recoveryHoldMs: number;
}
export interface AggregatedSLOOnD1 {
  windowStartUtc: string;
  windowEndUtc: string;
  cohortId: string;
  sampleCount: number;
  errorRatePct: number;
  p99LatencyMs: number;
  degradationRatePct: number;
  heartbeatGapIntervals: number;
}
export interface SLOGateDecisionOnD1 {
  breached: boolean;
  triggerAction: boolean;
  recovered: boolean;
  tripped: boolean;
  aggregated: AggregatedSLOOnD1;
}
export interface AutoRollbackResultOnD1 {
  state: string;
  actionTaken: boolean;
  fromState: string;
  toState: string;
  rollbackApplied: boolean;
  reason: string;
  cooldownUntilUtc: string | undefined;
}
function numberSetting(env: Record<string, unknown>, key: string, fallback: number): number {
  const parsed = Number(env[key]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}
function readConfig(env: Record<string, unknown>): Config {
  return {
    trigger: {
      errorRatePct: numberSetting(env, 'SLO_TRIGGER_ERROR_RATE_PCT', 0.5),
      p99LatencyMs: numberSetting(env, 'SLO_TRIGGER_P99_LATENCY_MS', 250),
      degradationRatePct: numberSetting(env, 'SLO_TRIGGER_DEGRADATION_RATE_PCT', 1),
      heartbeatGapIntervals: numberSetting(env, 'SLO_TRIGGER_HEARTBEAT_GAP_INTERVALS', 2)
    },
    recovery: {
      errorRatePct: numberSetting(env, 'SLO_RECOVERY_ERROR_RATE_PCT', 0.3),
      p99LatencyMs: numberSetting(env, 'SLO_RECOVERY_P99_LATENCY_MS', 200),
      degradationRatePct: numberSetting(env, 'SLO_RECOVERY_DEGRADATION_RATE_PCT', 0.7),
      heartbeatGapIntervals: numberSetting(env, 'SLO_RECOVERY_HEARTBEAT_GAP_INTERVALS', 1)
    },
    rollingWindowMs: numberSetting(env, 'SLO_ROLLING_WINDOW_MS', 300000),
    recoveryHoldMs: numberSetting(env, 'SLO_RECOVERY_HOLD_MS', 600000)
  };
}
function over(value: AggregatedSLOOnD1, threshold: Thresholds): boolean {
  return value.errorRatePct > threshold.errorRatePct || value.p99LatencyMs > threshold.p99LatencyMs ||
    value.degradationRatePct > threshold.degradationRatePct ||
    value.heartbeatGapIntervals > threshold.heartbeatGapIntervals;
}
function aggregate(cohortId: string, samples: SLOMetricsOnD1[]): AggregatedSLOOnD1 {
  const count = Math.max(1, samples.length);
  return {
    windowStartUtc: samples[0]?.windowStartUtc ?? new Date().toISOString(),
    windowEndUtc: samples[samples.length - 1]?.windowEndUtc ?? new Date().toISOString(),
    cohortId,
    sampleCount: count,
    errorRatePct: samples.reduce((sum, item) => sum + item.errorRatePct, 0) / count,
    p99LatencyMs: samples.reduce((max, item) => Math.max(max, item.p99LatencyMs), 0),
    degradationRatePct: samples.reduce((sum, item) => sum + item.degradationRatePct, 0) / count,
    heartbeatGapIntervals: samples.reduce((max, item) => Math.max(max, item.heartbeatGapIntervals), 0)
  };
}
async function transition(
  db: D1Database, from: string, to: string, actor: string, reason: string, now: string
): Promise<void> {
  const allowed: Record<string, string[]> = {
    IDLE: ['PROMOTING', 'HALTED'], PROMOTING: ['MONITORING', 'HALTED'],
    MONITORING: ['PROMOTING', 'ROLLED_BACK', 'HALTED', 'IDLE'],
    HALTED: ['ROLLED_BACK', 'COOLDOWN'], ROLLED_BACK: ['COOLDOWN'], COOLDOWN: ['IDLE']
  };
  if (from !== to && !allowed[from]?.includes(to)) throw new Error(`Invalid rollout transition: ${from} -> ${to}`);
  await db.prepare(`INSERT INTO rollout_transitions
    (transition_id,from_state,to_state,actor_id,reason,at_utc,changed,idempotent,accepted,error_code)
    VALUES(?,?,?,?,?,?,?,?,1,NULL)`).bind(crypto.randomUUID(),from,to,actor,reason,now,from===to?0:1,from===to?1:0).run();
  await db.prepare(`INSERT INTO rollout_runtime_state(state_id,rollout_state,cooldown_until_utc,updated_at_utc)
    VALUES('current',?,NULL,?) ON CONFLICT(state_id) DO UPDATE SET
    rollout_state=excluded.rollout_state,updated_at_utc=excluded.updated_at_utc`).bind(to,now).run();
  await appendOperatorAuditEventOnD1(db,actor,'rollout.transition','rollout_state_machine',{from,to,reason,idempotent:from===to});
}
async function clearElapsedCooldown(db: D1Database, nowMs: number, now: string): Promise<void> {
  const row = await db.prepare(`SELECT rollout_state,cooldown_until_utc FROM rollout_runtime_state WHERE state_id='current'`)
    .first<{rollout_state:string;cooldown_until_utc:string|null}>();
  if (row?.cooldown_until_utc && Date.parse(row.cooldown_until_utc) <= nowMs) {
    await db.prepare(`INSERT INTO rollout_transitions
      (transition_id,from_state,to_state,actor_id,reason,at_utc,changed,idempotent,accepted,error_code)
      VALUES(?,?,'IDLE','system','cooldown_elapsed',?,1,0,1,NULL)`)
      .bind(crypto.randomUUID(),row.rollout_state,now).run();
    await db.prepare(`UPDATE rollout_runtime_state SET rollout_state='IDLE',cooldown_until_utc=NULL,updated_at_utc=? WHERE state_id='current'`).bind(now).run();
    await appendOperatorAuditEventOnD1(db,'system','rollout.cooldown_cleared','rollout_state_machine',{previousCooldownUntilUtc:row.cooldown_until_utc});
  }
}
async function executeAutoRollback(db: D1Database, actor: string, reason: string, nowMs: number, now: string): Promise<AutoRollbackResultOnD1 | undefined> {
  const row = await db.prepare(`SELECT rollout_state,cooldown_until_utc FROM rollout_runtime_state WHERE state_id='current'`)
    .first<{rollout_state:string;cooldown_until_utc:string|null}>();
  const from = row?.rollout_state ?? 'IDLE';
  if (from === 'COOLDOWN' || from === 'ROLLED_BACK') {
    return {state:from,actionTaken:false,fromState:from,toState:from,rollbackApplied:false,reason,cooldownUntilUtc:row?.cooldown_until_utc ?? undefined};
  }
  let state = from;
  if (state === 'PROMOTING' || state === 'MONITORING' || state === 'IDLE') {
    await transition(db,state,'HALTED',actor,`auto_halt:${reason}`,now);
    state='HALTED';
  }
  if (state === 'HALTED') {
    await transition(db,state,'ROLLED_BACK',actor,`auto_rollback:${reason}`,now);
    state='ROLLED_BACK';
  }
  const config = await db.prepare(`SELECT current_config_seq,current_config_version,previous_config_seq,previous_config_version
    FROM config_runtime_state WHERE state_id='current'`).first<{
      current_config_seq:number;current_config_version:string;previous_config_seq:number|null;previous_config_version:string|null
    }>();
  let rollbackApplied = false;
  if (config && config.previous_config_seq !== null && config.previous_config_version &&
      config.previous_config_seq < config.current_config_seq) {
    await db.prepare(`UPDATE config_runtime_state SET current_config_seq=previous_config_seq,
      current_config_version=previous_config_version,applied_at_utc=? WHERE state_id='current'`).bind(now).run();
    rollbackApplied = true;
    await appendOperatorAuditEventOnD1(db,actor,'rollout.config_reverted','runtime_state',{
      reason,fromConfigSeq:config.current_config_seq,toConfigSeq:config.previous_config_seq,
      fromConfigVersion:config.current_config_version,toConfigVersion:config.previous_config_version
    });
  }
  const cooldown = new Date(nowMs + 30*60_000).toISOString();
  await db.prepare(`UPDATE rollout_runtime_state SET rollout_state='COOLDOWN',cooldown_until_utc=?,updated_at_utc=? WHERE state_id='current'`)
    .bind(cooldown,now).run();
  await db.prepare(`INSERT INTO rollout_transitions
    (transition_id,from_state,to_state,actor_id,reason,at_utc,changed,idempotent,accepted,error_code)
    VALUES(?,'ROLLED_BACK','COOLDOWN',?,?,?,1,0,1,NULL)`).bind(crypto.randomUUID(),actor,`auto_rollback_cooldown:${reason}`,now).run();
  await appendOperatorAuditEventOnD1(db,actor,'rollout.cooldown_set','rollout_state_machine',{cooldownUntilUtc:cooldown,minutes:30,changed:true});
  await appendOperatorAuditEventOnD1(db,actor,'rollout.auto_rollback_executed','rollout_state_machine',{
    reason,rollbackApplied,stateAfter:'COOLDOWN',cooldownUntilUtc:cooldown
  });
  return {state:'COOLDOWN',actionTaken:true,fromState:from,toState:'COOLDOWN',rollbackApplied,reason,cooldownUntilUtc:cooldown};
}
export async function evaluateSLOGatesOnD1(
  db: D1Database, metrics: SLOMetricsOnD1, actorId: string, env: Record<string, unknown>, nowMs = Date.now()
): Promise<SLOGateDecisionOnD1 & {rolloutState:string;autoAction?:AutoRollbackResultOnD1}> {
  const cohort = metrics.cohortId || 'unknown';
  const now = new Date(nowMs).toISOString();
  const owner = crypto.randomUUID();
  const lease = new Date(nowMs + 120_000).toISOString();
  const acquired = await db.prepare(`UPDATE slo_evaluation_lock SET owner_token=?,lease_until_utc=?
    WHERE lock_id='slo-evaluation' AND (owner_token IS NULL OR lease_until_utc IS NULL OR lease_until_utc<=?)`)
    .bind(owner,lease,now).run();
  if ((acquired.meta?.changes ?? 0) !== 1) throw new Error('SLO evaluation is already running; retry shortly.');
  try {
    await clearElapsedCooldown(db,nowMs,now);
    const config = readConfig(env);
    await db.prepare(`DELETE FROM slo_metric_samples WHERE cohort_id=? AND sampled_at_ms<?`).bind(cohort,nowMs-config.rollingWindowMs).run();
    await db.prepare(`INSERT INTO slo_metric_samples(sample_id,cohort_id,sampled_at_ms,window_start_utc,window_end_utc,metrics_json)
      VALUES(?,?,?,?,?,?)`).bind(crypto.randomUUID(),cohort,nowMs,metrics.windowStartUtc,metrics.windowEndUtc,JSON.stringify(metrics)).run();
    const result = await db.prepare(`SELECT metrics_json FROM slo_metric_samples
      WHERE cohort_id=? AND sampled_at_ms>=? ORDER BY sampled_at_ms ASC`).bind(cohort,nowMs-config.rollingWindowMs).all<{metrics_json:string}>();
    const samples = (result.results ?? []).map(row => JSON.parse(row.metrics_json) as SLOMetricsOnD1);
    const aggregated = aggregate(cohort,samples);
    const breached = over(aggregated,config.trigger);
    const recoveryHealthy = !over(aggregated,config.recovery);
    const previous = await db.prepare(`SELECT tripped,healthy_since_ms FROM slo_gate_state WHERE cohort_id=?`)
      .bind(cohort).first<{tripped:number;healthy_since_ms:number|null}>();
    const state = {tripped:previous?.tripped===1,healthySinceMs:previous?.healthy_since_ms ?? undefined};
    let triggerAction=false,recovered=false;
    if (breached) {
      if (!state.tripped) {
        triggerAction=true;
        await appendOperatorAuditEventOnD1(db,actorId,'slo.gate_tripped','slo_evaluator',{
          cohortId:cohort,errorRatePct:Number(aggregated.errorRatePct.toFixed(4)),p99LatencyMs:aggregated.p99LatencyMs,
          degradationRatePct:Number(aggregated.degradationRatePct.toFixed(4)),heartbeatGapIntervals:aggregated.heartbeatGapIntervals
        });
      }
      state.tripped=true;state.healthySinceMs=undefined;
    } else if (state.tripped) {
      if (recoveryHealthy) {
        if (!state.healthySinceMs) state.healthySinceMs=nowMs;
        if (nowMs-state.healthySinceMs>=config.recoveryHoldMs) {
          state.tripped=false;state.healthySinceMs=undefined;recovered=true;
          await appendOperatorAuditEventOnD1(db,actorId,'slo.gate_rearmed','slo_evaluator',{cohortId:cohort,recoveryHoldMs:config.recoveryHoldMs});
        }
      } else state.healthySinceMs=undefined;
    }
    await db.prepare(`INSERT INTO slo_gate_state(cohort_id,tripped,healthy_since_ms,updated_at_utc)
      VALUES(?,?,?,?) ON CONFLICT(cohort_id) DO UPDATE SET tripped=excluded.tripped,
      healthy_since_ms=excluded.healthy_since_ms,updated_at_utc=excluded.updated_at_utc`)
      .bind(cohort,state.tripped?1:0,state.healthySinceMs ?? null,now).run();
    let autoAction:AutoRollbackResultOnD1|undefined;
    const currentRollout = await db.prepare(`SELECT rollout_state FROM rollout_runtime_state WHERE state_id='current'`)
      .first<{rollout_state:string}>();
    if (triggerAction && (currentRollout?.rollout_state === 'PROMOTING' || currentRollout?.rollout_state === 'MONITORING')) {
      autoAction=await executeAutoRollback(db,actorId,'slo_breach',nowMs,now);
    }
    const rollout = await db.prepare(`SELECT rollout_state FROM rollout_runtime_state WHERE state_id='current'`)
      .first<{rollout_state:string}>();
    const response:SLOGateDecisionOnD1 & {rolloutState:string;autoAction?:AutoRollbackResultOnD1} = {
      breached,triggerAction,recovered,tripped:state.tripped,aggregated,rolloutState:rollout?.rollout_state ?? 'IDLE'
    };
    if (autoAction) response.autoAction=autoAction;
    return response;
  } finally {
    await db.prepare(`UPDATE slo_evaluation_lock SET owner_token=NULL,lease_until_utc=NULL
      WHERE lock_id='slo-evaluation' AND owner_token=?`).bind(owner).run();
  }
}
