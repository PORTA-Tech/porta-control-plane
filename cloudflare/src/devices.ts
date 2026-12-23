import type { DeviceProfile } from '@porta/api-contracts';
import type { D1Database } from './sentReports.js';

function parseProfile(value: DeviceProfile | string): DeviceProfile {
  return typeof value === 'string' ? JSON.parse(value) as DeviceProfile : value;
}

export async function upsertDeviceProfile(db: D1Database, profile: DeviceProfile): Promise<void> {
  await db.prepare(`
    INSERT INTO devices (
      device_id, org_id, machine_name, device_display_name, platform, agent_version,
      status, first_seen_at, last_seen_at, current_account_id, revoked_at,
      payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(device_id) DO UPDATE SET
      org_id = excluded.org_id,
      machine_name = excluded.machine_name,
      device_display_name = excluded.device_display_name,
      platform = excluded.platform,
      agent_version = excluded.agent_version,
      status = excluded.status,
      first_seen_at = excluded.first_seen_at,
      last_seen_at = excluded.last_seen_at,
      current_account_id = excluded.current_account_id,
      revoked_at = excluded.revoked_at,
      payload_json = excluded.payload_json,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `).bind(
    profile.deviceId, profile.orgId ?? null, profile.machineName, profile.deviceDisplayName,
    profile.platform, profile.agentVersion, profile.status, profile.firstSeenAt,
    profile.lastSeenAt, profile.currentAccountId ?? null, profile.revokedAt ?? null,
    JSON.stringify(profile), profile.createdAt, profile.updatedAt
  ).run();
}

export async function getDeviceProfile(db: D1Database, deviceId: string): Promise<DeviceProfile | null> {
  const row = await db.prepare(`
    SELECT payload_json FROM devices WHERE device_id = ? LIMIT 1
  `).bind(deviceId).first<{ payload_json: DeviceProfile | string }>();
  return row ? parseProfile(row.payload_json) : null;
}

async function listProfiles(db: D1Database, sql: string, value?: string): Promise<DeviceProfile[]> {
  const query = db.prepare(sql);
  const result = value === undefined
    ? await query.all<{ payload_json: DeviceProfile | string }>()
    : await query.bind(value).all<{ payload_json: DeviceProfile | string }>();
  return (result.results ?? []).map((row) => parseProfile(row.payload_json));
}

export function listDeviceProfiles(db: D1Database): Promise<DeviceProfile[]> {
  return listProfiles(db, `
    SELECT payload_json FROM devices ORDER BY last_seen_at DESC, device_id ASC
  `);
}

export function listDeviceProfilesForAccount(db: D1Database, accountId: string): Promise<DeviceProfile[]> {
  return listProfiles(db, `
    SELECT payload_json FROM devices WHERE current_account_id = ?
    ORDER BY last_seen_at DESC, device_id ASC
  `, accountId);
}

export function listDeviceProfilesForOrganization(db: D1Database, orgId: string): Promise<DeviceProfile[]> {
  return listProfiles(db, `
    SELECT payload_json FROM devices WHERE org_id = ?
    ORDER BY last_seen_at DESC, device_id ASC
  `, orgId);
}

export async function deleteDeviceProfile(db: D1Database, deviceId: string): Promise<void> {
  await db.prepare('DELETE FROM devices WHERE device_id = ?').bind(deviceId).run();
}
