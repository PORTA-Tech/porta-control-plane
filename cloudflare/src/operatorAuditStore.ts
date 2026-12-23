import type { D1Database } from './sentReports.js';

export interface OperatorAuditEvent {
  eventId: string;
  actorId: string;
  action: string;
  target: string;
  occurredAtUtc: string;
  metadata?: Record<string, string | number | boolean | null>;
}
export interface AuditOutboxRecord {
  outboxId: string;
  dedupeKey: string;
  topic: string;
  createdAtUtc: string;
  payload: Record<string, unknown>;
  deliveredAtUtc?: string | null;
  attempts: number;
  lastError?: string | null;
}
interface AuditEventRow {
  event_id: string; actor_id: string; action: string; target: string;
  occurred_at_utc: string; metadata_json: string | null;
}
interface OutboxRow {
  outbox_id: string; dedupe_key: string; topic: string; created_at_utc: string;
  payload_json: string; delivered_at_utc: string | null; attempts: number; last_error: string | null;
}
function mapEvent(row: AuditEventRow): OperatorAuditEvent {
  let metadata: OperatorAuditEvent['metadata'];
  if (row.metadata_json) {
    try { metadata = JSON.parse(row.metadata_json) as OperatorAuditEvent['metadata']; }
    catch { metadata = undefined; }
  }
  return { eventId: row.event_id, actorId: row.actor_id, action: row.action, target: row.target,
    occurredAtUtc: row.occurred_at_utc, ...(metadata ? { metadata } : {}) };
}
function mapOutbox(row: OutboxRow): AuditOutboxRecord {
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(row.payload_json) as Record<string, unknown>; } catch { /* preserve safe empty payload */ }
  return { outboxId: row.outbox_id, dedupeKey: row.dedupe_key, topic: row.topic,
    createdAtUtc: row.created_at_utc, payload, deliveredAtUtc: row.delivered_at_utc,
    attempts: row.attempts, lastError: row.last_error };
}
export async function appendOperatorAuditEventOnD1(
  db: D1Database, actorId: string, action: string, target: string,
  metadata?: OperatorAuditEvent['metadata']
): Promise<OperatorAuditEvent> {
  const actor = actorId.trim(), eventAction = action.trim(), eventTarget = target.trim();
  if (!actor || !eventAction || !eventTarget) throw new Error('Invalid audit event');
  const event: OperatorAuditEvent = { eventId: crypto.randomUUID(), actorId: actor,
    action: eventAction, target: eventTarget, occurredAtUtc: new Date().toISOString(),
    ...(metadata !== undefined ? { metadata } : {}) };
  const outboxId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const statements = [
    db.prepare(`INSERT INTO operator_audit_events
      (event_id, actor_id, action, target, occurred_at_utc, metadata_json, created_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(event.eventId, event.actorId, event.action, event.target,
        event.occurredAtUtc, metadata === undefined ? null : JSON.stringify(metadata), createdAt),
    db.prepare(`INSERT INTO audit_outbox
      (outbox_id, dedupe_key, topic, created_at_utc, payload_json, delivered_at_utc, attempts, last_error)
      VALUES (?, ?, 'audit.event', ?, ?, NULL, 0, NULL)`).bind(outboxId, event.eventId, createdAt, JSON.stringify(event))
  ];
  if (!db.batch) throw new Error('D1 batch support is required for atomic audit persistence');
  const results = await db.batch(statements);
  if (results.some(result => (result.meta?.changes ?? 0) !== 1)) throw new Error('Audit event was not fully persisted');
  return event;
}
export async function listOperatorAuditEventsOnD1(db: D1Database, limit = 200): Promise<OperatorAuditEvent[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(5000, Math.trunc(limit))) : 200;
  const result = await db.prepare(`SELECT event_id, actor_id, action, target, occurred_at_utc, metadata_json
    FROM operator_audit_events ORDER BY occurred_at_utc DESC LIMIT ?`).bind(safeLimit).all<AuditEventRow>();
  return (result.results ?? []).map(mapEvent);
}
export async function listPendingAuditOutboxOnD1(db: D1Database, limit = 100): Promise<AuditOutboxRecord[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(5000, Math.trunc(limit))) : 100;
  const result = await db.prepare(`SELECT outbox_id, dedupe_key, topic, created_at_utc, payload_json,
    delivered_at_utc, attempts, last_error FROM audit_outbox
    WHERE delivered_at_utc IS NULL ORDER BY created_at_utc ASC LIMIT ?`).bind(safeLimit).all<OutboxRow>();
  return (result.results ?? []).map(mapOutbox);
}
export async function markAuditOutboxDeliveredOnD1(db: D1Database, outboxId: string, deliveredAt = new Date().toISOString()): Promise<boolean> {
  const result = await db.prepare(`UPDATE audit_outbox SET delivered_at_utc = ?, attempts = attempts + 1,
    last_error = NULL WHERE outbox_id = ? AND delivered_at_utc IS NULL`).bind(deliveredAt, outboxId).run();
  return (result.meta?.changes ?? 0) === 1;
}
export async function markAuditOutboxFailedOnD1(db: D1Database, outboxId: string, error: string): Promise<boolean> {
  const safeError = error.slice(0, 500);
  const result = await db.prepare(`UPDATE audit_outbox SET attempts = attempts + 1, last_error = ?
    WHERE outbox_id = ? AND delivered_at_utc IS NULL`).bind(safeError, outboxId).run();
  return (result.meta?.changes ?? 0) === 1;
}

export async function getAuditOutboxStatusOnD1(db: D1Database): Promise<{ queued: number; delivered: number; pending: number }> {
  const row = await db.prepare(`SELECT COUNT(*) AS queued,
    SUM(CASE WHEN delivered_at_utc IS NOT NULL THEN 1 ELSE 0 END) AS delivered,
    SUM(CASE WHEN delivered_at_utc IS NULL THEN 1 ELSE 0 END) AS pending
    FROM audit_outbox`).first<{ queued: number; delivered: number; pending: number }>();
  return { queued: Number(row?.queued ?? 0), delivered: Number(row?.delivered ?? 0), pending: Number(row?.pending ?? 0) };
}

export interface AuditOutboxDispatchSummary { scanned: number; delivered: number; skipped: number; failed: number; }
export async function dispatchAuditOutboxOnD1(db: D1Database, maxRecords = 100): Promise<AuditOutboxDispatchSummary> {
  const summary: AuditOutboxDispatchSummary = { scanned: 0, delivered: 0, skipped: 0, failed: 0 };
  const records = await listPendingAuditOutboxOnD1(db, maxRecords);
  for (const record of records) {
    summary.scanned++;
    const dispatchedAt = new Date().toISOString();
    const dispatchId = crypto.randomUUID();
    try {
      if (!db.batch) throw new Error('D1 batch support is required for outbox dispatch');
      const results = await db.batch([
        db.prepare(`INSERT OR IGNORE INTO audit_dispatch_log
          (dispatch_id, outbox_id, dedupe_key, topic, dispatched_at_utc, payload_json)
          VALUES (?, ?, ?, ?, ?, ?)`).bind(dispatchId, record.outboxId, record.dedupeKey,
            record.topic, dispatchedAt, JSON.stringify(record.payload)),
        db.prepare(`UPDATE audit_outbox SET delivered_at_utc = ?, attempts = attempts + 1, last_error = NULL
          WHERE outbox_id = ? AND delivered_at_utc IS NULL`).bind(dispatchedAt, record.outboxId)
      ]);
      if ((results[1]?.meta?.changes ?? 0) === 1) summary.delivered++;
      else summary.skipped++;
    } catch {
      summary.failed++;
      await markAuditOutboxFailedOnD1(db, record.outboxId, 'D1 audit outbox dispatch failed');
      break;
    }
  }
  return summary;
}

export interface DeviceCredentialIssuanceView {
  issuanceId: string; deviceId: string; accountId: string | null; issuedAtUtc: string;
  source: string; sourceIp: string | null; userAgent: string | null; replacedExisting: boolean;
}
export async function listRecentDeviceCredentialIssuancesOnD1(
  db: D1Database, deviceId: string | null, limit = 200
): Promise<DeviceCredentialIssuanceView[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(1000, Math.trunc(limit))) : 200;
  const result = deviceId
    ? await db.prepare(`SELECT issuance_id, device_id, account_id, issued_at_utc, source, source_ip, user_agent, replaced_existing
        FROM device_credential_issuances WHERE device_id = ? ORDER BY issued_at_utc DESC LIMIT ?`).bind(deviceId, safeLimit).all<{
          issuance_id: string; device_id: string; account_id: string | null; issued_at_utc: string;
          source: string; source_ip: string | null; user_agent: string | null; replaced_existing: number;
        }>()
    : await db.prepare(`SELECT issuance_id, device_id, account_id, issued_at_utc, source, source_ip, user_agent, replaced_existing
        FROM device_credential_issuances ORDER BY issued_at_utc DESC LIMIT ?`).bind(safeLimit).all<{
          issuance_id: string; device_id: string; account_id: string | null; issued_at_utc: string;
          source: string; source_ip: string | null; user_agent: string | null; replaced_existing: number;
        }>();
  return (result.results ?? []).map(row => ({
    issuanceId: row.issuance_id, deviceId: row.device_id, accountId: row.account_id,
    issuedAtUtc: row.issued_at_utc, source: row.source, sourceIp: row.source_ip,
    userAgent: row.user_agent, replacedExisting: Boolean(row.replaced_existing)
  }));
}
export interface SecurityEventViewOnD1 {
  timestamp_utc: string; user_id: string | null; role: string | null; attempted_action: string;
  resource: string | null; scope: string | null; scope_id: string | null;
  result: 'DENIED' | 'ALLOWED' | 'UNKNOWN'; reason_code: string | null;
  correlation_id: string | null; trace_id: string | null;
}
export async function listSecurityEventsOnD1(
  db: D1Database, window: '15m' | '1h' | '24h' = '1h'
): Promise<SecurityEventViewOnD1[]> {
  const duration = window === '24h' ? 24 * 60 * 60 * 1000 : window === '15m' ? 15 * 60 * 1000 : 60 * 60 * 1000;
  const now = Date.now(), from = now - duration;
  const events = await listOperatorAuditEventsOnD1(db, 2000);
  return events.filter(event => {
    const timestamp = Date.parse(event.occurredAtUtc);
    return Number.isFinite(timestamp) && timestamp >= from && timestamp <= now;
  }).filter(event => /(rbac|access|auth|permission|role|reauth|override)/i.test(event.action))
    .map(event => {
      const meta = (event.metadata ?? {}) as Record<string, unknown>;
      const reason = typeof meta.reason_code === 'string' ? meta.reason_code
        : typeof meta.reasonCode === 'string' ? meta.reasonCode : null;
      const raw = typeof meta.result === 'string' ? meta.result.toUpperCase() : '';
      const result: SecurityEventViewOnD1['result'] = raw === 'DENIED' || raw === 'ALLOWED' || raw === 'UNKNOWN'
        ? raw : /(denied|forbidden|rejected)/i.test(event.action + ' ' + (reason ?? '')) ? 'DENIED'
          : /(assign|revoke|allow|updated)/i.test(event.action) ? 'ALLOWED' : 'UNKNOWN';
      return {
        timestamp_utc: event.occurredAtUtc,
        user_id: typeof meta.user_id === 'string' ? meta.user_id : event.actorId,
        role: typeof meta.role === 'string' ? meta.role : null,
        attempted_action: typeof meta.attempted_action === 'string' ? meta.attempted_action : event.action,
        resource: typeof meta.resource === 'string' ? meta.resource : event.target,
        scope: typeof meta.scope === 'string' ? meta.scope : null,
        scope_id: typeof meta.scope_id === 'string' ? meta.scope_id : null,
        result, reason_code: reason,
        correlation_id: typeof meta.correlation_id === 'string' ? meta.correlation_id
          : typeof meta.correlationId === 'string' ? meta.correlationId : null,
        trace_id: typeof meta.trace_id === 'string' ? meta.trace_id : null
      };
    }).sort((a, b) => Date.parse(b.timestamp_utc) - Date.parse(a.timestamp_utc));
}

export interface SensitivePolicyViewOnD1 {
  reauth_window_minutes: number; require_2fa_override: boolean; sensitive_actions: string[];
  blocked_missing_reauth_last_1h: number; expired_sessions: number; source: string; updated_at_utc: string | null;
}
const defaultSensitiveActions = ['rollout.promote','rollout.halt','rollout.rollback','policy.deploy','config.submit','rbac.assign','rbac.revoke'];
export async function readSensitivePolicyOnD1(db: D1Database): Promise<SensitivePolicyViewOnD1> {
  const row = await db.prepare(`SELECT reauth_window_minutes, require_2fa_override, sensitive_actions_json, updated_at_utc
    FROM security_sensitive_policy WHERE policy_id = 'global' LIMIT 1`).first<{
      reauth_window_minutes: number; require_2fa_override: number; sensitive_actions_json: string; updated_at_utc: string | null;
    }>();
  let actions = defaultSensitiveActions;
  if (row?.sensitive_actions_json) {
    try {
      const parsed: unknown = JSON.parse(row.sensitive_actions_json);
      if (Array.isArray(parsed)) actions = parsed.map(String);
    } catch { /* retain safe defaults */ }
  }
  const blocked = (await listSecurityEventsOnD1(db, '1h')).filter(event =>
    event.result === 'DENIED' && event.reason_code === 'REAUTH_REQUIRED').length;
  return {
    reauth_window_minutes: row && Number.isFinite(row.reauth_window_minutes) ? Math.max(1, Math.trunc(row.reauth_window_minutes)) : 10,
    require_2fa_override: Boolean(row?.require_2fa_override),
    sensitive_actions: actions, blocked_missing_reauth_last_1h: blocked, expired_sessions: 0,
    source: 'control_plane', updated_at_utc: row?.updated_at_utc ?? new Date(Date.now() - 60 * 60 * 1000).toISOString()
  };
}
export async function updateSensitivePolicyOnD1(
  db: D1Database, input: { reauth_window_minutes: number; require_2fa_override: boolean }
): Promise<SensitivePolicyViewOnD1> {
  if (!Number.isFinite(input.reauth_window_minutes) || input.reauth_window_minutes < 1) throw new Error('Invalid re-authentication window');
  const current = await readSensitivePolicyOnD1(db);
  const updatedAt = new Date().toISOString();
  await db.prepare(`INSERT INTO security_sensitive_policy
    (policy_id, reauth_window_minutes, require_2fa_override, sensitive_actions_json, updated_at_utc)
    VALUES ('global', ?, ?, ?, ?)
    ON CONFLICT(policy_id) DO UPDATE SET reauth_window_minutes = excluded.reauth_window_minutes,
      require_2fa_override = excluded.require_2fa_override, sensitive_actions_json = excluded.sensitive_actions_json,
      updated_at_utc = excluded.updated_at_utc`).bind(
        Math.max(1, Math.trunc(input.reauth_window_minutes)), input.require_2fa_override ? 1 : 0,
        JSON.stringify(current.sensitive_actions), updatedAt
      ).run();
  return readSensitivePolicyOnD1(db);
}

export interface AuditAlertOnD1 {
  alert_id: string;
  alert_type: 'high_stress_probability' | 'overload_probability' | 'intervention_failure' | 'policy_version_mismatch' | 'signature_verification_failure' | 'latency_breach';
  severity: 'warning' | 'critical'; status: 'active' | 'resolved';
  first_seen_at: string; last_seen_at: string; target_service: string;
  correlation_id: string; threshold: string; reason: string;
}
interface AuditAlertRow extends AuditAlertOnD1 { history_id: string; created_at_utc: string; }
function mapAlert(row: AuditAlertRow): AuditAlertOnD1 {
  return { alert_id: row.alert_id, alert_type: row.alert_type, severity: row.severity, status: row.status,
    first_seen_at: row.first_seen_at, last_seen_at: row.last_seen_at, target_service: row.target_service,
    correlation_id: row.correlation_id, threshold: row.threshold, reason: row.reason };
}
export async function readAuditAlertHistoryOnD1(db: D1Database, limit = 500): Promise<AuditAlertOnD1[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(5000, Math.trunc(limit))) : 500;
  const result = await db.prepare(`SELECT history_id, alert_id, alert_type, severity, status, first_seen_at,
    last_seen_at, target_service, correlation_id, threshold, reason, created_at_utc
    FROM audit_alert_history ORDER BY created_at_utc DESC LIMIT ?`).bind(safeLimit).all<AuditAlertRow>();
  return (result.results ?? []).map(mapAlert).reverse();
}
export async function readActiveAuditAlertsOnD1(db: D1Database, limit = 200): Promise<AuditAlertOnD1[]> {
  const history = await readAuditAlertHistoryOnD1(db, 5000);
  const latestById = new Map<string, AuditAlertOnD1>();
  for (const alert of history) latestById.set(alert.alert_id, alert);
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(5000, Math.trunc(limit))) : 200;
  return [...latestById.values()].filter(alert => alert.status === 'active')
    .sort((a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at)).slice(0, safeLimit);
}
export async function resolveAuditAlertOnD1(db: D1Database, alertId: string): Promise<AuditAlertOnD1 | null> {
  const active = (await readActiveAuditAlertsOnD1(db, 5000)).find(alert => alert.alert_id === alertId);
  if (!active) return null;
  const resolved: AuditAlertOnD1 = { ...active, status: 'resolved', last_seen_at: new Date().toISOString() };
  await db.prepare(`INSERT INTO audit_alert_history
    (history_id, alert_id, alert_type, severity, status, first_seen_at, last_seen_at,
      target_service, correlation_id, threshold, reason, created_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      crypto.randomUUID(), resolved.alert_id, resolved.alert_type, resolved.severity, resolved.status,
      resolved.first_seen_at, resolved.last_seen_at, resolved.target_service, resolved.correlation_id,
      resolved.threshold, resolved.reason, new Date().toISOString()
    ).run();
  return resolved;
}

export type DecisionActionOnD1 = 'intervene' | 'skip' | 'cooldown' | 'blocked';
export interface DecisionTraceOnD1 {
  trace_id: string; correlation_id: string; timestamp: string; policy_id: string;
  state_version: number; target_service: string;
  metrics_snapshot: Record<string, string | number | boolean>;
  condition_result: boolean; action_decision: DecisionActionOnD1;
  action_parameters: Record<string, string | number | boolean>; confidence_score: number;
  triggered_by: string;
  signature: { algorithm: 'Ed25519'; key_id: 'cp-root-key-01'; signature: string };
}
export interface ReplayVerificationOnD1 {
  trace_id: string; result: 'match' | 'mismatch';
  differences: Array<{ field_name: string; expected_value: unknown; actual_value: unknown }>;
  signature_verification: 'verified' | 'invalid';
}
interface DecisionTraceRow {
  trace_id: string; correlation_id: string; timestamp: string; policy_id: string; state_version: number;
  target_service: string; metrics_snapshot_json: string; condition_result: number; action_decision: DecisionActionOnD1;
  action_parameters_json: string; confidence_score: number; triggered_by: string; signature_json: string;
}
function mapDecisionTrace(row: DecisionTraceRow): DecisionTraceOnD1 {
  return {
    trace_id: row.trace_id, correlation_id: row.correlation_id, timestamp: row.timestamp,
    policy_id: row.policy_id, state_version: row.state_version, target_service: row.target_service,
    metrics_snapshot: JSON.parse(row.metrics_snapshot_json) as DecisionTraceOnD1['metrics_snapshot'],
    condition_result: Boolean(row.condition_result), action_decision: row.action_decision,
    action_parameters: JSON.parse(row.action_parameters_json) as DecisionTraceOnD1['action_parameters'],
    confidence_score: row.confidence_score, triggered_by: row.triggered_by,
    signature: JSON.parse(row.signature_json) as DecisionTraceOnD1['signature']
  };
}
export async function listDecisionTracesOnD1(db: D1Database, limit = 200): Promise<DecisionTraceOnD1[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(10000, Math.trunc(limit))) : 200;
  const result = await db.prepare(`SELECT trace_id, correlation_id, timestamp, policy_id, state_version,
    target_service, metrics_snapshot_json, condition_result, action_decision, action_parameters_json,
    confidence_score, triggered_by, signature_json FROM audit_decision_traces
    ORDER BY timestamp DESC LIMIT ?`).bind(safeLimit).all<DecisionTraceRow>();
  return (result.results ?? []).map(mapDecisionTrace).reverse();
}
function canonicalizeAuditValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalizeAuditValue).join(',') + ']';
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return '{' + entries.map(([key, item]) => JSON.stringify(key) + ':' + canonicalizeAuditValue(item)).join(',') + '}';
}
function asAuditArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}
function decodePemBytes(pem: string): Uint8Array {
  const base64 = pem.replace(/-----BEGIN PUBLIC KEY-----/g, '').replace(/-----END PUBLIC KEY-----/g, '').replace(/\s/g, '');
  const binary = atob(base64);
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}
async function verifyDecisionSignature(payload: unknown, signature: string, publicKeyPem: string): Promise<boolean> {
  try {
    if (!publicKeyPem.trim()) return false;
    const key = await crypto.subtle.importKey('spki', asAuditArrayBuffer(decodePemBytes(publicKeyPem)), { name: 'Ed25519' }, false, ['verify']);
    const canonical = canonicalizeAuditValue(payload);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', asAuditArrayBuffer(new TextEncoder().encode(canonical))));
    const hashHex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    const signatureBytes = Uint8Array.from(atob(signature), character => character.charCodeAt(0));
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, asAuditArrayBuffer(signatureBytes), asAuditArrayBuffer(new TextEncoder().encode(hashHex)));
  } catch { return false; }
}
export async function verifyDecisionTraceOnD1(
  db: D1Database, traceId: string, publicKeyPem: string
): Promise<ReplayVerificationOnD1> {
  const trace = (await listDecisionTracesOnD1(db, 10000)).find(item => item.trace_id === traceId);
  if (!trace) return { trace_id: traceId, result: 'mismatch',
    differences: [{ field_name: 'trace_id', expected_value: 'existing_trace', actual_value: 'missing' }],
    signature_verification: 'invalid' };
  const { signature, ...unsigned } = trace;
  const signatureOk = await verifyDecisionSignature(unsigned, signature.signature, publicKeyPem);
  const expected: DecisionActionOnD1 = trace.condition_result ? 'intervene' : 'skip';
  const differences: ReplayVerificationOnD1['differences'] = [];
  if (trace.action_decision !== expected && trace.action_decision !== 'cooldown' && trace.action_decision !== 'blocked') {
    differences.push({ field_name: 'action_decision', expected_value: expected, actual_value: trace.action_decision });
  }
  const result: ReplayVerificationOnD1['result'] = differences.length === 0 && signatureOk ? 'match' : 'mismatch';
  try {
    await incrementAuditMetricOnD1(db, 'audit_signature_verification_total', 1, { result: signatureOk ? 'verified' : 'invalid' });
    if (result === 'mismatch') await incrementAuditMetricOnD1(db, 'audit_replay_mismatch_total', 1, { trace_id: trace.trace_id });
  } catch { /* verification result must not be hidden by metrics storage failure */ }
  return { trace_id: trace.trace_id, result, differences, signature_verification: signatureOk ? 'verified' : 'invalid' };
}

