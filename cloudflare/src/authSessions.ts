import type { AuthRole } from '../../src/store/authUserStore.js';
import type { AuthProvider } from '@porta/api-contracts';
import type { D1Database } from './sentReports.js';

export type AuthSessionType = 'access' | 'refresh';

export interface StoredAuthSessionRecord {
  session_id: string;
  account_id: string;
  user_id: string;
  role: AuthRole;
  display_name: string;
  avatar_url?: string;
  auth_provider?: AuthProvider | null;
  session_type: AuthSessionType;
  refresh_family_id?: string | null;
  issued_at_utc: string;
  expires_at_utc: string;
  reauth_expires_at_utc: string;
  revoked_at_utc?: string | null;
  created_at_utc: string;
  updated_at_utc: string;
}

export interface CreateAuthSessionRecordInput {
  session_id: string;
  token: string;
  account_id: string;
  user_id: string;
  role: AuthRole;
  display_name: string;
  avatar_url?: string;
  auth_provider?: AuthProvider | null;
  session_type?: AuthSessionType;
  refresh_family_id?: string | null;
  issued_at_utc: string;
  expires_at_utc: string;
  reauth_expires_at_utc: string;
}

interface AuthSessionRow {
  session_id: string;
  account_id: string;
  user_id: string;
  role: AuthRole;
  display_name: string;
  avatar_url: string | null;
  auth_provider: AuthProvider | null;
  session_type: AuthSessionType | null;
  refresh_family_id: string | null;
  issued_at_utc: string;
  expires_at_utc: string;
  reauth_expires_at_utc: string;
  revoked_at_utc: string | null;
  created_at_utc: string;
  updated_at_utc: string;
}

function mapRow(row: AuthSessionRow): StoredAuthSessionRecord {
  return {
    session_id: row.session_id,
    account_id: row.account_id,
    user_id: row.user_id,
    role: row.role,
    display_name: row.display_name,
    ...(row.avatar_url ? { avatar_url: row.avatar_url } : {}),
    ...(row.auth_provider ? { auth_provider: row.auth_provider } : {}),
    session_type: row.session_type ?? 'access',
    refresh_family_id: row.refresh_family_id,
    issued_at_utc: row.issued_at_utc,
    expires_at_utc: row.expires_at_utc,
    reauth_expires_at_utc: row.reauth_expires_at_utc,
    revoked_at_utc: row.revoked_at_utc,
    created_at_utc: row.created_at_utc,
    updated_at_utc: row.updated_at_utc
  };
}

async function hashToken(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const SESSION_COLUMNS = `session_id, account_id, user_id, role, display_name, avatar_url,
  auth_provider, session_type, refresh_family_id, issued_at_utc, expires_at_utc,
  reauth_expires_at_utc, revoked_at_utc, created_at_utc, updated_at_utc`;

export async function createAuthSessionRecord(
  db: D1Database,
  input: CreateAuthSessionRecordInput
): Promise<StoredAuthSessionRecord | null> {
  const now = input.issued_at_utc;
  const result = await db.prepare(`
    INSERT INTO auth_sessions (
      session_id, token_hash, account_id, user_id, role, display_name, avatar_url,
      auth_provider, session_type, refresh_family_id, issued_at_utc, expires_at_utc,
      reauth_expires_at_utc, revoked_at_utc, created_at_utc, updated_at_utc
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `).bind(
    input.session_id, await hashToken(input.token), input.account_id, input.user_id,
    input.role, input.display_name, input.avatar_url ?? null, input.auth_provider ?? null,
    input.session_type ?? 'access', input.refresh_family_id ?? null,
    input.issued_at_utc, input.expires_at_utc, input.reauth_expires_at_utc, now, now
  ).run();

  if ((result.meta?.changes ?? 0) !== 1) return null;
  return findAuthSessionRecordByToken(db, input.token);
}

export async function findAuthSessionRecordByToken(
  db: D1Database,
  token: string
): Promise<StoredAuthSessionRecord | null> {
  const row = await db.prepare(`
    SELECT ${SESSION_COLUMNS} FROM auth_sessions WHERE token_hash = ? LIMIT 1
  `).bind(await hashToken(token)).first<AuthSessionRow>();
  return row ? mapRow(row) : null;
}

export async function revokeAuthSessionRecord(db: D1Database, token: string, revokedAtUtc: string): Promise<boolean> {
  const result = await db.prepare(`
    UPDATE auth_sessions SET revoked_at_utc = ?, updated_at_utc = ?
    WHERE token_hash = ? AND revoked_at_utc IS NULL
  `).bind(revokedAtUtc, revokedAtUtc, await hashToken(token)).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function revokeAuthSessionFamilyRecords(
  db: D1Database,
  refreshFamilyId: string,
  revokedAtUtc: string
): Promise<number> {
  const result = await db.prepare(`
    UPDATE auth_sessions SET revoked_at_utc = ?, updated_at_utc = ?
    WHERE refresh_family_id = ? AND revoked_at_utc IS NULL
  `).bind(revokedAtUtc, revokedAtUtc, refreshFamilyId).run();
  return result.meta?.changes ?? 0;
}

export interface UpdateAuthSessionRecordInput {
  session_id: string;
  account_id?: string;
  role?: AuthRole;
  display_name?: string;
  avatar_url?: string | null;
  auth_provider?: AuthProvider | null;
  issued_at_utc?: string;
  expires_at_utc?: string;
  reauth_expires_at_utc?: string;
  revoked_at_utc?: string | null;
  updated_at_utc?: string;
}

export async function updateAuthSessionRecord(
  db: D1Database,
  input: UpdateAuthSessionRecordInput
): Promise<StoredAuthSessionRecord | null> {
  const existing = await db.prepare(`
    SELECT ${SESSION_COLUMNS} FROM auth_sessions WHERE session_id = ? LIMIT 1
  `).bind(input.session_id).first<AuthSessionRow>();
  if (!existing) return null;

  const updatedAt = input.updated_at_utc ?? new Date().toISOString();
  const result = await db.prepare(`
    UPDATE auth_sessions SET
      account_id = ?, role = ?, display_name = ?, avatar_url = ?, auth_provider = ?,
      issued_at_utc = ?, expires_at_utc = ?, reauth_expires_at_utc = ?,
      revoked_at_utc = ?, updated_at_utc = ?
    WHERE session_id = ?
  `).bind(
    input.account_id ?? existing.account_id,
    input.role ?? existing.role,
    input.display_name ?? existing.display_name,
    input.avatar_url === undefined ? existing.avatar_url : input.avatar_url,
    input.auth_provider === undefined ? existing.auth_provider : input.auth_provider,
    input.issued_at_utc ?? existing.issued_at_utc,
    input.expires_at_utc ?? existing.expires_at_utc,
    input.reauth_expires_at_utc ?? existing.reauth_expires_at_utc,
    input.revoked_at_utc === undefined ? existing.revoked_at_utc : input.revoked_at_utc,
    updatedAt,
    input.session_id
  ).run();

  if ((result.meta?.changes ?? 0) < 1) return null;
  const updated = await db.prepare(`
    SELECT ${SESSION_COLUMNS} FROM auth_sessions WHERE session_id = ? LIMIT 1
  `).bind(input.session_id).first<AuthSessionRow>();
  return updated ? mapRow(updated) : null;
}
