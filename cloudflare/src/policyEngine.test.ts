import { describe, expect, it } from 'vitest';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
import { evaluatePolicyEngineOnD1, getPolicyEngineStateOnD1 } from './policyEngine.js';

function database(initialState?: Record<string, unknown>, failBatch = false) {
  let stateJson: string | null = initialState ? JSON.stringify(initialState) : null;
  let lockOwner: string | null = null;
  const commands: Record<string, unknown>[] = [];
  const traces: Record<string, unknown>[] = [];
  const metrics = new Map<string, number>();
  const audit: Record<string, unknown>[] = [];
  const db = {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first<T>() {
          if (sql.includes('FROM policy_engine_runtime_state')) {
            return (stateJson ? { state_json: stateJson } : null) as T | null;
          }
          return null;
        },
        async all<T>() { return { success: true, results: [] as T[] }; },
        async run() {
          if (sql.includes('UPDATE policy_engine_execution_lock')) {
            if (sql.includes('SET owner_token = NULL')) {
              if (lockOwner !== String(values[0])) return { success: true, meta: { changes: 0 } };
              lockOwner = null;
              return { success: true, meta: { changes: 1 } };
            }
            if (lockOwner !== null) return { success: true, meta: { changes: 0 } };
            lockOwner = String(values[0]);
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT INTO policy_engine_runtime_state')) stateJson = String(values[0]);
          else if (sql.includes('INSERT INTO signed_intervention_commands')) commands.push(JSON.parse(String(values[10])) as Record<string, unknown>);
          else if (sql.includes('INSERT OR IGNORE INTO audit_decision_traces')) traces.push({
            trace_id: values[0], correlation_id: values[1], timestamp: values[2],
            policy_id: values[3], state_version: values[4], target_service: values[5],
            metrics_snapshot_json: values[6], condition_result: values[7],
            action_decision: values[8], action_parameters_json: values[9],
            confidence_score: values[10], triggered_by: values[11], signature_json: values[12]
          });
          else if (sql.includes('INSERT INTO audit_metrics')) {
            const key = String(values[0]); metrics.set(key, Number(values[2]));
          } else if (sql.includes('UPDATE audit_metrics')) {
            const key = String(values[0]); metrics.set(key, (metrics.get(key) ?? 0) + Number(values[1]));
          } else if (sql.includes('INSERT INTO operator_audit_events')) audit.push({ action: values[2], actor: values[1] });
          else if (sql.includes('INSERT INTO audit_outbox')) audit.push({ topic: values[2] });
          return { success: true, meta: { changes: 1 } };
        }
      };
      return statement as unknown as D1PreparedStatement;
    }
    ,
    async batch(statements: D1PreparedStatement[]) {
      if (failBatch) throw new Error('simulated D1 transaction failure');
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    }
  } as unknown as D1Database;
  return { db, commands, traces, metrics, audit, getState: () => stateJson };
}
function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`).join(',')}}`;
}
const signingPair = generateKeyPairSync('ed25519');
const signingKeyForVerification = signingPair.publicKey;
function originalDeterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function signingKey() {
  return signingPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}
const cpuRequest = (timestamp: string, extra: Record<string, unknown> = {}) => ({
  environment: 'prod', service: 'payments-api', region: 'us-east-1', timestamp,
  metrics: [{ schema_name: 'control.telemetry.metric', metric_name: 'cpu_usage_percent',
    aggregation: 'p95' as const, window_seconds: 60, value: 95 }],
  ...extra
});

