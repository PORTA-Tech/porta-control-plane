import type { AuthRole } from '../../src/store/authUserStore.js';
import type { AuthProvider } from '@porta/api-contracts';
import { createAuthSessionRecord } from './authSessions.js';
import { findAuthUserRecordByUserId, verifyAuthUserPasswordOnD1 } from './authUsers.js';
import { getAccount, getAccountByPrimaryEmail, upsertAccount } from './identityStores.js';
import type { D1Database } from './sentReports.js';

interface AuthEnv {
  DB: D1Database;
  AUTH_SESSION_TTL_MINUTES?: string;
  AUTH_REFRESH_TTL_MINUTES?: string;
  AUTH_REAUTH_TTL_MINUTES?: string;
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

export async function handleAuth(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname !== '/api/auth/login' || request.method.toUpperCase() !== 'POST') return null;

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
