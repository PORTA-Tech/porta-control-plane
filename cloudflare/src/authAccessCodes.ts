import type { D1Database } from './sentReports.js';

export type AccessCodeType = 'signup' | 'password_reset';
export interface AccessCodeRecord {
  id: string;
  type: AccessCodeType;
  code: string;
  user_id?: string;
  created_by: string;
  created_at_utc: string;
  expires_at_utc: string;
  used_at_utc?: string;
}

interface AccessCodeRow {
  id: string; type: AccessCodeType; code: string; user_id: string | null;
  created_by: string; created_at_utc: string; expires_at_utc: string; used_at_utc: string | null;
}

function mapRow(row: AccessCodeRow): AccessCodeRecord {
  return {
    id: row.id, type: row.type, code: row.code,
    ...(row.user_id ? { user_id: row.user_id } : {}),
    created_by: row.created_by, created_at_utc: row.created_at_utc,
    expires_at_utc: row.expires_at_utc,
    ...(row.used_at_utc ? { used_at_utc: row.used_at_utc } : {})
  };
}

function codeValue(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
  return String(value % 1_000_000).padStart(6, '0');
}

export async function createAccessCode(db: D1Database, input: {
  type: AccessCodeType; createdBy: string; userId?: string; ttlMinutes?: number;
}): Promise<AccessCodeRecord> {
  const now = new Date();
  const ttl = Number.isFinite(input.ttlMinutes) && (input.ttlMinutes ?? 0) > 0
    ? Math.max(1, Math.trunc(input.ttlMinutes as number)) : 30;
  const record: AccessCodeRecord = {
    id: crypto.randomUUID(), type: input.type, code: codeValue(),
    ...(input.userId ? { user_id: input.userId } : {}),
    created_by: input.createdBy, created_at_utc: now.toISOString(),
    expires_at_utc: new Date(now.getTime() + ttl * 60_000).toISOString()
  };
  await db.prepare(`INSERT INTO auth_access_codes
    (id, code_type, code, user_id, created_by, created_at_utc, expires_at_utc, used_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`)
    .bind(record.id, record.type, record.code, record.user_id ?? null,
      record.created_by, record.created_at_utc, record.expires_at_utc).run();
  return record;
}

export async function consumeSignupCode(db: D1Database, code: string):
Promise<{ ok: true } | { ok: false; error_code: string; message: string }> {
  return consume(db, { type: 'signup', code });
}

export async function consumePasswordResetCode(db: D1Database, input: { code: string; userId: string }):
Promise<{ ok: true } | { ok: false; error_code: string; message: string }> {
  return consume(db, { type: 'password_reset', code: input.code, userId: input.userId });
}

async function consume(db: D1Database, input: { type: AccessCodeType; code: string; userId?: string }):
Promise<{ ok: true } | { ok: false; error_code: string; message: string }> {
  const normalized = input.code.trim();
  if (!/^\d{6}$/.test(normalized)) {
    return { ok: false, error_code: input.type === 'signup' ? 'INVALID_SIGNUP_CODE' : 'INVALID_RESET_CODE',
      message: input.type === 'signup' ? 'Signup code is invalid or expired.' : 'Reset code is invalid, expired, or does not match user.' };
  }
  const now = new Date().toISOString();
  const row = await db.prepare(`SELECT id FROM auth_access_codes
    WHERE code = ? AND code_type = ? AND used_at_utc IS NULL AND expires_at_utc > ?
    AND (? IS NULL OR LOWER(user_id) = LOWER(?))
    ORDER BY created_at_utc DESC LIMIT 1`)
    .bind(normalized, input.type, now, input.userId ?? null, input.userId ?? null)
    .first<{ id: string }>();
  if (!row) return { ok: false,
    error_code: input.type === 'signup' ? 'INVALID_SIGNUP_CODE' : 'INVALID_RESET_CODE',
    message: input.type === 'signup' ? 'Signup code is invalid or expired.' : 'Reset code is invalid, expired, or does not match user.' };
  const result = await db.prepare(`UPDATE auth_access_codes SET used_at_utc = ?
    WHERE id = ? AND used_at_utc IS NULL AND expires_at_utc > ?`)
    .bind(now, row.id, now).run();
  if ((result.meta?.changes ?? 0) !== 1) return { ok: false,
    error_code: input.type === 'signup' ? 'INVALID_SIGNUP_CODE' : 'INVALID_RESET_CODE',
    message: input.type === 'signup' ? 'Signup code is invalid or expired.' : 'Reset code is invalid, expired, or does not match user.' };
  return { ok: true };
}

export async function listActiveAccessCodes(db: D1Database, type: AccessCodeType | 'all' = 'all'): Promise<AccessCodeRecord[]> {
  const now = new Date().toISOString();
  const result = await db.prepare(`SELECT id, code_type AS type, code, user_id, created_by,
    created_at_utc, expires_at_utc, used_at_utc FROM auth_access_codes
    WHERE used_at_utc IS NULL AND expires_at_utc > ? AND (? = 'all' OR code_type = ?)
    ORDER BY created_at_utc DESC`).bind(now, type, type).all<AccessCodeRow>();
  return (result.results ?? []).map(mapRow);
}
