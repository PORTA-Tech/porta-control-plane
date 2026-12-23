import { describe, expect, it } from 'vitest';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
import { evaluateExperimentOnD1, listExperimentEventsOnD1, stopExperimentOnD1 } from './experimentEvaluation.js';

function fakeDb() {
  let lockOwner: string | null = null;
  let runtime: Record<string, unknown> | null = null;
  const events: Array<Record<string, unknown>> = [];
  const trends: Array<Record<string, unknown>> = [];
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first<T>() {
          if (sql.includes('FROM experiments')) {
            if (!runtime) return null;
            if (sql.includes('runtime_key = ?') && runtime.runtime_key !== values[0]) return null;
            if (sql.includes('experiment_id=?') && runtime.experiment_id !== values[0]) return null;
            return runtime as T;
          }
          if (sql.includes('FROM cohort_regression_events')) return null;
          return null;
        },
        async all<T>() {
          if (sql.includes('FROM agent_presence')) return { success: true, results: [] as T[] };
          if (sql.includes('FROM cohort_regression_events')) return { success: true, results: [] as T[] };
          if (sql.includes('FROM cohort_trend_samples')) {
            const rows = trends.filter(row => row.cohort_id === values[0] && Number(row.sampled_at_ms) >= Number(values[1]));
            return { success: true, results: rows as T[] };
          }
          if (sql.includes('FROM experiment_lifecycle_events')) {
            const rows = events.filter(row => !sql.includes('WHERE experiment_id=?') || row.experiment_id === values[0])
              .slice(-Number(values[sql.includes('WHERE experiment_id=?') ? 1 : 0]));
            return { success: true, results: rows as T[] };
          }
          return { success: true, results: [] as T[] };
        },
        async run() {
          if (sql.includes('UPDATE experiment_evaluation_lock')) {
            if (sql.includes('owner_token=NULL')) {
              if (lockOwner === String(values[0])) lockOwner = null;
              return { success: true, meta: { changes: 1 } };
            }
            if (lockOwner !== null) return { success: true, meta: { changes: 0 } };
            lockOwner = String(values[0]);
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT INTO experiments')) {
            runtime = {
              experiment_id: values[0], runtime_key: values[1], definition_json: values[2],
              last_verdict: values[3], state: values[4], events_json: values[5]
            };
          } else if (sql.includes('INSERT OR IGNORE INTO experiment_lifecycle_events')) {
            if (!events.some(row => row.event_id === values[0])) events.push({
              event_id: values[0], experiment_id: values[1], type: values[2],
              occurred_at_utc: values[3], message: values[4], verdict: values[5]
            });
          } else if (sql.includes('INSERT INTO cohort_trend_samples')) {
            trends.push({ sample_id: values[0], cohort_id: values[1], sampled_at_ms: values[2],
              error_rate_pct: values[3], p99_latency_ms: values[4], degradation_rate_pct: values[5] });
          } else if (sql.includes('DELETE FROM cohort_trend_samples')) {
            for (let i = trends.length - 1; i >= 0; i--) {
              if (trends[i]?.cohort_id === values[0] && Number(trends[i]?.sampled_at_ms) < Number(values[1])) trends.splice(i, 1);
            }
          }
          return { success: true, meta: { changes: 1 } };
        }
      };
      return statement as unknown as D1PreparedStatement;
    },
    async batch(statements: D1PreparedStatement[]) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    }
  } as unknown as D1Database;
  return { db, events, getRuntime: () => runtime };
}

describe('D1 experiment evaluation', () => {
  it('persists experiment definitions, verdicts and lifecycle events across reads', async () => {
    const { db, events, getRuntime } = fakeDb();
    const result = await evaluateExperimentOnD1(db, {
      actorId: 'operator-1',
      definition: { name: 'Canary validation', hypothesis: 'Canary improves reliability', min_sample_machines: 1 }
    });
    expect(result.verdict.status).toBe('inconclusive');
    expect(getRuntime()).toMatchObject({ state: 'active', last_verdict: 'inconclusive' });
    expect(events.some(event => event.type === 'ExperimentStarted')).toBe(true);
    expect(events.some(event => event.type === 'ExperimentVerdictChanged')).toBe(true);
    const listed = await listExperimentEventsOnD1(db, { experimentId: result.experiment_id });
    expect(listed.length).toBeGreaterThanOrEqual(2);
    expect(listed.some(event => event.type === 'ExperimentStarted')).toBe(true);
    const globalFallback = await listExperimentEventsOnD1(db, { experimentId: 'unknown-experiment' });
    expect(globalFallback.length).toBeGreaterThanOrEqual(2);
  });

  it('stops an existing experiment and records the operator event', async () => {
    const { db, events } = fakeDb();
    const result = await evaluateExperimentOnD1(db, {
      actorId: 'operator-1', definition: { name: 'Stop test' }
    });
    await expect(stopExperimentOnD1(db, {
      actorId: 'operator-2', experimentId: result.experiment_id, reason: 'Operator requested stop'
    })).resolves.toEqual({ stopped: true, experiment_id: result.experiment_id });
    expect(events.some(event => event.type === 'ExperimentStopped' && event.message === 'Operator requested stop')).toBe(true);
    await expect(stopExperimentOnD1(db, {
      actorId: 'operator-2', experimentId: result.experiment_id
    })).resolves.toEqual({ stopped: false, experiment_id: result.experiment_id });
  });

  it('fails closed when another evaluator holds the durable lock', async () => {
    const { db } = fakeDb();
    await evaluateExperimentOnD1(db, { actorId: 'operator-1', definition: { name: 'Lock test' } });
    // The fake releases the lock after each operation; exercise invalid lock state through a held owner.
    const statement = db.prepare("UPDATE experiment_evaluation_lock SET owner_token=?,lease_until_utc=? WHERE lock_id='experiment-evaluation' AND (owner_token IS NULL OR lease_until_utc IS NULL OR lease_until_utc<=?)");
    await statement.bind('held-owner', '2999-01-01T00:00:00.000Z', new Date().toISOString()).run();
    await expect(evaluateExperimentOnD1(db, { actorId: 'operator-1', definition: { name: 'Blocked test' } }))
      .rejects.toThrow('already running');
  });
});
