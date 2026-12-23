import type { D1Database } from './sentReports.js';

export type D1GrowthEventType = 'account_registered' | 'membership_joined' | 'device_capture_consented' | 'device_linked' | 'machine_installed' | 'account_active_day' | 'account_activated';

export interface D1GrowthEventInput {
  eventKey: string;
  eventType: D1GrowthEventType;
  accountId?: string | null;
  userId?: string | null;
  deviceId?: string | null;
  orgId?: string | null;
  machineId?: string | null;
  occurredAtUtc: string;
  source: string;
  activityDate?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}

export async function appendGrowthEventOnD1(db: D1Database, input: D1GrowthEventInput): Promise<void> {
  const now = new Date().toISOString();
  const occurred = Number.isFinite(Date.parse(input.occurredAtUtc))
    ? new Date(input.occurredAtUtc).toISOString() : now;
  const payload = {
    ...(input.activityDate ? { activityDate: input.activityDate } : {}),
    ...(input.metadata ? { metadata: input.metadata } : {})
  };
  await db.prepare(`INSERT INTO growth_events (
    event_id, event_key, event_type, account_id, user_id, device_id, org_id, machine_id,
    occurred_at_utc, source, payload_json, created_at_utc
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(event_key) DO NOTHING`)
    .bind(crypto.randomUUID(), input.eventKey, input.eventType, input.accountId ?? null,
      input.userId ?? null, input.deviceId ?? null, input.orgId ?? null, input.machineId ?? null,
      occurred, input.source, JSON.stringify(payload), now).run();
}
