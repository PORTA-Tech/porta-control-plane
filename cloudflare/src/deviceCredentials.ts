import type { D1Database } from './sentReports.js';

export interface DeviceCredentialRecord {
  secretHash: string;
  createdAtUtc: string;
}

export interface DeviceCredentialIssuanceRecord {
  issuanceId: string;
  deviceId: string;
  accountId: string | null;
  issuedAtUtc: string;
  source: string;
  sourceIp: string | null;
  userAgent: string | null;
  replacedExisting: boolean;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function generateDeviceSecret(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashDeviceSecret(secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return bytesToHex(new Uint8Array(digest));
}

export async function deviceSecretMatches(secret: string, storedHash: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/i.test(storedHash)) return false;
  const candidate = await hashDeviceSecret(secret);
  let difference = 0;
  for (let index = 0; index < candidate.length; index++) {
    difference |= candidate.charCodeAt(index) ^ storedHash.toLowerCase().charCodeAt(index);
  }
  return difference === 0;
}

export async function issueDeviceSecret(
  db: D1Database,
  deviceId: string
): Promise<{ secret: string; record: DeviceCredentialRecord }> {
  const secret = generateDeviceSecret();
  const record = { secretHash: await hashDeviceSecret(secret), createdAtUtc: new Date().toISOString() };
  const result = await db.prepare(`
    UPDATE devices SET device_secret_hash = ?, device_secret_created_at_utc = ?, updated_at = ?
    WHERE device_id = ?
  `).bind(record.secretHash, record.createdAtUtc, record.createdAtUtc, deviceId).run();
  if ((result.meta?.changes ?? 0) !== 1) {
    throw new Error('Cannot issue a credential for an unknown device');
  }
  return { secret, record };
}

export async function getDeviceCredential(
  db: D1Database,
  deviceId: string
): Promise<DeviceCredentialRecord | null> {
  const row = await db.prepare(`
    SELECT device_secret_hash, device_secret_created_at_utc
    FROM devices WHERE device_id = ? LIMIT 1
  `).bind(deviceId).first<{ device_secret_hash: string | null; device_secret_created_at_utc: string | null }>();
  if (!row?.device_secret_hash) return null;
  return {
    secretHash: row.device_secret_hash,
    createdAtUtc: row.device_secret_created_at_utc ?? new Date(0).toISOString()
  };
}

export async function clearDeviceCredential(db: D1Database, deviceId: string): Promise<void> {
  await db.prepare(`
    UPDATE devices SET device_secret_hash = NULL, device_secret_created_at_utc = NULL
    WHERE device_id = ?
  `).bind(deviceId).run();
}

export async function recordDeviceCredentialIssuance(
  db: D1Database,
  record: DeviceCredentialIssuanceRecord
): Promise<void> {
  try {
    await db.prepare(`
      INSERT INTO device_credential_issuances (
        issuance_id, device_id, account_id, issued_at_utc, source, source_ip,
        user_agent, replaced_existing
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      record.issuanceId, record.deviceId, record.accountId, record.issuedAtUtc,
      record.source, record.sourceIp, record.userAgent, record.replacedExisting ? 1 : 0
    ).run();
  } catch {
    // Audit logging is deliberately best-effort, matching the existing service's
    // behaviour: an audit-write outage must not prevent credential issuance.
  }
}

interface IssuanceRow {
  issuance_id: string;
  device_id: string;
  account_id: string | null;
  issued_at_utc: string;
  source: string;
  source_ip: string | null;
  user_agent: string | null;
  replaced_existing: number | boolean;
}

function mapIssuance(row: IssuanceRow): DeviceCredentialIssuanceRecord {
  return {
    issuanceId: row.issuance_id,
    deviceId: row.device_id,
    accountId: row.account_id,
    issuedAtUtc: row.issued_at_utc,
    source: row.source,
    sourceIp: row.source_ip,
    userAgent: row.user_agent,
    replacedExisting: row.replaced_existing === true || row.replaced_existing === 1
  };
}

export async function listDeviceCredentialIssuances(
  db: D1Database,
  deviceId: string
): Promise<DeviceCredentialIssuanceRecord[]> {
  const result = await db.prepare(`
    SELECT issuance_id, device_id, account_id, issued_at_utc, source, source_ip,
      user_agent, replaced_existing
    FROM device_credential_issuances WHERE device_id = ?
    ORDER BY issued_at_utc DESC
  `).bind(deviceId).all<IssuanceRow>();
  return (result.results ?? []).map(mapIssuance);
}

export async function listRecentDeviceCredentialIssuances(
  db: D1Database,
  deviceId: string | null,
  limit: number
): Promise<DeviceCredentialIssuanceRecord[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
  const result = deviceId
    ? await db.prepare(`
        SELECT issuance_id, device_id, account_id, issued_at_utc, source, source_ip,
          user_agent, replaced_existing
        FROM device_credential_issuances WHERE device_id = ?
        ORDER BY issued_at_utc DESC LIMIT ?
      `).bind(deviceId, safeLimit).all<IssuanceRow>()
    : await db.prepare(`
        SELECT issuance_id, device_id, account_id, issued_at_utc, source, source_ip,
          user_agent, replaced_existing
        FROM device_credential_issuances ORDER BY issued_at_utc DESC LIMIT ?
      `).bind(safeLimit).all<IssuanceRow>();
  return (result.results ?? []).map(mapIssuance);
}
