import type { MachineActionEvent } from '@porta/api-contracts';
import type { D1Database } from './sentReports.js';

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function optionalString(value: unknown): value is string | null | undefined {
  return value === null || value === undefined || typeof value === 'string';
}

export function isMachineActionEvent(value: unknown): value is MachineActionEvent {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return nonEmpty(row.machineId) && nonEmpty(row.userName) && nonEmpty(row.interventionId) &&
    nonEmpty(row.action) && nonEmpty(row.actionCategory) && nonEmpty(row.decisionState) &&
    nonEmpty(row.executionState) && nonEmpty(row.verifiedState) && nonEmpty(row.timestampUtc) &&
    optionalString(row.appliedAtUtc) && optionalString(row.errorCode) &&
    optionalString(row.deliverySurface) && optionalString(row.interactionKind) &&
    optionalString(row.breakKind) && optionalString(row.promptOutcome) && optionalString(row.overlayState) &&
    nonEmpty(row.policyId) && optionalString(row.whatChanged) && optionalString(row.howToUndo);
}

export async function appendMachineActionEventOnD1(db: D1Database, event: MachineActionEvent): Promise<void> {
  await db.prepare(`INSERT INTO machine_action_events (
    machine_id, user_name, intervention_id, action, action_category, decision_state,
    execution_state, verified_state, timestamp_utc, applied_at_utc, error_code,
    policy_id, what_changed, how_to_undo, payload_json
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(machine_id, intervention_id, timestamp_utc, action, execution_state, verified_state)
  DO UPDATE SET user_name = excluded.user_name, action_category = excluded.action_category,
    decision_state = excluded.decision_state, applied_at_utc = excluded.applied_at_utc,
    error_code = excluded.error_code, policy_id = excluded.policy_id,
    what_changed = excluded.what_changed, how_to_undo = excluded.how_to_undo,
    payload_json = excluded.payload_json`)
    .bind(event.machineId, event.userName, event.interventionId, event.action,
      event.actionCategory, event.decisionState, event.executionState, event.verifiedState,
      event.timestampUtc, event.appliedAtUtc ?? null, event.errorCode ?? null, event.policyId,
      event.whatChanged ?? null, event.howToUndo ?? null, JSON.stringify(event)).run();
}

export async function listMachineActionEventsForMachineOnD1(db: D1Database, machineId: string, limit = 100): Promise<MachineActionEvent[]> {
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 100, 1000));
  const result = await db.prepare(`SELECT payload_json FROM machine_action_events
    WHERE machine_id = ? ORDER BY timestamp_utc DESC, id DESC LIMIT ?`)
    .bind(machineId, boundedLimit).all<{ payload_json: string }>();
  return (result.results ?? []).flatMap(row => {
    try { const parsed = JSON.parse(row.payload_json) as unknown; return parsed && typeof parsed === 'object' ? [parsed as MachineActionEvent] : []; }
    catch { return []; }
  });
}
export async function listRecentMachineActionEventsOnD1(db: D1Database, limit = 100): Promise<MachineActionEvent[]> {
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 100, 1000));
  const result = await db.prepare(`SELECT payload_json FROM machine_action_events
    ORDER BY timestamp_utc DESC, id DESC LIMIT ?`).bind(boundedLimit).all<{ payload_json: string }>();
  return (result.results ?? []).flatMap(row => {
    try { const parsed = JSON.parse(row.payload_json) as unknown; return parsed && typeof parsed === 'object' ? [parsed as MachineActionEvent] : []; }
    catch { return []; }
  });
}
