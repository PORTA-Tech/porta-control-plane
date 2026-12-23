import type { AuthProvider } from '@porta/api-contracts';
import type { AuthRole, AuthUserStatus, UserSource } from '../../src/store/authUserStore.js';
import type { D1Database } from './sentReports.js';
import { PASSWORD_HASH_ALGORITHM, verifyPasswordScryptV1 } from './passwords.js';

export interface StoredAuthUserRecord {
  account_id: string;
  user_id: string;
  password_hash: string;
  password_algo: string;
  role: AuthRole;
  source: UserSource;
  display_name: string;
  avatar_url?: string;
  auth_provider?: AuthProvider | null;
  status: AuthUserStatus;
  created_at: string;
  updated_at: string;
  last_login_at?: string | null;
}

export interface CreateAuthUserRecordInput {
  account_id: string;
  user_id: string;
  password_hash: string;
  password_algo: string;
  role: AuthRole;
  source: UserSource;
  display_name: string;
  avatar_url?: string;
  auth_provider?: AuthProvider | null;
  status?: AuthUserStatus;
  created_at?: string;
  updated_at?: string;
  last_login_at?: string | null;
}

export interface UpdateAuthUserRecordInput {
  user_id: string;
  role?: AuthRole;
  source?: UserSource;
  display_name?: string;
  avatar_url?: string | null;
  auth_provider?: AuthProvider | null;
  status?: AuthUserStatus;
  updated_at?: string;
  last_login_at?: string | null;
}

interface AuthUserRow {
  account_id: string;
  user_id: string;
  password_hash: string;
  password_algo: string;
  role: AuthRole;
  source: UserSource;
  display_name: string;
  avatar_url: string | null;
  auth_provider: AuthProvider | null;
  status: AuthUserStatus;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

function mapRow(row: AuthUserRow): StoredAuthUserRecord {
  return {
    account_id: row.account_id,
    user_id: row.user_id,
    password_hash: row.password_hash,
    password_algo: row.password_algo,
    role: row.role,
    source: row.source,
    display_name: row.display_name,
    ...(row.avatar_url ? { avatar_url: row.avatar_url } : {}),
    ...(row.auth_provider ? { auth_provider: row.auth_provider } : {}),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_login_at: row.last_login_at
  };
}

const USER_COLUMNS = `account_id, user_id, password_hash, password_algo, role, source,
  display_name, avatar_url, auth_provider, status, created_at, updated_at, last_login_at`;

export async function findAuthUserRecordByUserId(
  db: D1Database,
  userId: string
): Promise<StoredAuthUserRecord | null> {
  const normalized = userId.trim();
  if (!normalized) return null;
  const row = await db.prepare(`
    SELECT ${USER_COLUMNS} FROM auth_users WHERE LOWER(user_id) = LOWER(?) LIMIT 1
  `).bind(normalized).first<AuthUserRow>();
  return row ? mapRow(row) : null;
}

export async function listAuthUserRecords(db: D1Database): Promise<StoredAuthUserRecord[]> {
  const result = await db.prepare(`
    SELECT ${USER_COLUMNS} FROM auth_users ORDER BY created_at ASC, account_id ASC
  `).all<AuthUserRow>();
  return (result.results ?? []).map(mapRow);
}

export async function createAuthUserRecord(
  db: D1Database,
  input: CreateAuthUserRecordInput
): Promise<StoredAuthUserRecord | null> {
  const timestamp = input.created_at ?? new Date().toISOString();
  const updatedAt = input.updated_at ?? timestamp;
  const result = await db.prepare(`
    INSERT INTO auth_users (
      account_id, user_id, password_hash, password_algo, role, source, display_name,
      avatar_url, auth_provider, status, created_at, updated_at, last_login_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    input.account_id, input.user_id, input.password_hash, input.password_algo, input.role,
    input.source, input.display_name, input.avatar_url ?? null, input.auth_provider ?? null,
    input.status ?? 'active', timestamp, updatedAt, input.last_login_at ?? null
  ).run();
  if ((result.meta?.changes ?? 0) !== 1) return null;
  return findAuthUserRecordByUserId(db, input.user_id);
}

export async function updateAuthUserRecord(
  db: D1Database,
  input: UpdateAuthUserRecordInput
): Promise<StoredAuthUserRecord | null> {
  const existing = await findAuthUserRecordByUserId(db, input.user_id);
  if (!existing) return null;
  const result = await db.prepare(`
    UPDATE auth_users SET role = ?, source = ?, display_name = ?, avatar_url = ?,
      auth_provider = ?, status = ?, updated_at = ?, last_login_at = ?
    WHERE LOWER(user_id) = LOWER(?)
  `).bind(
    input.role ?? existing.role,
    input.source ?? existing.source,
    input.display_name ?? existing.display_name,
    input.avatar_url === undefined ? existing.avatar_url ?? null : input.avatar_url,
    input.auth_provider === undefined ? existing.auth_provider ?? null : input.auth_provider,
    input.status ?? existing.status,
    input.updated_at ?? new Date().toISOString(),
    input.last_login_at === undefined ? existing.last_login_at ?? null : input.last_login_at,
    input.user_id
  ).run();
  if ((result.meta?.changes ?? 0) < 1) return null;
  return findAuthUserRecordByUserId(db, input.user_id);
}

export async function updateAuthUserPasswordRecord(
  db: D1Database,
  userId: string,
  passwordHash: string,
  passwordAlgo: string
): Promise<boolean> {
  const result = await db.prepare(`
    UPDATE auth_users SET password_hash = ?, password_algo = ?, updated_at = ?
    WHERE LOWER(user_id) = LOWER(?)
  `).bind(passwordHash, passwordAlgo, new Date().toISOString(), userId).run();
  return (result.meta?.changes ?? 0) > 0;
}


/**
 * Verifies a stored production-format password hash without changing or upgrading it.
 * Suspended/deleted users and unknown password algorithms fail closed.
 */
export async function verifyAuthUserPasswordOnD1(
  db: D1Database,
  userId: string,
  password: string
): Promise<StoredAuthUserRecord | null> {
  if (!password) return null;
  const user = await findAuthUserRecordByUserId(db, userId);
  if (!user || user.status !== 'active' || user.password_algo !== PASSWORD_HASH_ALGORITHM) return null;
  return await verifyPasswordScryptV1(user.password_hash, password) ? user : null;
}
