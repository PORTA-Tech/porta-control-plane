import type { D1Database } from './sentReports.js';

export interface GrowthEventRecordOnD1 {
  eventId: string; eventKey: string; eventType: string;
  accountId: string | null; userId: string | null; deviceId: string | null;
  orgId: string | null; machineId: string | null; occurredAtUtc: string;
  source: string; activityDate?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
  createdAtUtc: string;
}
export interface AccountActiveDayRecordOnD1 {
  accountId: string; activityDate: string; firstActivityAtUtc: string;
  lastActivityAtUtc: string; lastMachineId: string | null; sourceCount: number; updatedAtUtc: string;
}
type GrowthEventRow = {
  event_id: string; event_key: string; event_type: string; account_id: string | null;
  user_id: string | null; device_id: string | null; org_id: string | null; machine_id: string | null;
  occurred_at_utc: string; source: string; payload_json: string | null; created_at_utc: string;
};
function parsePayload(value: string | null): { activityDate?: string | null; metadata?: Record<string, string | number | boolean | null> } {
  if (!value) return {};
  try { const parsed: unknown = JSON.parse(value); return parsed && typeof parsed === 'object' ? parsed as { activityDate?: string | null; metadata?: Record<string, string | number | boolean | null> } : {}; }
  catch { return {}; }
}
function mapGrowthEvent(row: GrowthEventRow): GrowthEventRecordOnD1 {
  const payload = parsePayload(row.payload_json);
  return {
    eventId: row.event_id, eventKey: row.event_key, eventType: row.event_type,
    accountId: row.account_id, userId: row.user_id, deviceId: row.device_id,
    orgId: row.org_id, machineId: row.machine_id, occurredAtUtc: row.occurred_at_utc,
    source: row.source, ...(payload.activityDate ? { activityDate: payload.activityDate } : {}),
    ...(payload.metadata ? { metadata: payload.metadata } : {}), createdAtUtc: row.created_at_utc
  };
}
export async function listGrowthEventsOnD1(db: D1Database): Promise<GrowthEventRecordOnD1[]> {
  const result = await db.prepare(`SELECT event_id, event_key, event_type, account_id, user_id, device_id,
    org_id, machine_id, occurred_at_utc, source, payload_json, created_at_utc
    FROM growth_events ORDER BY occurred_at_utc ASC, event_key ASC`).all<GrowthEventRow>();
  return (result.results ?? []).map(mapGrowthEvent);
}
export async function listGrowthEventsForAccountOnD1(db: D1Database, accountId: string): Promise<GrowthEventRecordOnD1[]> {
  const result = await db.prepare(`SELECT event_id, event_key, event_type, account_id, user_id, device_id,
    org_id, machine_id, occurred_at_utc, source, payload_json, created_at_utc
    FROM growth_events WHERE account_id = ? ORDER BY occurred_at_utc ASC, event_key ASC`).bind(accountId).all<GrowthEventRow>();
  return (result.results ?? []).map(mapGrowthEvent);
}
type ActiveDayRow = {
  account_id: string; activity_date: string; first_activity_at_utc: string; last_activity_at_utc: string;
  last_machine_id: string | null; source_count: number; updated_at_utc: string;
};
function mapActiveDay(row: ActiveDayRow): AccountActiveDayRecordOnD1 {
  return {
    accountId: row.account_id, activityDate: row.activity_date,
    firstActivityAtUtc: row.first_activity_at_utc, lastActivityAtUtc: row.last_activity_at_utc,
    lastMachineId: row.last_machine_id, sourceCount: row.source_count, updatedAtUtc: row.updated_at_utc
  };
}
export async function listAccountActiveDaysOnD1(db: D1Database): Promise<AccountActiveDayRecordOnD1[]> {
  const result = await db.prepare(`SELECT account_id, activity_date, first_activity_at_utc, last_activity_at_utc,
    last_machine_id, source_count, updated_at_utc FROM account_active_day ORDER BY activity_date ASC, account_id ASC`)
    .all<ActiveDayRow>();
  return (result.results ?? []).map(mapActiveDay);
}
export async function listAccountActiveDaysForAccountOnD1(db: D1Database, accountId: string): Promise<AccountActiveDayRecordOnD1[]> {
  const result = await db.prepare(`SELECT account_id, activity_date, first_activity_at_utc, last_activity_at_utc,
    last_machine_id, source_count, updated_at_utc FROM account_active_day
    WHERE account_id = ? ORDER BY activity_date ASC`).bind(accountId).all<ActiveDayRow>();
  return (result.results ?? []).map(mapActiveDay);
}
