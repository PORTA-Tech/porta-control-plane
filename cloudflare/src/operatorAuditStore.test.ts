import { describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { appendOperatorAuditEventOnD1, listOperatorAuditEventsOnD1, listPendingAuditOutboxOnD1,
  markAuditOutboxDeliveredOnD1, markAuditOutboxFailedOnD1, getAuditOutboxStatusOnD1, dispatchAuditOutboxOnD1, listRecentDeviceCredentialIssuancesOnD1, listSecurityEventsOnD1, readSensitivePolicyOnD1, updateSensitivePolicyOnD1, readAuditAlertHistoryOnD1, readActiveAuditAlertsOnD1, resolveAuditAlertOnD1, listDecisionTracesOnD1, verifyDecisionTraceOnD1, incrementAuditMetricOnD1, readAuditMetricsOnD1, appendConfigLedgerRecordOnD1, readConfigLedgerOnD1, verifyConfigLedgerIntegrityOnD1, applySignedConfigOnD1, getRolloutRuntimeStateOnD1, transitionRolloutStateOnD1, listRolloutTransitionsOnD1, readRolloutValidationReportOnD1, upsertRolloutValidationReportOnD1, RolloutValidationErrorOnD1 } from './operatorAuditStore.js';
import type { D1Database } from './sentReports.js';

function database() {
  const batch = vi.fn(async (statements: unknown[]) => statements.map(() => ({ success: true, meta: { changes: 1 } })));
  const all = vi.fn(async () => ({ results: [] as Array<Record<string, unknown>> }));
  const first = vi.fn<() => Promise<Record<string, unknown> | null>>(async () => ({ queued: 4, delivered: 3, pending: 1 }));
  const run = vi.fn(async () => ({ meta: { changes: 1 } }));
  const statement = { bind: vi.fn(), all, first, run };
  statement.bind.mockImplementation(() => statement);
  const db = { prepare: vi.fn(() => statement), batch } as unknown as D1Database;
  return { db, batch, all, first, run, statement };
}
describe('D1 operator audit and outbox', () => {
  it('writes audit event and outbox record in one D1 batch', async () => {
    const { db, batch } = database();
    const event = await appendOperatorAuditEventOnD1(db, 'admin@example.com', 'rbac.assign', 'rbac.assignment', { result: 'ALLOWED' });
    expect(event).toMatchObject({ actorId: 'admin@example.com', action: 'rbac.assign', target: 'rbac.assignment' });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]?.[0]).toHaveLength(2);
  });
  it('rejects incomplete actor/action/target fields', async () => {
    const { db, batch } = database();
    await expect(appendOperatorAuditEventOnD1(db, ' ', 'action', 'target')).rejects.toThrow('Invalid audit event');
    expect(batch).not.toHaveBeenCalled();
  });
  it('lists events and pending outbox records with bounded limits', async () => {
    const { db, all, statement } = database();
    await listOperatorAuditEventsOnD1(db, 999999);
    expect(statement.bind).toHaveBeenCalledWith(5000);
    await listPendingAuditOutboxOnD1(db, -1);
    expect(statement.bind).toHaveBeenCalledWith(1);
    expect(all).toHaveBeenCalledTimes(2);
  });
  it('verifies configuration ledger record hashes and previous-hash chain', async () => {
    const { db, all } = database();
    const unsigned = {
      configSeq: 2, configVersion: '2.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z',
      issuerId: 'operator-1', payload: { feature: true }, rolloutStatus: 'applied'
    };
    const hash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
    all.mockResolvedValue({ results: [{ record_json: JSON.stringify({ ...unsigned, hash }) }] });
    await expect(verifyConfigLedgerIntegrityOnD1(db)).resolves.toEqual({ ok: true });
    all.mockResolvedValue({ results: [{ record_json: JSON.stringify({ ...unsigned, hash: 'tampered' }) }] });
    await expect(verifyConfigLedgerIntegrityOnD1(db)).resolves.toEqual({ ok: false, index: 0, reason: 'hash_mismatch' });
  });

  it('validates and persists rollout validation gate reports in D1', async () => {
    const { db, run, batch } = database();
    const input = {
      suiteName: 'smoke', machineId: 'machine-1', deviceId: null, accountId: 'account-1',
      orgId: null, generatedAtUtc: '2026-12-23T08:00:00.000Z',
      gates: [{ gateId: 'api', name: 'API', success: true, detail: 'healthy', checkedAtUtc: '2026-12-23T08:00:00.000Z' }]
    };
    const report = await upsertRolloutValidationReportOnD1(db, input, 'operator-1');
    expect(report).toMatchObject({ suiteName: 'smoke', machineId: 'machine-1', passed: true, gates: [{ gateId: 'api' }] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(batch).toHaveBeenCalledTimes(1);
    await expect(readRolloutValidationReportOnD1(db)).resolves.toBeNull();
    await expect(upsertRolloutValidationReportOnD1(db, { ...input, passed: false }, 'operator-1'))
      .rejects.toBeInstanceOf(RolloutValidationErrorOnD1);
  });

  it('transitions rollout state in D1 and appends the operator audit event', async () => {
    const { db, batch, first, all } = database();
    first.mockResolvedValue({ rollout_state: 'IDLE', cooldown_until_utc: null, updated_at_utc: '2026-12-23T08:00:00.000Z' });
    all.mockResolvedValue({ results: [] });
    await expect(getRolloutRuntimeStateOnD1(db)).resolves.toMatchObject({ state: 'IDLE', cooldownUntilUtc: null });
    const result = await transitionRolloutStateOnD1(db, 'PROMOTING', 'operator-1', 'operator_promote');
    expect(result).toMatchObject({ ok: true, state: { state: 'PROMOTING' }, transition: { from: 'IDLE', to: 'PROMOTING', changed: true } });
    expect(batch).toHaveBeenCalledTimes(2);
    await expect(listRolloutTransitionsOnD1(db, 10)).resolves.toEqual([]);
  });

  it('rejects invalid rollout transitions without changing state', async () => {
    const { db, first, run } = database();
    first.mockResolvedValue({ rollout_state: 'IDLE', cooldown_until_utc: null, updated_at_utc: '2026-12-23T08:00:00.000Z' });
    const result = await transitionRolloutStateOnD1(db, 'ROLLED_BACK', 'operator-1', 'invalid');
    expect(result).toEqual({ ok: false, error: 'invalid_transition', from: 'IDLE', to: 'ROLLED_BACK' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('verifies and atomically applies an Ed25519-signed config envelope', async () => {
    const { db, batch, first, all } = database();
    first.mockResolvedValue(null);
    all.mockResolvedValue({ results: [] });
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const unsigned = {
      configVersion: '1.2.0', configSeq: 1, issuedAt: '2026-12-23T08:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z', issuerId: 'control-plane',
      payload: { enabled: true }, signatureAlgorithm: 'ed25519'
    };
    const signature = sign(null, Buffer.from(JSON.stringify(unsigned)), privateKey).toString('base64');
    const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    await expect(applySignedConfigOnD1(db, { ...unsigned, signature }, 'operator-1', {
      CONTROL_PLANE_PUBLIC_KEY_PEM: publicKeyPem
    })).resolves.toEqual({ applied: true });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it('verifies ECDSA P-256 config signatures using the Worker signature format', async () => {
    const { db, batch, first, all } = database();
    first.mockResolvedValue(null);
    all.mockResolvedValue({ results: [] });
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const unsigned = {
      configVersion: '1.3.0', configSeq: 1, issuedAt: '2026-12-23T08:00:00.000Z',
      expiresAt: '2099-01-01T00:00:00.000Z', issuerId: 'control-plane',
      payload: { enabled: false }, signatureAlgorithm: 'ecdsa-p256'
    };
    const signature = sign('sha256', Buffer.from(JSON.stringify(unsigned)), privateKey).toString('base64');
    const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();
    await expect(applySignedConfigOnD1(db, { ...unsigned, signature }, 'operator-1', {
      CONTROL_PLANE_PUBLIC_KEY_PEM: publicKeyPem
    })).resolves.toEqual({ applied: true });
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('appends a hashed configuration ledger record to D1', async () => {
    const { db, run } = database();
    const record = await appendConfigLedgerRecordOnD1(db, {
      configSeq: 1, configVersion: '1.0.0', appliedAtUtc: '2026-12-23T08:00:00.000Z',
      issuerId: 'operator-1', payload: { feature: true }, rolloutStatus: 'applied'
    });
    expect(record.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(run).toHaveBeenCalledTimes(1);
    await expect(readConfigLedgerOnD1(db)).resolves.toEqual([]);
    await expect(verifyConfigLedgerIntegrityOnD1(db)).resolves.toEqual({ ok: true });
  });

  it('increments and reads D1 audit metrics with canonical labels', async () => {
    const { db, run, all, statement } = database();
    await incrementAuditMetricOnD1(db, 'audit_access_denied_total', 2, { reason: 'role_denied', scope: 'fleet' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(statement.bind).toHaveBeenCalledWith(
      'audit_access_denied_total:{"reason":"role_denied","scope":"fleet"}',
      'audit_access_denied_total', 2, '{"reason":"role_denied","scope":"fleet"}', expect.any(String)
    );
    all.mockResolvedValue({ results: [{ metric_name: 'audit_access_denied_total', value: 2, labels_json: '{"reason":"role_denied"}' }] });
    await expect(readAuditMetricsOnD1(db)).resolves.toMatchObject([{ metric_name: 'audit_access_denied_total', value: 2, labels: { reason: 'role_denied' } }]);
  });

  it('returns a fail-closed mismatch when a decision trace is missing', async () => {
    const { db, all } = database();
    all.mockResolvedValue({ results: [] });
    await expect(listDecisionTracesOnD1(db, 50)).resolves.toEqual([]);
    await expect(verifyDecisionTraceOnD1(db, 'missing-trace', '')).resolves.toEqual({
      trace_id: 'missing-trace', result: 'mismatch',
      differences: [{ field_name: 'trace_id', expected_value: 'existing_trace', actual_value: 'missing' }],
      signature_verification: 'invalid'
    });
  });

  it('reads D1 audit alert history and resolves an active alert by appending history', async () => {
    const { db, all, run } = database();
    all.mockResolvedValue({ results: [{
      history_id: 'history-1', alert_id: 'alert123', alert_type: 'latency_breach',
      severity: 'warning', status: 'active', first_seen_at: '2026-12-23T08:00:00.000Z',
      last_seen_at: '2026-12-23T08:01:00.000Z', target_service: 'agent',
      correlation_id: 'corr-1', threshold: 'latency > 2s', reason: 'Latency high',
      created_at_utc: '2026-12-23T08:01:00.000Z'
    }] });
    await expect(readAuditAlertHistoryOnD1(db, 10)).resolves.toMatchObject([{ alert_id: 'alert123', status: 'active' }]);
    await expect(readActiveAuditAlertsOnD1(db, 10)).resolves.toMatchObject([{ alert_id: 'alert123' }]);
    await expect(resolveAuditAlertOnD1(db, 'alert123')).resolves.toMatchObject({ alert_id: 'alert123', status: 'resolved' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reads and updates the D1 sensitive policy using safe defaults', async () => {
    const { db, run } = database();
    await expect(readSensitivePolicyOnD1(db)).resolves.toMatchObject({
      reauth_window_minutes: 10, require_2fa_override: false,
      sensitive_actions: ['rollout.promote', 'rollout.halt', 'rollout.rollback', 'policy.deploy', 'config.submit', 'rbac.assign', 'rbac.revoke']
    });
    await expect(updateSensitivePolicyOnD1(db, {
      reauth_window_minutes: 20, require_2fa_override: true
    })).resolves.toMatchObject({ reauth_window_minutes: 10 });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('reads credential issuance records without exposing credential hashes', async () => {
    const { db, all } = database();
    all.mockResolvedValue({ results: [{
      issuance_id: 'issue-1', device_id: 'device-1', account_id: 'account-1',
      issued_at_utc: '2026-12-23T08:00:00.000Z', source: 'account-session',
      source_ip: '127.0.0.1', user_agent: 'test', replaced_existing: 1
    }] });
    await expect(listRecentDeviceCredentialIssuancesOnD1(db, 'device-1', 25)).resolves.toEqual([{
      issuanceId: 'issue-1', deviceId: 'device-1', accountId: 'account-1',
      issuedAtUtc: '2026-12-23T08:00:00.000Z', source: 'account-session',
      sourceIp: '127.0.0.1', userAgent: 'test', replacedExisting: true
    }]);
  });

  it('reads security events from the D1 operator audit stream', async () => {
    const { db, all } = database();
    all.mockResolvedValue({ results: [{
      event_id: 'event-1', actor_id: 'admin@example.com', action: 'rbac.assign',
      target: 'rbac.assignment', occurred_at_utc: new Date().toISOString(),
      metadata_json: '{"result":"ALLOWED","scope":"fleet"}'
    }] });
    const events = await listSecurityEventsOnD1(db, '24h');
    expect(events[0]).toMatchObject({
      attempted_action: 'rbac.assign', result: 'ALLOWED', scope: 'fleet',
      user_id: 'admin@example.com'
    });
  });

  it('dispatches pending outbox records idempotently through one D1 batch each', async () => {
    const { db, all, batch } = database();
    all.mockResolvedValue({ results: [{
      outbox_id: 'outbox-1', dedupe_key: 'event-1', topic: 'audit.event',
      created_at_utc: '2026-12-23T08:00:00.000Z', payload_json: '{"eventId":"event-1"}',
      delivered_at_utc: null, attempts: 0, last_error: null
    }] });
    batch.mockResolvedValue([{ success: true, meta: { changes: 1 } }, { success: true, meta: { changes: 1 } }]);
    await expect(dispatchAuditOutboxOnD1(db, 10)).resolves.toEqual({
      scanned: 1, delivered: 1, skipped: 0, failed: 0
    });
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it('reports queued, delivered and pending outbox counts', async () => {
    const { db, first } = database();
    await expect(getAuditOutboxStatusOnD1(db)).resolves.toEqual({ queued: 4, delivered: 3, pending: 1 });
    expect(first).toHaveBeenCalledTimes(1);
  });
  it('marks outbox deliveries and failures only while pending', async () => {
    const { db, run, statement } = database();
    expect(await markAuditOutboxDeliveredOnD1(db, 'outbox-1')).toBe(true);
    expect(statement.bind).toHaveBeenLastCalledWith(expect.any(String), 'outbox-1');
    expect(await markAuditOutboxFailedOnD1(db, 'outbox-2', 'network error')).toBe(true);
    expect(statement.bind).toHaveBeenLastCalledWith('network error', 'outbox-2');
    expect(run).toHaveBeenCalledTimes(2);
  });
});
