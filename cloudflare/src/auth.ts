import type { AuthRole } from '../../src/store/authUserStore.js';
import type { AuthProvider } from '@porta/api-contracts';
import {
  createAuthSessionRecord,
  findAuthSessionRecordByToken,
  revokeAuthSessionFamilyRecords,
  revokeAuthSessionRecord,
  updateAuthSessionRecord
} from './authSessions.js';
import { createAuthUserRecord, findAuthUserRecordByUserId, updateAuthUserPasswordRecord, updateAuthUserRecord, verifyAuthUserPasswordOnD1 } from './authUsers.js';
import { getAccount, getAccountByPrimaryEmail, upsertAccount } from './identityStores.js';
import type { D1Database } from './sentReports.js';
import { hashPasswordScryptV1 } from './passwords.js';
import { consumePasswordResetCode, consumeSignupCode, createAccessCode, listActiveAccessCodes } from './authAccessCodes.js';

interface AuthEnv {
  DB: D1Database;
  AUTH_SESSION_TTL_MINUTES?: string;
  AUTH_REFRESH_TTL_MINUTES?: string;
  AUTH_REAUTH_TTL_MINUTES?: string;
  AUTH_ALLOW_SELF_REGISTER?: string;
  AUTH_ALLOW_SELF_REGISTER_ADMIN?: string;
  AUTH_REQUIRE_SIGNUP_CODE?: string;
  AUTH_ACCESS_CODE_TTL_MINUTES?: string;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function positiveMinutes(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.max(1, Math.trunc(value)) : fallback;
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function addMinutes(date: Date, minutes: number): string {
  return new Date(date.getTime() + minutes * 60_000).toISOString();
}

async function materializeAccount(db: D1Database, user: {
  account_id: string;
  user_id: string;
  display_name: string;
  avatar_url?: string;
  auth_provider?: AuthProvider | null;
}): Promise<string> {
  const existingById = await getAccount(db, user.account_id);
  const existing = existingById ?? await getAccountByPrimaryEmail(db, user.user_id);
  const now = new Date().toISOString();
  const account = {
    accountId: existing?.accountId ?? user.account_id,
    displayName: user.display_name,
    primaryEmail: existing?.primaryEmail ?? user.user_id,
    emailVerified: existing?.emailVerified ?? false,
    avatarUrl: user.avatar_url ?? existing?.avatarUrl ?? null,
    status: existing?.status ?? 'active',
    authProvider: user.auth_provider ?? existing?.authProvider ?? 'local',
    lastLoginAt: now,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
  await upsertAccount(db, account);
  return account.accountId;
}

function sessionUser(session: {
  account_id: string; user_id: string; role: AuthRole; display_name: string;
  avatar_url?: string; auth_provider?: AuthProvider | null;
}) {
  return {
    account_id: session.account_id,
    user_id: session.user_id,
    role: session.role,
    display_name: session.display_name,
    avatar_url: session.avatar_url ?? null,
    auth_provider: session.auth_provider ?? null
  };
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match?.[1]?.trim() || null;
}

async function mintSessionPair(db: D1Database, user: {
  account_id: string; user_id: string; role: AuthRole; display_name: string;
  avatar_url?: string; auth_provider?: AuthProvider | null;
}, accountId: string, familyId: string, env: AuthEnv): Promise<{
  accessToken: string; refreshToken: string; access: Awaited<ReturnType<typeof createAuthSessionRecord>>;
  refreshExpiry: string;
}> {
  const now = new Date();
  const issuedAt = now.toISOString();
  const reauthExpiry = addMinutes(now, positiveMinutes(env.AUTH_REAUTH_TTL_MINUTES, 10));
  const accessToken = newToken();
  const access = await createAuthSessionRecord(db, {
    session_id: crypto.randomUUID(), token: accessToken, account_id: accountId,
    user_id: user.user_id, role: user.role, display_name: user.display_name,
    ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
    ...(user.auth_provider ? { auth_provider: user.auth_provider } : {}),
    session_type: 'access', refresh_family_id: familyId, issued_at_utc: issuedAt,
    expires_at_utc: addMinutes(now, positiveMinutes(env.AUTH_SESSION_TTL_MINUTES, 30 * 24 * 60)),
    reauth_expires_at_utc: reauthExpiry
  });
  if (!access) throw new Error('Access session could not be persisted.');
  const refreshToken = newToken();
  const refreshExpiry = addMinutes(now, positiveMinutes(env.AUTH_REFRESH_TTL_MINUTES, 90 * 24 * 60));
  const refresh = await createAuthSessionRecord(db, {
    session_id: crypto.randomUUID(), token: refreshToken, account_id: accountId,
    user_id: user.user_id, role: user.role, display_name: user.display_name,
    ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
    ...(user.auth_provider ? { auth_provider: user.auth_provider } : {}),
    session_type: 'refresh', refresh_family_id: familyId, issued_at_utc: issuedAt,
    expires_at_utc: refreshExpiry, reauth_expires_at_utc: reauthExpiry
  });
  if (!refresh) throw new Error('Refresh session could not be persisted.');
  return { accessToken, refreshToken, access, refreshExpiry };
}

export async function handleAuth(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  if (url.pathname === '/api/auth/refresh' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { /* handled as missing refresh token */ }
    const token = typeof payload.refresh_token === 'string' ? payload.refresh_token.trim() : '';
    if (!token) return json({ error_code: 'VALIDATION_ERROR', message: 'refresh_token is required.' }, 400);
    const record = await findAuthSessionRecordByToken(env.DB, token);
    if (!record || record.session_type !== 'refresh' || !record.refresh_family_id) {
      return json({ error_code: 'REFRESH_TOKEN_INVALID', message: 'Refresh token is not valid.' }, 401);
    }
    if (record.revoked_at_utc) {
      await revokeAuthSessionFamilyRecords(env.DB, record.refresh_family_id, new Date().toISOString());
      return json({ error_code: 'REFRESH_TOKEN_REUSED', message: 'This refresh token was already used. Every session in its chain has been revoked; sign in again.' }, 401);
    }
    const expiry = Date.parse(record.expires_at_utc);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'REFRESH_TOKEN_EXPIRED', message: 'Refresh token has expired. Sign in again.' }, 401);
    }
    const user = await findAuthUserRecordByUserId(env.DB, record.user_id);
    const account = await getAccount(env.DB, record.account_id);
    if (!user || user.status !== 'active' || !account || account.status !== 'active') {
      await revokeAuthSessionFamilyRecords(env.DB, record.refresh_family_id, new Date().toISOString());
      return json({ error_code: 'USER_NOT_FOUND', message: 'This account no longer exists. Sign in again.' }, 401);
    }
    const now = new Date().toISOString();
    const revoked = await revokeAuthSessionRecord(env.DB, token, now);
    if (!revoked) {
      await revokeAuthSessionFamilyRecords(env.DB, record.refresh_family_id, new Date().toISOString());
      return json({ error_code: 'REFRESH_TOKEN_REUSED', message: 'This refresh token was already used. Every session in its chain has been revoked; sign in again.' }, 401);
    }
    const pair = await mintSessionPair(env.DB, user, record.account_id, record.refresh_family_id, env);
    if (!pair.access) throw new Error('Access session creation failed.');
    return json({
      access_token: pair.accessToken, token_type: 'Bearer',
      refresh_token: pair.refreshToken, refresh_expires_at_utc: pair.refreshExpiry,
      user: sessionUser(pair.access), session_expires_at_utc: pair.access.expires_at_utc,
      reauth_expires_at_utc: pair.access.reauth_expires_at_utc
    });
  }