describe('Cloudflare D1 policy engine', () => {
  it('evaluates, applies limits, persists state, and signs commands and decision traces', async () => {
    const { db, commands, traces, audit, metrics } = database();
    const result = await evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:00:00.000Z'), signingKey());
    expect(result.triggered_policy_ids_in_order).toEqual(['018f9b74-ff6a-7b10-baa1-6f4e77a2d901']);
    expect(result.signed_commands[0]).toMatchObject({
      action: 'scale_horizontal', parameters: { desired_replicas: 10 }, state_version: 1,
      signature: { algorithm: 'Ed25519', key_id: 'cp-root-key-01' }
    });
    expect(result.signed_commands[0]?.signature.signature).not.toBe('');
    const command = result.signed_commands[0]!;
    expect(command.command_id).toBe(originalDeterministicUuid(
      `018f9b74-ff6a-7b10-baa1-6f4e77a2d901:prod/payments-api:1:2026-12-23T10:00:00.000Z`
    ));
    const { signature: _signature, signature_input_hash, ...signedPayload } = command;
    expect(signedPayload).toEqual({
      command_id: originalDeterministicUuid(
        '018f9b74-ff6a-7b10-baa1-6f4e77a2d901:prod/payments-api:1:2026-12-23T10:00:00.000Z'
      ),
      policy_id: '018f9b74-ff6a-7b10-baa1-6f4e77a2d901',
      target_service: 'payments-api',
      action: 'scale_horizontal',
      parameters: { desired_replicas: 10, reason: 'cpu_p95_above_85_percent' },
      issued_at: '2026-12-23T10:00:00.000Z',
      expires_at: '2026-12-23T10:05:00.000Z',
      state_version: 1
    });
    const expectedHash = createHash('sha256').update(canonicalize(signedPayload)).digest('hex');
    expect(signature_input_hash).toBe(expectedHash);
    expect(verify(null, Buffer.from(expectedHash, 'utf8'), signingKeyForVerification, Buffer.from(command.signature.signature, 'base64'))).toBe(true);
    expect(commands).toHaveLength(1);
    const trace = traces.find(item => item.action_decision === 'intervene')!;
    const traceSignature = JSON.parse(String(trace.signature_json)) as {
      algorithm: string; key_id: string; signature: string;
    };
    const unsignedTrace = {
      trace_id: trace.trace_id, correlation_id: trace.correlation_id, timestamp: trace.timestamp,
      policy_id: trace.policy_id, state_version: trace.state_version, target_service: trace.target_service,
      metrics_snapshot: JSON.parse(String(trace.metrics_snapshot_json)),
      condition_result: Boolean(trace.condition_result), action_decision: trace.action_decision,
      action_parameters: JSON.parse(String(trace.action_parameters_json)),
      confidence_score: trace.confidence_score, triggered_by: trace.triggered_by
    };
    const traceHash = createHash('sha256').update(canonicalize(unsignedTrace)).digest('hex');
    expect(traceSignature).toMatchObject({ algorithm: 'Ed25519', key_id: 'cp-root-key-01' });
    expect(verify(null, Buffer.from(traceHash, 'utf8'), signingKeyForVerification,
      Buffer.from(traceSignature.signature, 'base64'))).toBe(true);
    expect([...metrics.keys()].some(key => key.startsWith('audit_traces_written_total:'))).toBe(true);
    expect([...metrics.keys()].some(key => key.startsWith('correlation_trace_complete_total:'))).toBe(true);
    expect(audit).toHaveLength(2);
    await expect(getPolicyEngineStateOnD1(db, 'prod', 'payments-api')).resolves.toMatchObject({ replicas: 10, version: 1 });
  });

  it('enforces cooldown and the kill switch without issuing another command', async () => {
    const { db, commands } = database();
    const key = signingKey();
    await evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:00:00.000Z'), key);
    const cooldown = await evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:01:00.000Z'), key);
    expect(cooldown.blocked_policy_ids).toContain('018f9b74-ff6a-7b10-baa1-6f4e77a2d901');
    expect(commands).toHaveLength(1);
    const killed = await evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:10:00.000Z', { kill_switch_enabled: false }), key);
    expect(killed.signed_commands).toHaveLength(0);
    expect(commands).toHaveLength(1);
  });

  it('enforces the per-policy hourly trigger cap', async () => {
    const recent = '2026-12-23T09:30:00.000Z';
    const populated = {
      services: {
        'prod/payments-api': { replicas: 8, last_scale_time: null, last_policy_trigger: null, trigger_count_last_hour: 6, version: 0 },
        'prod/checkout-api': { replicas: 12, last_scale_time: null, last_policy_trigger: null, trigger_count_last_hour: 0, version: 0 }
      },
      policies: {
        '018f9b74-ff6a-7b10-baa1-6f4e77a2d901': {
          last_trigger_at: null, trigger_timestamps: Array(6).fill(recent)
        }
      },
      intervention_timestamps: [], scale_events: {}, traffic_shift_events: {}
    };
    const { db, commands } = database(populated);
    const result = await evaluatePolicyEngineOnD1(
      db, cpuRequest('2026-12-23T10:00:00.000Z'), signingKey()
    );
    expect(result.blocked_policy_ids).toContain('018f9b74-ff6a-7b10-baa1-6f4e77a2d901');
    expect(commands).toHaveLength(0);
  });

  it('enforces the global hourly intervention cap', async () => {
    const populated = {
      services: {
        'prod/payments-api': { replicas: 8, last_scale_time: null, last_policy_trigger: null, trigger_count_last_hour: 0, version: 0 },
        'prod/checkout-api': { replicas: 12, last_scale_time: null, last_policy_trigger: null, trigger_count_last_hour: 0, version: 0 }
      },
      policies: {},
      intervention_timestamps: Array(30).fill('2026-12-23T09:30:00.000Z'),
      scale_events: {}, traffic_shift_events: {}
    };
    const { db, commands } = database(populated);
    const result = await evaluatePolicyEngineOnD1(
      db, cpuRequest('2026-12-23T10:00:00.000Z'), signingKey()
    );
    expect(result.blocked_policy_ids).toContain('018f9b74-ff6a-7b10-baa1-6f4e77a2d901');
    expect(commands).toHaveLength(0);
  });

  it('caps traffic shifting at the original 50 percent per hour limit', async () => {
    const populated = {
      services: {
        'prod/payments-api': { replicas: 8, last_scale_time: null, last_policy_trigger: null, trigger_count_last_hour: 0, version: 0 },
        'prod/checkout-api': { replicas: 12, last_scale_time: null, last_policy_trigger: null, trigger_count_last_hour: 0, version: 0 }
      },
      policies: {},
      intervention_timestamps: [],
      scale_events: {},
      traffic_shift_events: {
        'prod/checkout-api': [{ timestamp: '2026-12-23T09:30:00.000Z', shift: 40 }]
      }
    };
    const { db, commands } = database(populated);
    const result = await evaluatePolicyEngineOnD1(db, {
      environment: 'prod', service: 'checkout-api', timestamp: '2026-12-23T10:00:00.000Z',
      metrics: [{ schema_name: 'control.telemetry.metric', metric_name: 'http_latency_ms',
        aggregation: 'p99', window_seconds: 120, value: 900 }]
    }, signingKey());
    expect(result.signed_commands[0]?.parameters).toMatchObject({ shift_percentage: 10 });
    expect(commands).toHaveLength(1);
  });

  it('does not persist commands or advance runtime state when the atomic D1 commit fails', async () => {
    const { db, commands, traces, getState } = database(undefined, true);
    await expect(evaluatePolicyEngineOnD1(
      db, cpuRequest('2026-12-23T10:00:00.000Z'), signingKey()
    )).rejects.toThrow('simulated D1 transaction failure');
    expect(commands).toHaveLength(0);
    expect(traces.some(trace => trace.action_decision === 'intervene')).toBe(false);
    expect(getState()).toBeNull();
  });

  it('fails closed when the signing key is missing and does not persist runtime state', async () => {
    const { db, commands, getState } = database();
    await expect(evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:00:00.000Z'), '')).rejects.toThrow('private key is not configured');
    expect(commands).toHaveLength(0);
    expect(getState()).toBeNull();
  });

  it('fails closed when persisted runtime state has an invalid structure', async () => {
    const { db, commands, getState } = database({
      services: null, policies: {}, intervention_timestamps: [], scale_events: {}, traffic_shift_events: {}
    });
    await expect(evaluatePolicyEngineOnD1(
      db, cpuRequest('2026-12-23T10:00:00.000Z'), signingKey()
    )).rejects.toThrow();
    expect(commands).toHaveLength(0);
    expect(JSON.parse(String(getState()))).toMatchObject({ services: null });
  });

  it('rejects a concurrent evaluation while another evaluation owns the durable lock', async () => {
    const { db } = database();
    const key = signingKey();
    const first = evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:00:00.000Z'), key);
    await expect(evaluatePolicyEngineOnD1(db, cpuRequest('2026-12-23T10:00:01.000Z'), key))
      .rejects.toThrow('already running');
    await first;
  });

  it('matches the original engine limits when D1 already contains runtime history', async () => {
    const populated = {
      services: {
        'prod/payments-api': { replicas: 18, last_scale_time: '2026-12-23T10:00:00.000Z',
          last_policy_trigger: 'previous-policy', trigger_count_last_hour: 6, version: 6 },
        'prod/checkout-api': { replicas: 12, last_scale_time: null, last_policy_trigger: null,
          trigger_count_last_hour: 0, version: 0 }
      },
      policies: {
        '018f9b74-ff6a-7b10-baa1-6f4e77a2d901': {
          last_trigger_at: '2026-12-23T10:00:00.000Z',
          trigger_timestamps: ['2026-12-23T10:00:00.000Z']
        }
      },
      intervention_timestamps: ['2026-12-23T10:00:00.000Z'],
      scale_events: {
        'prod/payments-api': [
          { timestamp: '2026-12-23T10:04:00.000Z', delta: 4 }
        ]
      },
      traffic_shift_events: {}
    };
    const { db } = database(populated);
    const result = await evaluatePolicyEngineOnD1(
      db, cpuRequest('2026-12-23T10:10:00.000Z'), signingKey()
    );
    expect(result.triggered_policy_ids_in_order).toEqual(['018f9b74-ff6a-7b10-baa1-6f4e77a2d901']);
    expect(result.signed_commands[0]).toMatchObject({
      parameters: { desired_replicas: 20 }, state_version: 7
    });
    await expect(getPolicyEngineStateOnD1(db, 'prod', 'payments-api'))
      .resolves.toMatchObject({ replicas: 20, version: 7, trigger_count_last_hour: 7 });
  });
});
