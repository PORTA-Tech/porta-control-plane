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
