import type { D1Database } from './sentReports.js';
import { appendOperatorAuditEventOnD1 } from './operatorAuditStore.js';

export type AdapterCohortOnD1 = 'stable' | 'canary-1' | 'canary-5' | 'internal' | 'experimental';
export type AdapterPromotionStageOnD1 = 'CANARY' | 'LIMITED' | 'MAJORITY' | 'FULL';
export interface AdapterControlsOnD1 {
  featureAdapterEnabled: boolean; allowedCohorts: AdapterCohortOnD1[];
  rateLimit: number; circuitBreakerThreshold: number; schemaVersion: string;
  promotionStage: AdapterPromotionStageOnD1;
}
export const DEFAULT_ADAPTER_CONTROLS_ON_D1: AdapterControlsOnD1 = {
  featureAdapterEnabled: false, allowedCohorts: ['canary-1'], rateLimit: 100,
  circuitBreakerThreshold: 5, schemaVersion: '1.0.0', promotionStage: 'CANARY'
};
function validControls(value: unknown): value is AdapterControlsOnD1 {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const cohorts = ['stable','canary-1','canary-5','internal','experimental'];
  const stages = ['CANARY','LIMITED','MAJORITY','FULL'];
  return typeof row.featureAdapterEnabled === 'boolean' && Array.isArray(row.allowedCohorts) &&
    row.allowedCohorts.length > 0 && row.allowedCohorts.every(item => cohorts.includes(String(item))) &&
    Number.isInteger(row.rateLimit) && Number(row.rateLimit) > 0 &&
    Number.isInteger(row.circuitBreakerThreshold) && Number(row.circuitBreakerThreshold) > 0 &&
    typeof row.schemaVersion === 'string' && Boolean(row.schemaVersion.trim()) &&
    typeof row.promotionStage === 'string' && stages.includes(row.promotionStage);
}
export async function readAdapterControlsOnD1(db: D1Database): Promise<AdapterControlsOnD1> {
  const row = await db.prepare(`SELECT controls_json FROM adapter_runtime_state WHERE state_id='current' LIMIT 1`).first<{controls_json:string}>();
  if (!row?.controls_json) return { ...DEFAULT_ADAPTER_CONTROLS_ON_D1, allowedCohorts: [...DEFAULT_ADAPTER_CONTROLS_ON_D1.allowedCohorts] };
  try {
    const parsed: unknown = JSON.parse(row.controls_json);
    return validControls(parsed) ? parsed : { ...DEFAULT_ADAPTER_CONTROLS_ON_D1, allowedCohorts: [...DEFAULT_ADAPTER_CONTROLS_ON_D1.allowedCohorts] };
  } catch {
    return { ...DEFAULT_ADAPTER_CONTROLS_ON_D1, allowedCohorts: [...DEFAULT_ADAPTER_CONTROLS_ON_D1.allowedCohorts] };
  }
}
export async function writeAdapterControlsOnD1(db: D1Database, controls: AdapterControlsOnD1, actorId: string, emitAudit = true): Promise<void> {
  if (!validControls(controls)) throw new Error('Invalid adapter controls');
  const updatedAtUtc = new Date().toISOString();
  await db.prepare(`INSERT INTO adapter_runtime_state(state_id,controls_json,updated_at_utc)
    VALUES('current',?,?) ON CONFLICT(state_id) DO UPDATE SET controls_json=excluded.controls_json,updated_at_utc=excluded.updated_at_utc`)
    .bind(JSON.stringify(controls), updatedAtUtc).run();
  if (emitAudit) await appendOperatorAuditEventOnD1(db, actorId, 'adapter.controls_updated', 'adapter_controls', {
    featureAdapterEnabled: controls.featureAdapterEnabled, allowedCohorts: controls.allowedCohorts.join(','),
    rateLimit: controls.rateLimit, circuitBreakerThreshold: controls.circuitBreakerThreshold,
    schemaVersion: controls.schemaVersion
  });
}
export function nextAdapterPromotionStageOnD1(stage: AdapterPromotionStageOnD1): AdapterPromotionStageOnD1 | null {
  const order: AdapterPromotionStageOnD1[] = ['CANARY','LIMITED','MAJORITY','FULL'];
  const index = order.indexOf(stage);
  return index < 0 || index === order.length - 1 ? null : order[index + 1] ?? null;
}
export function cohortsForAdapterStageOnD1(stage: AdapterPromotionStageOnD1): AdapterCohortOnD1[] {
  if (stage === 'CANARY') return ['canary-1'];
  if (stage === 'LIMITED') return ['canary-1','canary-5'];
  if (stage === 'MAJORITY') return ['canary-1','canary-5','stable'];
  return ['stable','canary-1','canary-5','internal','experimental'];
}