export interface AuditMetricOnD1 {
  metric_name: string; value: number; labels: Record<string, string>;
}
function canonicalMetricLabels(labels: Record<string, string>): string {
  const ordered = Object.fromEntries(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify(ordered);
}
export async function incrementAuditMetricOnD1(
  db: D1Database, metricName: string, amount: number, labels: Record<string, string> = {}
): Promise<void> {
  const name = metricName.trim();
  if (!name || !Number.isFinite(amount)) throw new Error('Invalid audit metric');
  const labelsJson = canonicalMetricLabels(labels);
  const key = name + ':' + labelsJson;
  await db.prepare(`INSERT INTO audit_metrics (metric_key, metric_name, value, labels_json, updated_at_utc)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(metric_key) DO UPDATE SET value = audit_metrics.value + excluded.value,
      updated_at_utc = excluded.updated_at_utc`).bind(key, name, amount, labelsJson, new Date().toISOString()).run();
}
export async function readAuditMetricsOnD1(db: D1Database): Promise<AuditMetricOnD1[]> {
  const result = await db.prepare(`SELECT metric_name, value, labels_json FROM audit_metrics ORDER BY metric_name ASC`).all<{
    metric_name: string; value: number; labels_json: string;
  }>();
  return (result.results ?? []).map(row => {
    let labels: Record<string, string> = {};
    try { labels = JSON.parse(row.labels_json) as Record<string, string>; } catch { /* use safe empty labels */ }
    return { metric_name: row.metric_name, value: Number(row.value), labels };
  });
}

export interface ConfigLedgerRecordOnD1 {
  configSeq: number; configVersion: string; appliedAtUtc: string; issuerId: string;
  payload: unknown; rolloutStatus: string; previousConfigSeq?: number; previousHash?: string;
  diffFromPrevious?: string; approvalTicket?: string; hash: string;
}
export interface ConfigLedgerIntegrityOnD1 { ok: boolean; index?: number; reason?: 'hash_mismatch' | 'broken_chain'; }
async function sha256HexOnD1(value: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', asAuditArrayBuffer(new TextEncoder().encode(value))));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function readConfigLedgerOnD1(db: D1Database): Promise<ConfigLedgerRecordOnD1[]> {
  const result = await db.prepare(`SELECT record_json FROM config_ledger ORDER BY rowid ASC`).all<{ record_json: string }>();
  return (result.results ?? []).map(row => JSON.parse(row.record_json) as ConfigLedgerRecordOnD1);
}
export async function appendConfigLedgerRecordOnD1(
  db: D1Database, input: Omit<ConfigLedgerRecordOnD1, 'hash'>
): Promise<ConfigLedgerRecordOnD1> {
  const ledger = await readConfigLedgerOnD1(db);
  const previous = ledger.at(-1);
  const inheritedPreviousHash = input.previousHash ?? previous?.hash;
  const normalized: Omit<ConfigLedgerRecordOnD1, 'hash'> = inheritedPreviousHash === undefined
    ? input : { ...input, previousHash: inheritedPreviousHash };
  const hash = await sha256HexOnD1(JSON.stringify(normalized));
  const full: ConfigLedgerRecordOnD1 = { ...normalized, hash };
  await db.prepare(`INSERT INTO config_ledger (ledger_id, config_seq, record_json, hash, applied_at_utc)
    VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), full.configSeq, JSON.stringify(full), full.hash, full.appliedAtUtc).run();
  return full;
}
export async function verifyConfigLedgerIntegrityOnD1(db: D1Database): Promise<ConfigLedgerIntegrityOnD1> {
  const ledger = await readConfigLedgerOnD1(db);
  for (let index = 0; index < ledger.length; index++) {
    const item = ledger[index];
    if (!item) return { ok: false, index, reason: 'broken_chain' };
    const { hash, ...unsigned } = item;
    const expectedHash = await sha256HexOnD1(JSON.stringify(unsigned));
    if (hash !== expectedHash) return { ok: false, index, reason: 'hash_mismatch' };
    if (index === 0) {
      if (item.previousHash) return { ok: false, index, reason: 'broken_chain' };
      continue;
    }
    if (item.previousHash !== ledger[index - 1]?.hash) return { ok: false, index, reason: 'broken_chain' };
  }
  return { ok: true };
}

export interface ConfigRuntimeStateOnD1 {
  currentConfigSeq: number; currentConfigVersion: string; previousConfigSeq?: number | null;
  previousConfigVersion?: string | null; currentConfigIssuerId?: string | null;
  currentConfigExpiresAtUtc?: string | null; currentConfigSignatureValid?: boolean;
  appliedAtUtc?: string | null;
}
interface ConfigRuntimeStateRow {
  current_config_seq: number; current_config_version: string; previous_config_seq: number | null;
  previous_config_version: string | null; current_config_issuer_id: string | null;
  current_config_expires_at_utc: string | null; current_config_signature_valid: number; applied_at_utc: string | null;
}
export async function getConfigRuntimeStateOnD1(db: D1Database): Promise<ConfigRuntimeStateOnD1> {
  const row = await db.prepare(`SELECT current_config_seq, current_config_version, previous_config_seq,
    previous_config_version, current_config_issuer_id, current_config_expires_at_utc,
    current_config_signature_valid, applied_at_utc FROM config_runtime_state WHERE state_id = 'current' LIMIT 1`).first<ConfigRuntimeStateRow>();
  return row ? {
    currentConfigSeq: row.current_config_seq, currentConfigVersion: row.current_config_version,
    previousConfigSeq: row.previous_config_seq, previousConfigVersion: row.previous_config_version,
    currentConfigIssuerId: row.current_config_issuer_id, currentConfigExpiresAtUtc: row.current_config_expires_at_utc,
    currentConfigSignatureValid: Boolean(row.current_config_signature_valid), appliedAtUtc: row.applied_at_utc
  } : { currentConfigSeq: 0, currentConfigVersion: 'bootstrap' };
}
export interface ConfigEnvelopeOnD1 {
  configVersion: string; configSeq: number; issuedAt: string; expiresAt: string;
  issuerId: string; payload: unknown; signature: string; signatureAlgorithm: 'ed25519' | 'ecdsa-p256' | string;
}
export type ConfigApplyResultOnD1 = { applied: boolean; reason?: 'signature_invalid' | 'issuer_untrusted' | 'config_expired' | 'issued_at_in_future' | 'config_seq_not_monotonic' | 'algorithm_unsupported' | 'timestamp_invalid' };
function derEcdsaToP1363(signature: Uint8Array): Uint8Array {
  let offset = 0;
  if (signature[offset++] !== 0x30) throw new Error('Invalid ECDSA signature');
  const sequenceLength = signature[offset++] ?? 0;
  if (sequenceLength & 0x80) offset += (sequenceLength & 0x7f);
  const readInteger = (): Uint8Array => {
    if (signature[offset++] !== 0x02) throw new Error('Invalid ECDSA integer');
    let length = signature[offset++] ?? 0;
    if (length & 0x80) {
      const bytes = length & 0x7f; length = 0;
      for (let index = 0; index < bytes; index++) length = (length << 8) | (signature[offset++] ?? 0);
    }
    let value = signature.slice(offset, offset + length); offset += length;
    while (value.length > 32 && value[0] === 0) value = value.slice(1);
    if (value.length > 32) throw new Error('ECDSA integer too large');
    const padded = new Uint8Array(32); padded.set(value, 32 - value.length); return padded;
  };
  const r = readInteger(), s = readInteger();
  const result = new Uint8Array(64); result.set(r, 0); result.set(s, 32); return result;
}
async function verifyConfigEnvelopeOnD1(envelope: ConfigEnvelopeOnD1, publicKeyPem: string): Promise<boolean> {
  try {
    if (!publicKeyPem.trim()) return false;
    const canonical = JSON.stringify({
      configVersion: envelope.configVersion, configSeq: envelope.configSeq, issuedAt: envelope.issuedAt,
      expiresAt: envelope.expiresAt, issuerId: envelope.issuerId, payload: envelope.payload,
      signatureAlgorithm: envelope.signatureAlgorithm
    });
    const signature = Uint8Array.from(atob(envelope.signature), character => character.charCodeAt(0));
    if (envelope.signatureAlgorithm === 'ed25519') {
      const key = await crypto.subtle.importKey('spki', asAuditArrayBuffer(decodePemBytes(publicKeyPem)),
        { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'Ed25519' }, key, asAuditArrayBuffer(signature),
        asAuditArrayBuffer(new TextEncoder().encode(canonical)));
    }
    if (envelope.signatureAlgorithm === 'ecdsa-p256') {
      const key = await crypto.subtle.importKey('spki', asAuditArrayBuffer(decodePemBytes(publicKeyPem)),
        { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
        asAuditArrayBuffer(derEcdsaToP1363(signature)), asAuditArrayBuffer(new TextEncoder().encode(canonical)));
    }
    return false;
  } catch { return false; }
}
export async function applySignedConfigOnD1(
  db: D1Database, envelope: ConfigEnvelopeOnD1, actorId: string,
  env: { CONTROL_PLANE_PUBLIC_KEY_PEM?: string; CONTROL_PLANE_TRUSTED_ISSUERS?: string; CONTROL_PLANE_CLOCK_SKEW_MS?: string }
): Promise<ConfigApplyResultOnD1> {
  const state = await getConfigRuntimeStateOnD1(db);
  const ledger = await readConfigLedgerOnD1(db);
  const trustedIssuers = (env.CONTROL_PLANE_TRUSTED_ISSUERS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  const allowedIssuers = new Set(trustedIssuers.length ? trustedIssuers : ['control-plane']);
  const skewRaw = Number(env.CONTROL_PLANE_CLOCK_SKEW_MS ?? 30000);
  const skewMs = Number.isFinite(skewRaw) && skewRaw >= 0 ? skewRaw : 30000;
  const issuedAtMs = Date.parse(envelope.issuedAt), expiresAtMs = Date.parse(envelope.expiresAt);
  let reason: ConfigApplyResultOnD1['reason'];
  if (!['ed25519', 'ecdsa-p256'].includes(envelope.signatureAlgorithm)) reason = 'algorithm_unsupported';
  else if (!allowedIssuers.has(envelope.issuerId)) reason = 'issuer_untrusted';
  else if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs)) reason = 'timestamp_invalid';
  else if (issuedAtMs > Date.now() + skewMs) reason = 'issued_at_in_future';
  else if (expiresAtMs <= Date.now() - skewMs) reason = 'config_expired';
  else if (!Number.isInteger(envelope.configSeq) || envelope.configSeq <= state.currentConfigSeq) reason = 'config_seq_not_monotonic';
  else if (!await verifyConfigEnvelopeOnD1(envelope, env.CONTROL_PLANE_PUBLIC_KEY_PEM ?? '')) reason = 'signature_invalid';

  const appliedAtUtc = new Date().toISOString();
  const previous = ledger.at(-1);
  if (reason !== undefined) {
    await appendConfigLedgerRecordOnD1(db, {
      configSeq: envelope.configSeq, configVersion: envelope.configVersion, appliedAtUtc,
      issuerId: actorId, payload: envelope.payload, rolloutStatus: 'halted',
      previousConfigSeq: state.currentConfigSeq,
      ...(previous?.hash ? { previousHash: previous.hash } : {}),
      diffFromPrevious: 'rejected:' + reason
    });
    return { applied: false, reason };
  }
  const unsigned: Omit<ConfigLedgerRecordOnD1, 'hash'> = {
    configSeq: envelope.configSeq, configVersion: envelope.configVersion, appliedAtUtc,
    issuerId: actorId, payload: envelope.payload, rolloutStatus: 'promoting',
    previousConfigSeq: state.currentConfigSeq,
    ...(previous?.hash ? { previousHash: previous.hash } : {}),
    diffFromPrevious: 'accepted'
  };
  const hash = await sha256HexOnD1(JSON.stringify(unsigned));
  const record: ConfigLedgerRecordOnD1 = { ...unsigned, hash };
  if (!db.batch) throw new Error('D1 batch support is required for atomic config apply');
  const batchResults = await db.batch([
    db.prepare(`INSERT INTO config_ledger (ledger_id, config_seq, record_json, hash, applied_at_utc)
      VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), record.configSeq, JSON.stringify(record), record.hash, record.appliedAtUtc),
    db.prepare(`INSERT INTO config_runtime_state (state_id, current_config_seq, current_config_version,
      previous_config_seq, previous_config_version, current_config_issuer_id, current_config_expires_at_utc,
      current_config_signature_valid, applied_at_utc)
      VALUES ('current', ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(state_id) DO UPDATE SET current_config_seq = excluded.current_config_seq,
        current_config_version = excluded.current_config_version, previous_config_seq = excluded.previous_config_seq,
        previous_config_version = excluded.previous_config_version, current_config_issuer_id = excluded.current_config_issuer_id,
        current_config_expires_at_utc = excluded.current_config_expires_at_utc,
        current_config_signature_valid = 1, applied_at_utc = excluded.applied_at_utc`).bind(
          envelope.configSeq, envelope.configVersion, state.currentConfigSeq, state.currentConfigVersion,
          envelope.issuerId, envelope.expiresAt, appliedAtUtc)
  ]);
  if (batchResults.some(result => !result.success)) throw new Error('Configuration apply transaction failed');
  return { applied: true };
}