  if (url.pathname === '/api/auth/logout' && method === 'POST') {
    const token = bearerToken(request);
    if (token) {
      const record = await findAuthSessionRecordByToken(env.DB, token);
      if (record?.refresh_family_id) {
        await revokeAuthSessionFamilyRecords(env.DB, record.refresh_family_id, new Date().toISOString());
      } else if (record) {
        await revokeAuthSessionRecord(env.DB, token, new Date().toISOString());
      }
    }
    return json({ ok: true });
  }

  if (url.pathname === '/api/auth/access-help' && method === 'GET') {
    return json({
      signup_enabled: env.AUTH_ALLOW_SELF_REGISTER !== 'false',
      admin_signup_enabled: env.AUTH_ALLOW_SELF_REGISTER_ADMIN !== 'false',
      signup_code_required: env.AUTH_REQUIRE_SIGNUP_CODE === 'true',
      signup_code_length: 6,
      user_id_rules: { pattern: '^[^\\\\s@]+@[^\\\\s@]+\\\\.[^\\\\s@]+
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const current = await findAuthUserRecordByUserId(env.DB, session.user_id);
    if (!current) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 400);
    const displayName = typeof payload.display_name === 'string' ? payload.display_name.trim() : current.display_name;
    if (!displayName) return json({ error_code: 'VALIDATION_ERROR', message: 'display_name is required.' }, 400);
    let avatarUrl: string | null | undefined = current.avatar_url ?? null;
    if (payload.avatar_url === null) avatarUrl = null;
    else if (typeof payload.avatar_url === 'string') {
      const candidate = payload.avatar_url.trim();
      if (candidate) {
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('invalid protocol');
        } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'avatar_url must be http/https URL.' }, 400); }
        avatarUrl = candidate;
      } else avatarUrl = null;
    }
    const updated = await updateAuthUserRecord(env.DB, {
      user_id: session.user_id, display_name: displayName, avatar_url: avatarUrl,
      updated_at: new Date().toISOString()
    });
    if (!updated) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 400);
    const account = await getAccount(env.DB, session.account_id);
    if (account) {
      await upsertAccount(env.DB, {
        ...account, displayName, avatarUrl: avatarUrl ?? null, updatedAt: new Date().toISOString()
      });
    }
    return json({ ok: true, user: {
      account_id: updated.account_id, user_id: updated.user_id, role: updated.role,
      display_name: updated.display_name, ...(updated.avatar_url ? { avatar_url: updated.avatar_url } : {}),
      ...(updated.auth_provider ? { auth_provider: updated.auth_provider } : {})
    }});
  }

  if (url.pathname === '/api/auth/change-password' && method === 'POST') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { /* handled as missing credentials */ }
    const currentPassword = typeof payload.current_password === 'string' ? payload.current_password : '';
    const newPassword = typeof payload.new_password === 'string' ? payload.new_password : '';
    if (!currentPassword || !newPassword) {
      return json({ error_code: 'VALIDATION_ERROR', message: 'current_password and new_password are required.' }, 400);
    }
    const verified = await verifyAuthUserPasswordOnD1(env.DB, session.user_id, currentPassword);
    if (!verified) return json({ error_code: 'INVALID_CREDENTIALS', message: 'Current password is incorrect.' }, 401);
    if (newPassword.length < 8) return json({ error_code: 'WEAK_PASSWORD', message: 'New password must be at least 8 characters.' }, 400);
    if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      return json({ error_code: 'WEAK_PASSWORD', message: 'New password must include uppercase, lowercase, and number.' }, 400);
    }
    const hash = await hashPasswordScryptV1(newPassword);
    const updated = await updateAuthUserPasswordRecord(env.DB, session.user_id, hash, 'scrypt-v1');
    if (!updated) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 400);
    return json({ ok: true });
  }

  if (url.pathname === '/api/auth/reauth' && method === 'POST') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { /* handled as missing password */ }
    const password = typeof payload.password === 'string' ? payload.password : '';
    if (!password) return json({ error_code: 'VALIDATION_ERROR', message: 'password is required for re-auth.' }, 400);
    const user = await verifyAuthUserPasswordOnD1(env.DB, session.user_id, password);
    if (!user) return json({ error_code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' }, 401);
    const reauthExpiry = addMinutes(new Date(), positiveMinutes(env.AUTH_REAUTH_TTL_MINUTES, 10));
    const updated = await updateAuthSessionRecord(env.DB, {
      session_id: session.session_id, reauth_expires_at_utc: reauthExpiry, updated_at_utc: new Date().toISOString()
    });
    if (!updated) return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    return json({ ok: true, reauth_expires_at_utc: updated.reauth_expires_at_utc });
  }

  if (url.pathname === '/api/auth/me' && method === 'GET') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    if (!session || session.session_type !== 'access' || session.revoked_at_utc) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    const expiry = Date.parse(session.expires_at_utc);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    return json({
      ...sessionUser(session), issued_at_utc: session.issued_at_utc,
      session_expires_at_utc: session.expires_at_utc,
      reauth_expires_at_utc: session.reauth_expires_at_utc
    });
  }

  if (url.pathname !== '/api/auth/login' || method !== 'POST') return null;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const payload = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const userId = typeof payload.user_id === 'string'
    ? payload.user_id
    : typeof payload.username === 'string' ? payload.username : '';
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!userId.trim() || !password) {
    return json({ error_code: 'VALIDATION_ERROR', message: 'user_id and password are required.' }, 400);
  }

  const existing = await findAuthUserRecordByUserId(env.DB, userId.trim());
  const user = await verifyAuthUserPasswordOnD1(env.DB, userId.trim(), password);
  if (!user) {
    return json({
      error_code: existing ? 'INVALID_CREDENTIALS' : 'USER_NOT_FOUND',
      message: existing
        ? 'Invalid username or password.'
        : 'Account not found. Create an account on this control-plane node.'
    }, 401);
  }

  const accountId = await materializeAccount(env.DB, user);
  const now = new Date();
  const issuedAt = now.toISOString();
  const accessExpiry = addMinutes(now, positiveMinutes(env.AUTH_SESSION_TTL_MINUTES, 30 * 24 * 60));
  const reauthExpiry = addMinutes(now, positiveMinutes(env.AUTH_REAUTH_TTL_MINUTES, 10));
  const refreshFamilyId = payload.issue_refresh_token === true ? crypto.randomUUID() : null;
  const accessToken = newToken();

  const access = await createAuthSessionRecord(env.DB, {
    session_id: crypto.randomUUID(),
    token: accessToken,
    account_id: accountId,
    user_id: user.user_id,
    role: user.role as AuthRole,
    display_name: user.display_name,
    ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
    ...(user.auth_provider ? { auth_provider: user.auth_provider } : {}),
    session_type: 'access',
    refresh_family_id: refreshFamilyId,
    issued_at_utc: issuedAt,
    expires_at_utc: accessExpiry,
    reauth_expires_at_utc: reauthExpiry
  });
  if (!access) throw new Error('Access session could not be persisted.');

  let refreshToken: string | null = null;
  let refreshExpiry: string | null = null;
  if (refreshFamilyId) {
    refreshToken = newToken();
    refreshExpiry = addMinutes(now, positiveMinutes(env.AUTH_REFRESH_TTL_MINUTES, 90 * 24 * 60));
    const refresh = await createAuthSessionRecord(env.DB, {
      session_id: crypto.randomUUID(),
      token: refreshToken,
      account_id: accountId,
      user_id: user.user_id,
      role: user.role as AuthRole,
      display_name: user.display_name,
      ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
      ...(user.auth_provider ? { auth_provider: user.auth_provider } : {}),
      session_type: 'refresh',
      refresh_family_id: refreshFamilyId,
      issued_at_utc: issuedAt,
      expires_at_utc: refreshExpiry,
      reauth_expires_at_utc: reauthExpiry
    });
    if (!refresh) throw new Error('Refresh session could not be persisted.');
  }

  return json({
    access_token: accessToken,
    token_type: 'Bearer',
    ...(refreshToken && refreshExpiry ? {
      refresh_token: refreshToken,
      refresh_expires_at_utc: refreshExpiry
    } : {}),
    user: {
      account_id: accountId,
      user_id: user.user_id,
      role: user.role,
      display_name: user.display_name,
      avatar_url: user.avatar_url ?? null,
      auth_provider: user.auth_provider ?? null
    },
    session_expires_at_utc: access.expires_at_utc,
    reauth_expires_at_utc: access.reauth_expires_at_utc
  });
}
, min_length: 5, max_length: 128, example: 'name@example.test' },
      password_rules: { min_length: 8, requires_upper: true, requires_lower: true, requires_number: true }
    });
  }

  if (url.pathname === '/api/auth/register' && method === 'POST') {
    if (env.AUTH_ALLOW_SELF_REGISTER === 'false') {
      return json({ error_code: 'SIGNUP_DISABLED', message: 'Self registration is disabled.' }, 403);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const userId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
    const displayName = typeof payload.display_name === 'string' ? payload.display_name.trim() : userId;
    const password = typeof payload.password === 'string' ? payload.password : '';
    const role = typeof payload.role === 'string' ? payload.role : 'developer';
    const signupCode = typeof payload.signup_code === 'string' ? payload.signup_code.trim() : '';
    if (!userId || !displayName || !password) {
      return json({ error_code: 'VALIDATION_ERROR', message: 'user_id, display_name and password are required.' }, 400);
    }
    if (userId.length < 5 || userId.length > 128 || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(userId)) {
      return json({ error_code: 'INVALID_USER_ID', message: 'user_id must be a valid email address.' }, 400);
    }
    const allowedRoles = new Set(['viewer', 'developer', 'auditor', 'operator', 'admin']);
    if (!allowedRoles.has(role)) return json({ error_code: 'VALIDATION_ERROR', message: 'Unsupported role.' }, 400);
    if (role === 'admin' && env.AUTH_ALLOW_SELF_REGISTER_ADMIN === 'false') {
      return json({ error_code: 'ADMIN_SIGNUP_DISABLED', message: 'Admin self registration is disabled.' }, 403);
    }
    if (password.length < 8) return json({ error_code: 'WEAK_PASSWORD', message: 'password must be at least 8 characters and include upper/lower/number.' }, 400);
    if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
      return json({ error_code: 'WEAK_PASSWORD', message: 'password must include at least one uppercase letter, one lowercase letter, and one number.' }, 400);
    }
    if (await findAuthUserRecordByUserId(env.DB, userId)) {
      return json({ error_code: 'USER_EXISTS', message: 'User already exists.' }, 409);
    }
    if (env.AUTH_REQUIRE_SIGNUP_CODE === 'true') {
      if (!/^\\d{6}$/.test(signupCode)) return json({ error_code: 'INVALID_SIGNUP_CODE', message: 'signup_code must be a 6-digit code issued by admin.' }, 400);
      const consumed = await consumeSignupCode(env.DB, signupCode);
      if (!consumed.ok) return json(consumed, 400);
    }
    const accountId = crypto.randomUUID();
    const now = new Date().toISOString();
    const passwordHash = await hashPasswordScryptV1(password);
    const created = await createAuthUserRecord(env.DB, {
      account_id: accountId, user_id: userId, password_hash: passwordHash,
      password_algo: 'scrypt-v1', role: role as AuthRole, source: 'custom',
      display_name: displayName, auth_provider: 'local', status: 'active',
      created_at: now, updated_at: now
    });
    if (!created) return json({ error_code: 'USER_CREATE_FAILED', message: 'User could not be created.' }, 400);
    await upsertAccount(env.DB, {
      accountId, primaryEmail: userId, displayName, emailVerified: false, status: 'active',
      authProvider: 'local', lastLoginAt: null, createdAt: now, updatedAt: now
    });
    return json({ ok: true, user: {
      account_id: accountId, user_id: created.user_id, role: created.role,
      display_name: created.display_name, auth_provider: created.auth_provider ?? null
    } }, 201);
  }

  if (url.pathname === '/api/auth/forgot-password/reset' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const userId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
    const resetCode = typeof payload.reset_code === 'string' ? payload.reset_code.trim() : '';
    const newPassword = typeof payload.new_password === 'string' ? payload.new_password : '';
    if (!userId) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 404);
    const user = await findAuthUserRecordByUserId(env.DB, userId);
    if (!user) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 404);
    if (newPassword.length < 8) return json({ error_code: 'WEAK_PASSWORD', message: 'New password must be at least 8 characters.' }, 400);
    if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      return json({ error_code: 'WEAK_PASSWORD', message: 'New password must include uppercase, lowercase, and number.' }, 400);
    }
    const consumed = await consumePasswordResetCode(env.DB, { code: resetCode, userId });
    if (!consumed.ok) return json(consumed, 400);
    const hash = await hashPasswordScryptV1(newPassword);
    const updated = await updateAuthUserPasswordRecord(env.DB, userId, hash, 'scrypt-v1');
    if (!updated) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 404);
    return json({ ok: true });
  }

  if (url.pathname.startsWith('/api/auth/admin/')) {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    if (session.role !== 'admin') return json({ error_code: 'RBAC_DENIED', message: 'Admin role required.' }, 403);
    if (url.pathname === '/api/auth/admin/signup-code' && method === 'POST') {
      let payload: Record<string, unknown> = {};
      try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>; } catch { payload = {}; }
      const raw = Number(payload.ttl_minutes);
      const ttl = Number.isFinite(raw) && raw > 0 ? Math.max(5, Math.min(120, Math.trunc(raw))) : positiveMinutes(env.AUTH_ACCESS_CODE_TTL_MINUTES, 30);
      const created = await createAccessCode(env.DB, { type: 'signup', createdBy: session.user_id, ttlMinutes: ttl });
      return json({ ok: true, code: created.code, expires_at_utc: created.expires_at_utc }, 201);
    }
    if (url.pathname === '/api/auth/admin/password-reset-code' && method === 'POST') {
      let payload: Record<string, unknown> = {};
      try { const parsed: unknown = await request.json(); if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>; } catch { payload = {}; }
      const userId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
      if (!userId) return json({ error_code: 'VALIDATION_ERROR', message: 'user_id is required.' }, 400);
      const user = await findAuthUserRecordByUserId(env.DB, userId);
      if (!user) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 404);
      const raw = Number(payload.ttl_minutes);
      const ttl = Number.isFinite(raw) && raw > 0 ? Math.max(5, Math.min(120, Math.trunc(raw))) : positiveMinutes(env.AUTH_ACCESS_CODE_TTL_MINUTES, 30);
      const created = await createAccessCode(env.DB, { type: 'password_reset', createdBy: session.user_id, userId, ttlMinutes: ttl });
      return json({ ok: true, user_id: userId, code: created.code, expires_at_utc: created.expires_at_utc }, 201);
    }
    if (url.pathname === '/api/auth/admin/codes' && method === 'GET') {
      const rawType = url.searchParams.get('type');
      const type = rawType === 'signup' || rawType === 'password_reset' ? rawType : 'all';
      return json(await listActiveAccessCodes(env.DB, type));
    }
    return json({ error: 'Route not yet migrated' }, 501);
  }

  if (url.pathname === '/api/auth/profile' && method === 'PATCH') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'Invalid request body.' }, 400); }
    const current = await findAuthUserRecordByUserId(env.DB, session.user_id);
    if (!current) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 400);
    const displayName = typeof payload.display_name === 'string' ? payload.display_name.trim() : current.display_name;
    if (!displayName) return json({ error_code: 'VALIDATION_ERROR', message: 'display_name is required.' }, 400);
    let avatarUrl: string | null | undefined = current.avatar_url ?? null;
    if (payload.avatar_url === null) avatarUrl = null;
    else if (typeof payload.avatar_url === 'string') {
      const candidate = payload.avatar_url.trim();
      if (candidate) {
        try {
          const parsed = new URL(candidate);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('invalid protocol');
        } catch { return json({ error_code: 'VALIDATION_ERROR', message: 'avatar_url must be http/https URL.' }, 400); }
        avatarUrl = candidate;
      } else avatarUrl = null;
    }
    const updated = await updateAuthUserRecord(env.DB, {
      user_id: session.user_id, display_name: displayName, avatar_url: avatarUrl,
      updated_at: new Date().toISOString()
    });
    if (!updated) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 400);
    const account = await getAccount(env.DB, session.account_id);
    if (account) {
      await upsertAccount(env.DB, {
        ...account, displayName, avatarUrl: avatarUrl ?? null, updatedAt: new Date().toISOString()
      });
    }
    return json({ ok: true, user: {
      account_id: updated.account_id, user_id: updated.user_id, role: updated.role,
      display_name: updated.display_name, ...(updated.avatar_url ? { avatar_url: updated.avatar_url } : {}),
      ...(updated.auth_provider ? { auth_provider: updated.auth_provider } : {})
    }});
  }

  if (url.pathname === '/api/auth/change-password' && method === 'POST') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { /* handled as missing credentials */ }
    const currentPassword = typeof payload.current_password === 'string' ? payload.current_password : '';
    const newPassword = typeof payload.new_password === 'string' ? payload.new_password : '';
    if (!currentPassword || !newPassword) {
      return json({ error_code: 'VALIDATION_ERROR', message: 'current_password and new_password are required.' }, 400);
    }
    const verified = await verifyAuthUserPasswordOnD1(env.DB, session.user_id, currentPassword);
    if (!verified) return json({ error_code: 'INVALID_CREDENTIALS', message: 'Current password is incorrect.' }, 401);
    if (newPassword.length < 8) return json({ error_code: 'WEAK_PASSWORD', message: 'New password must be at least 8 characters.' }, 400);
    if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      return json({ error_code: 'WEAK_PASSWORD', message: 'New password must include uppercase, lowercase, and number.' }, 400);
    }
    const hash = await hashPasswordScryptV1(newPassword);
    const updated = await updateAuthUserPasswordRecord(env.DB, session.user_id, hash, 'scrypt-v1');
    if (!updated) return json({ error_code: 'USER_NOT_FOUND', message: 'User not found.' }, 400);
    return json({ ok: true });
  }

  if (url.pathname === '/api/auth/reauth' && method === 'POST') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    const expiry = session ? Date.parse(session.expires_at_utc) : NaN;
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = await request.json();
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch { /* handled as missing password */ }
    const password = typeof payload.password === 'string' ? payload.password : '';
    if (!password) return json({ error_code: 'VALIDATION_ERROR', message: 'password is required for re-auth.' }, 400);
    const user = await verifyAuthUserPasswordOnD1(env.DB, session.user_id, password);
    if (!user) return json({ error_code: 'INVALID_CREDENTIALS', message: 'Invalid credentials.' }, 401);
    const reauthExpiry = addMinutes(new Date(), positiveMinutes(env.AUTH_REAUTH_TTL_MINUTES, 10));
    const updated = await updateAuthSessionRecord(env.DB, {
      session_id: session.session_id, reauth_expires_at_utc: reauthExpiry, updated_at_utc: new Date().toISOString()
    });
    if (!updated) return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    return json({ ok: true, reauth_expires_at_utc: updated.reauth_expires_at_utc });
  }

  if (url.pathname === '/api/auth/me' && method === 'GET') {
    const token = bearerToken(request);
    if (!token) return json({ error_code: 'UNAUTHORIZED', message: 'Bearer token is required.' }, 401);
    const session = await findAuthSessionRecordByToken(env.DB, token);
    if (!session || session.session_type !== 'access' || session.revoked_at_utc) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    const expiry = Date.parse(session.expires_at_utc);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      return json({ error_code: 'SESSION_EXPIRED', message: 'Session expired or invalid.' }, 401);
    }
    return json({
      ...sessionUser(session), issued_at_utc: session.issued_at_utc,
      session_expires_at_utc: session.expires_at_utc,
      reauth_expires_at_utc: session.reauth_expires_at_utc
    });
  }

  if (url.pathname !== '/api/auth/login' || method !== 'POST') return null;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const payload = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  const userId = typeof payload.user_id === 'string'
    ? payload.user_id
    : typeof payload.username === 'string' ? payload.username : '';
  const password = typeof payload.password === 'string' ? payload.password : '';
  if (!userId.trim() || !password) {
    return json({ error_code: 'VALIDATION_ERROR', message: 'user_id and password are required.' }, 400);
  }

  const existing = await findAuthUserRecordByUserId(env.DB, userId.trim());
  const user = await verifyAuthUserPasswordOnD1(env.DB, userId.trim(), password);
  if (!user) {
    return json({
      error_code: existing ? 'INVALID_CREDENTIALS' : 'USER_NOT_FOUND',
      message: existing
        ? 'Invalid username or password.'
        : 'Account not found. Create an account on this control-plane node.'
    }, 401);
  }

  const accountId = await materializeAccount(env.DB, user);
  const now = new Date();
  const issuedAt = now.toISOString();
  const accessExpiry = addMinutes(now, positiveMinutes(env.AUTH_SESSION_TTL_MINUTES, 30 * 24 * 60));
  const reauthExpiry = addMinutes(now, positiveMinutes(env.AUTH_REAUTH_TTL_MINUTES, 10));
  const refreshFamilyId = payload.issue_refresh_token === true ? crypto.randomUUID() : null;
  const accessToken = newToken();

  const access = await createAuthSessionRecord(env.DB, {
    session_id: crypto.randomUUID(),
    token: accessToken,
    account_id: accountId,
    user_id: user.user_id,
    role: user.role as AuthRole,
    display_name: user.display_name,
    ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
    ...(user.auth_provider ? { auth_provider: user.auth_provider } : {}),
    session_type: 'access',
    refresh_family_id: refreshFamilyId,
    issued_at_utc: issuedAt,
    expires_at_utc: accessExpiry,
    reauth_expires_at_utc: reauthExpiry
  });
  if (!access) throw new Error('Access session could not be persisted.');

  let refreshToken: string | null = null;
  let refreshExpiry: string | null = null;
  if (refreshFamilyId) {
    refreshToken = newToken();
    refreshExpiry = addMinutes(now, positiveMinutes(env.AUTH_REFRESH_TTL_MINUTES, 90 * 24 * 60));
    const refresh = await createAuthSessionRecord(env.DB, {
      session_id: crypto.randomUUID(),
      token: refreshToken,
      account_id: accountId,
      user_id: user.user_id,
      role: user.role as AuthRole,
      display_name: user.display_name,
      ...(user.avatar_url ? { avatar_url: user.avatar_url } : {}),
      ...(user.auth_provider ? { auth_provider: user.auth_provider } : {}),
      session_type: 'refresh',
      refresh_family_id: refreshFamilyId,
      issued_at_utc: issuedAt,
      expires_at_utc: refreshExpiry,
      reauth_expires_at_utc: reauthExpiry
    });
    if (!refresh) throw new Error('Refresh session could not be persisted.');
  }

  return json({
    access_token: accessToken,
    token_type: 'Bearer',
    ...(refreshToken && refreshExpiry ? {
      refresh_token: refreshToken,
      refresh_expires_at_utc: refreshExpiry
    } : {}),
    user: {
      account_id: accountId,
      user_id: user.user_id,
      role: user.role,
      display_name: user.display_name,
      avatar_url: user.avatar_url ?? null,
      auth_provider: user.auth_provider ?? null
    },
    session_expires_at_utc: access.expires_at_utc,
    reauth_expires_at_utc: access.reauth_expires_at_utc
  });
}