export type RolloutStateOnD1 = 'IDLE' | 'PROMOTING' | 'MONITORING' | 'HALTED' | 'ROLLED_BACK' | 'COOLDOWN';
export interface RolloutRuntimeStateOnD1 { state: RolloutStateOnD1; cooldownUntilUtc: string | null; updatedAtUtc: string; }
export interface RolloutTransitionOnD1 {
  transitionId: string; from: RolloutStateOnD1; to: RolloutStateOnD1; actorId: string;
  reason: string; atUtc: string; changed: boolean; idempotent: boolean;
}
const allowedRolloutTransitions: Record<RolloutStateOnD1, RolloutStateOnD1[]> = {
  IDLE: ['PROMOTING', 'HALTED'],
  PROMOTING: ['MONITORING', 'HALTED'],
  MONITORING: ['PROMOTING', 'ROLLED_BACK', 'HALTED', 'IDLE'],
  HALTED: ['ROLLED_BACK', 'COOLDOWN'],
  ROLLED_BACK: ['COOLDOWN'],
  COOLDOWN: ['IDLE']
};
export async function getRolloutRuntimeStateOnD1(db: D1Database): Promise<RolloutRuntimeStateOnD1> {
  const row = await db.prepare(`SELECT rollout_state, cooldown_until_utc, updated_at_utc
    FROM rollout_runtime_state WHERE state_id = 'current' LIMIT 1`).first<{
      rollout_state: RolloutStateOnD1; cooldown_until_utc: string | null; updated_at_utc: string;
    }>();
  return row ? { state: row.rollout_state, cooldownUntilUtc: row.cooldown_until_utc, updatedAtUtc: row.updated_at_utc }
    : { state: 'IDLE', cooldownUntilUtc: null, updatedAtUtc: new Date(0).toISOString() };
}
export async function listRolloutTransitionsOnD1(db: D1Database, limit = 200): Promise<RolloutTransitionOnD1[]> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(1000, Math.trunc(limit))) : 200;
  const result = await db.prepare(`SELECT transition_id, from_state, to_state, actor_id, reason, at_utc,
    changed, idempotent FROM rollout_transitions ORDER BY at_utc DESC LIMIT ?`).bind(safeLimit).all<{
      transition_id: string; from_state: RolloutStateOnD1; to_state: RolloutStateOnD1; actor_id: string;
      reason: string; at_utc: string; changed: number; idempotent: number;
    }>();
  return (result.results ?? []).map(row => ({
    transitionId: row.transition_id, from: row.from_state, to: row.to_state, actorId: row.actor_id,
    reason: row.reason, atUtc: row.at_utc, changed: Boolean(row.changed), idempotent: Boolean(row.idempotent)
  }));
}
export async function transitionRolloutStateOnD1(
  db: D1Database, next: RolloutStateOnD1, actorId: string, reason: string
): Promise<{ ok: true; state: RolloutRuntimeStateOnD1; transition: RolloutTransitionOnD1 } | {
  ok: false; error: 'invalid_transition'; from: RolloutStateOnD1; to: RolloutStateOnD1;
}> {
  const current = await getRolloutRuntimeStateOnD1(db);
  const atUtc = new Date().toISOString(), transitionId = crypto.randomUUID();
  if (current.state !== next && !allowedRolloutTransitions[current.state].includes(next)) {
    await db.prepare(`INSERT INTO rollout_transitions
      (transition_id, from_state, to_state, actor_id, reason, at_utc, changed, idempotent, accepted, error_code)
      VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'invalid_transition')`).bind(
        transitionId, current.state, next, actorId, reason, atUtc
      ).run();
    await appendOperatorAuditEventOnD1(db, actorId, 'rollout.transition_rejected', 'rollout_state_machine', {
      from: current.state, to: next, reason, code: 'invalid_transition'
    });
    return { ok: false, error: 'invalid_transition', from: current.state, to: next };
  }
  const idempotent = current.state === next;
  const transition: RolloutTransitionOnD1 = {
    transitionId, from: current.state, to: next, actorId, reason, atUtc,
    changed: !idempotent, idempotent
  };
  const state: RolloutRuntimeStateOnD1 = {
    state: next, cooldownUntilUtc: current.state === 'COOLDOWN' && next === 'IDLE' ? null : current.cooldownUntilUtc, updatedAtUtc: atUtc
  };
  if (!db.batch) throw new Error('D1 batch support is required for rollout transitions');
  const statements = [
    db.prepare(`INSERT INTO rollout_transitions
      (transition_id, from_state, to_state, actor_id, reason, at_utc, changed, idempotent, accepted, error_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL)`).bind(
        transitionId, current.state, next, actorId, reason, atUtc, idempotent ? 0 : 1, idempotent ? 1 : 0
      )
  ];
  if (!idempotent) {
    statements.push(db.prepare(`INSERT INTO rollout_runtime_state
      (state_id, rollout_state, cooldown_until_utc, updated_at_utc)
      VALUES ('current', ?, ?, ?)
      ON CONFLICT(state_id) DO UPDATE SET rollout_state = excluded.rollout_state,
        cooldown_until_utc = excluded.cooldown_until_utc, updated_at_utc = excluded.updated_at_utc`)
      .bind(next, state.cooldownUntilUtc, atUtc));
  }
  const results = await db.batch(statements);
  if (results.some(result => !result.success)) throw new Error('Rollout transition transaction failed');
  await appendOperatorAuditEventOnD1(db, actorId, 'rollout.transition', 'rollout_state_machine', {
    from: current.state, to: next, reason, idempotent
  });
  return { ok: true, state, transition };
}

export async function clearExpiredRolloutCooldownOnD1(db: D1Database): Promise<void> {
  const state = await getRolloutRuntimeStateOnD1(db);
  if (!state.cooldownUntilUtc) return;
  const expiry = Date.parse(state.cooldownUntilUtc);
  if (!Number.isFinite(expiry) || Date.now() < expiry) return;
  await transitionRolloutStateOnD1(db, 'IDLE', 'system', 'cooldown_elapsed');
}

export interface RolloutValidationGateOnD1 {
  gateId: string; name: string; success: boolean; detail: string; checkedAtUtc: string;
}
export interface RolloutValidationReportOnD1 {
  suiteName: string; machineId: string; deviceId: string | null; accountId: string | null;
  orgId: string | null; generatedAtUtc: string; expiresAtUtc: string | null;
  updatedAtUtc: string; passed: boolean; gates: RolloutValidationGateOnD1[];
}
export class RolloutValidationErrorOnD1 extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
function validationRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function requiredValidationString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', field + ' is required.');
  return value.trim();
}
function optionalValidationString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', 'Optional string fields must be strings when present.');
  return value.trim() || null;
}
function validationTimestamp(value: unknown, field: string, optional = false): string | null {
  if (optional && (value === null || value === undefined || value === '')) return null;
  const raw = requiredValidationString(value, field);
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', field + ' must be an ISO-8601 timestamp.');
  return new Date(parsed).toISOString();
}
export async function readRolloutValidationReportOnD1(db: D1Database): Promise<RolloutValidationReportOnD1 | null> {
  const row = await db.prepare(`SELECT report_json FROM rollout_validation_reports WHERE report_id = 'current' LIMIT 1`).first<{ report_json: string }>();
  if (!row?.report_json) return null;
  try { return JSON.parse(row.report_json) as RolloutValidationReportOnD1; } catch { return null; }
}
export async function upsertRolloutValidationReportOnD1(
  db: D1Database, input: Record<string, unknown>, actorId: string
): Promise<RolloutValidationReportOnD1> {
  if (!Array.isArray(input.gates) || input.gates.length === 0) {
    throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', 'gates must contain at least one gate result.');
  }
  const gates = input.gates.map(raw => {
    if (!validationRecord(raw)) throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', 'Each validation gate must be an object.');
    if (typeof raw.success !== 'boolean') throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', 'Each validation gate must include a boolean success value.');
    return {
      gateId: requiredValidationString(raw.gateId, 'gateId'),
      name: requiredValidationString(raw.name, 'name'), success: raw.success,
      detail: requiredValidationString(raw.detail, 'detail'),
      checkedAtUtc: validationTimestamp(raw.checkedAtUtc, 'checkedAtUtc') as string
    };
  });
  const passed = gates.every(gate => gate.success);
  if (typeof input.passed === 'boolean' && input.passed !== passed) {
    throw new RolloutValidationErrorOnD1(400, 'VALIDATION_ERROR', 'passed must match the submitted gate results.');
  }
  const updatedAtUtc = new Date().toISOString();
  const report: RolloutValidationReportOnD1 = {
    suiteName: requiredValidationString(input.suiteName, 'suiteName'),
    machineId: requiredValidationString(input.machineId, 'machineId'),
    deviceId: optionalValidationString(input.deviceId), accountId: optionalValidationString(input.accountId),
    orgId: optionalValidationString(input.orgId),
    generatedAtUtc: validationTimestamp(input.generatedAtUtc, 'generatedAtUtc') as string,
    expiresAtUtc: validationTimestamp(input.expiresAtUtc, 'expiresAtUtc', true),
    updatedAtUtc, passed, gates
  };
  await db.prepare(`INSERT INTO rollout_validation_reports (report_id, report_json, updated_at_utc)
    VALUES ('current', ?, ?) ON CONFLICT(report_id) DO UPDATE SET report_json = excluded.report_json,
    updated_at_utc = excluded.updated_at_utc`).bind(JSON.stringify(report), updatedAtUtc).run();
  await appendOperatorAuditEventOnD1(db, actorId, 'rollout.validation_report_updated', 'rollout_validation_store', {
    suiteName: report.suiteName, machineId: report.machineId, deviceId: report.deviceId,
    accountId: report.accountId, orgId: report.orgId, passed: report.passed,
    gateCount: report.gates.length, failedGateCount: report.gates.filter(gate => !gate.success).length
  });
  return report;
}
