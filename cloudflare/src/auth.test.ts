import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createAuthSessionRecord: vi.fn(),
  findAuthSessionRecordByToken: vi.fn(),
  revokeAuthSessionFamilyRecords: vi.fn(),
  revokeAuthSessionRecord: vi.fn(),
  updateAuthSessionRecord: vi.fn(),
  findAuthUserRecordByUserId: vi.fn(),
  createAuthUserRecord: vi.fn(),
  listAuthUserRecords: vi.fn(),
  verifyAuthUserPasswordOnD1: vi.fn(),
  updateAuthUserRecord: vi.fn(),
  updateAuthUserPasswordRecord: vi.fn(),
  ensureAuthAccountIdentity: vi.fn(),
  getAccount: vi.fn(),
  getAccountByPrimaryEmail: vi.fn(),
  upsertAccount: vi.fn(),
  resolveAssignedRoleForUserOnD1: vi.fn()
}));

const growthEventMocks = vi.hoisted(() => ({ appendGrowthEventOnD1: vi.fn() }));
vi.mock('./growthEvents.js', () => growthEventMocks);

const accessCodeMocks = vi.hoisted(() => ({
  consumePasswordResetCode: vi.fn(),
  consumeSignupCode: vi.fn(),
  createAccessCode: vi.fn(),
  listActiveAccessCodes: vi.fn()
}));
vi.mock('./authAccessCodes.js', () => accessCodeMocks);
vi.mock('./authSessions.js', () => ({
  createAuthSessionRecord: mocks.createAuthSessionRecord,
  findAuthSessionRecordByToken: mocks.findAuthSessionRecordByToken,
  revokeAuthSessionFamilyRecords: mocks.revokeAuthSessionFamilyRecords,
  revokeAuthSessionRecord: mocks.revokeAuthSessionRecord,
  updateAuthSessionRecord: mocks.updateAuthSessionRecord
}));
vi.mock('./rbacStore.js', () => ({ resolveAssignedRoleForUserOnD1: mocks.resolveAssignedRoleForUserOnD1 }));
vi.mock('./authUsers.js', () => ({
  findAuthUserRecordByUserId: mocks.findAuthUserRecordByUserId,
  createAuthUserRecord: mocks.createAuthUserRecord,
  listAuthUserRecords: mocks.listAuthUserRecords,
  verifyAuthUserPasswordOnD1: mocks.verifyAuthUserPasswordOnD1,
  updateAuthUserRecord: mocks.updateAuthUserRecord,
  updateAuthUserPasswordRecord: mocks.updateAuthUserPasswordRecord
}));
vi.mock('./passwords.js', () => ({ hashPasswordScryptV1: vi.fn(async () => 'new-scrypt-hash') }));
vi.mock('./rbacStore.js', () => ({ resolveAssignedRoleForUserOnD1: mocks.resolveAssignedRoleForUserOnD1 }));
vi.mock('./identityStores.js', () => ({
  ensureAuthAccountIdentity: mocks.ensureAuthAccountIdentity,
  getAccount: mocks.getAccount,
  getAccountByPrimaryEmail: mocks.getAccountByPrimaryEmail,
  upsertAccount: mocks.upsertAccount
}));

import { handleAuth } from './auth.js';
import type { D1Database } from './sentReports.js';

const user = {
  account_id: 'account-123',
  user_id: 'person@example.com',
  password_hash: 'not-returned',
  password_algo: 'scrypt-v1',
  role: 'developer' as const,
  source: 'custom' as const,
  display_name: 'Person',
  status: 'active' as const,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z'
};

function request(body: unknown): Request {
  return new Request('https://reporta.example/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
}

describe('D1 login route', () => {
  const db = {} as D1Database;

  beforeEach(() => {
    vi.clearAllMocks();
    growthEventMocks.appendGrowthEventOnD1.mockResolvedValue(undefined);
    mocks.resolveAssignedRoleForUserOnD1.mockImplementation(async (_db: unknown, _userId: string, fallback: string) => fallback);
    mocks.findAuthUserRecordByUserId.mockResolvedValue(user);
    mocks.createAuthUserRecord.mockResolvedValue(user);
    mocks.listAuthUserRecords.mockResolvedValue([user]);
    mocks.verifyAuthUserPasswordOnD1.mockResolvedValue(user);
    mocks.updateAuthUserRecord.mockResolvedValue(user);
    mocks.updateAuthUserPasswordRecord.mockResolvedValue(true);
    accessCodeMocks.consumePasswordResetCode.mockResolvedValue({ ok: true });
    accessCodeMocks.consumeSignupCode.mockResolvedValue({ ok: true });
    accessCodeMocks.createAccessCode.mockResolvedValue({ code: '123456', expires_at_utc: '2099-01-01T00:00:00.000Z' });
    accessCodeMocks.listActiveAccessCodes.mockResolvedValue([]);
    mocks.ensureAuthAccountIdentity.mockResolvedValue(undefined);
    mocks.getAccount.mockResolvedValue({
      accountId: 'account-123', primaryEmail: user.user_id, displayName: 'Person',
      emailVerified: true, status: 'active', authProvider: 'local',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
    });
    mocks.getAccountByPrimaryEmail.mockResolvedValue(null);
    mocks.upsertAccount.mockResolvedValue(undefined);
    mocks.findAuthSessionRecordByToken.mockResolvedValue(null);
    mocks.revokeAuthSessionFamilyRecords.mockResolvedValue(1);
    mocks.revokeAuthSessionRecord.mockResolvedValue(true);
    mocks.updateAuthSessionRecord.mockImplementation(async (_db, input) => ({ ...input, session_type: 'access' }));
    mocks.createAuthSessionRecord.mockImplementation(async (_db, input) => ({
      session_id: input.session_id,
      account_id: input.account_id,
      user_id: input.user_id,
      role: input.role,
      display_name: input.display_name,
      session_type: input.session_type ?? 'access',
      refresh_family_id: input.refresh_family_id ?? null,
      issued_at_utc: input.issued_at_utc,
      expires_at_utc: input.expires_at_utc,
      reauth_expires_at_utc: input.reauth_expires_at_utc,
      created_at_utc: input.issued_at_utc,
      updated_at_utc: input.issued_at_utc
    }));
  });

  it('rejects missing credentials using the existing validation response', async () => {
    const response = await handleAuth(request({ user_id: 'person@example.com' }), { DB: db });
    expect(response?.status).toBe(400);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'VALIDATION_ERROR' });
    expect(mocks.createAuthSessionRecord).not.toHaveBeenCalled();
  });

  it('returns invalid credentials for an existing user with a wrong password', async () => {
    mocks.verifyAuthUserPasswordOnD1.mockResolvedValue(null);
    const response = await handleAuth(request({ user_id: 'person@example.com', password: 'wrong' }), { DB: db });
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'INVALID_CREDENTIALS' });
    expect(mocks.createAuthSessionRecord).not.toHaveBeenCalled();
  });

  it('creates an access session and returns the established login response shape', async () => {
    const response = await handleAuth(request({ user_id: 'person@example.com', password: 'correct' }), { DB: db });
    expect(response?.status).toBe(200);
    const body = await response?.json() as Record<string, any>;
    expect(body).toMatchObject({
      token_type: 'Bearer',
      user: {
        account_id: 'account-123',
        user_id: 'person@example.com',
        role: 'developer',
        display_name: 'Person'
      }
    });
    expect(typeof body.access_token).toBe('string');
    expect(body.access_token).toHaveLength(43);
    expect(body.refresh_token).toBeUndefined();
    expect(mocks.ensureAuthAccountIdentity).toHaveBeenCalledWith(db, user, expect.objectContaining({ accountId: 'account-123' }));
    expect(mocks.createAuthSessionRecord).toHaveBeenCalledTimes(1);
    expect(mocks.createAuthSessionRecord.mock.calls[0]?.[1]).toMatchObject({
      session_type: 'access',
      account_id: 'account-123',
      user_id: 'person@example.com'
    });
    expect(JSON.stringify(body)).not.toContain('password_hash');
    expect(JSON.stringify(body)).not.toContain('not-returned');
  });

  it('returns the effective D1-assigned role at login', async () => {
    mocks.resolveAssignedRoleForUserOnD1.mockResolvedValue('admin');
    const response = await handleAuth(request({ user_id: 'person@example.com', password: 'correct' }), { DB: db });
    const body = await response?.json() as Record<string, any>;
    expect(body.user.role).toBe('admin');
    expect(mocks.resolveAssignedRoleForUserOnD1).toHaveBeenCalledWith(db, user.user_id, user.role);
  });

  it('only issues a refresh token when explicitly requested', async () => {
    const response = await handleAuth(request({
      user_id: 'person@example.com', password: 'correct', issue_refresh_token: true
    }), { DB: db });
    const body = await response?.json() as Record<string, any>;
    expect(typeof body.refresh_token).toBe('string');
    expect(body.refresh_expires_at_utc).toBeTruthy();
    expect(mocks.createAuthSessionRecord).toHaveBeenCalledTimes(2);
    expect(mocks.createAuthSessionRecord.mock.calls[1]?.[1]).toMatchObject({
      session_type: 'refresh',
      refresh_family_id: expect.any(String)
    });
  });

  it('returns USER_NOT_FOUND when the account does not exist', async () => {
    mocks.findAuthUserRecordByUserId.mockResolvedValue(null);
    mocks.verifyAuthUserPasswordOnD1.mockResolvedValue(null);
    const response = await handleAuth(request({ username: 'missing@example.com', password: 'x' }), { DB: db });
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'USER_NOT_FOUND' });
  });
  it('requires the current password and extends the reauthentication window', async () => {
    const accessRecord = {
      session_id: 'access-reauth', account_id: 'account-123', user_id: user.user_id,
      role: user.role, display_name: user.display_name, session_type: 'access' as const,
      refresh_family_id: 'family-1', issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2099-01-01T00:00:00.000Z',
      reauth_expires_at_utc: '2026-12-23T08:01:00.000Z',
      created_at_utc: '2026-12-23T08:00:00.000Z', updated_at_utc: '2026-12-23T08:00:00.000Z'
    };
    mocks.findAuthSessionRecordByToken.mockResolvedValue(accessRecord);
    const response = await handleAuth(new Request('https://reporta.example/api/auth/reauth', {
      method: 'POST', headers: { Authorization: 'Bearer access-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'correct' })
    }), { DB: db });
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({ ok: true });
    expect(mocks.verifyAuthUserPasswordOnD1).toHaveBeenCalledWith(db, user.user_id, 'correct');
    expect(mocks.updateAuthSessionRecord).toHaveBeenCalledWith(db, expect.objectContaining({
      session_id: 'access-reauth', reauth_expires_at_utc: expect.any(String)
    }));
  });

  it('rejects an incorrect password during reauthentication', async () => {
    mocks.findAuthSessionRecordByToken.mockResolvedValue({
      session_id: 'access-reauth', account_id: 'account-123', user_id: user.user_id,
      role: user.role, display_name: user.display_name, session_type: 'access',
      refresh_family_id: 'family-1', issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2099-01-01T00:00:00.000Z',
      reauth_expires_at_utc: '2099-01-01T00:00:00.000Z',
      created_at_utc: '2026-12-23T08:00:00.000Z', updated_at_utc: '2026-12-23T08:00:00.000Z'
    });
    mocks.verifyAuthUserPasswordOnD1.mockResolvedValue(null);
    const response = await handleAuth(new Request('https://reporta.example/api/auth/reauth', {
      method: 'POST', headers: { Authorization: 'Bearer access-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'wrong' })
    }), { DB: db });
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toMatchObject({ error_code: 'INVALID_CREDENTIALS' });
    expect(mocks.updateAuthSessionRecord).not.toHaveBeenCalled();
  });

  it('updates the signed-in user profile and account display name', async () => {
    mocks.findAuthSessionRecordByToken.mockResolvedValue({
      session_id: 'profile-session', account_id: 'account-123', user_id: user.user_id,
      role: user.role, display_name: user.display_name, session_type: 'access',
      refresh_family_id: 'family-1', issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2099-01-01T00:00:00.000Z',
      reauth_expires_at_utc: '2099-01-01T00:00:00.000Z',
      created_at_utc: '2026-12-23T08:00:00.000Z', updated_at_utc: '2026-12-23T08:00:00.000Z'
    });
    mocks.updateAuthUserRecord.mockResolvedValueOnce({ ...user, display_name: 'New Name', avatar_url: 'https://example.com/avatar.png' });
    mocks.getAccount.mockResolvedValue({
      accountId: 'account-123', primaryEmail: user.user_id, displayName: 'Person',
      emailVerified: true, status: 'active', authProvider: 'local',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z'
    });
    const response = await handleAuth(new Request('https://reporta.example/api/auth/profile', {
      method: 'PATCH', headers: { Authorization: 'Bearer access-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ display_name: 'New Name', avatar_url: 'https://example.com/avatar.png' })
    }), { DB: db });
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({
      ok: true, user: { display_name: 'New Name', avatar_url: 'https://example.com/avatar.png' }
    });
    expect(mocks.updateAuthUserRecord).toHaveBeenCalledWith(db, expect.objectContaining({
      user_id: user.user_id, display_name: 'New Name', avatar_url: 'https://example.com/avatar.png'
    }));
    expect(mocks.upsertAccount).toHaveBeenCalledWith(db, expect.objectContaining({
      accountId: 'account-123', displayName: 'New Name', avatarUrl: 'https://example.com/avatar.png'
    }));
  });

  it('changes a password only after checking the current password and strength rules', async () => {
    mocks.findAuthSessionRecordByToken.mockResolvedValue({
      session_id: 'password-session', account_id: 'account-123', user_id: user.user_id,
      role: user.role, display_name: user.display_name, session_type: 'access',
      refresh_family_id: 'family-1', issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2099-01-01T00:00:00.000Z',
      reauth_expires_at_utc: '2099-01-01T00:00:00.000Z',
      created_at_utc: '2026-12-23T08:00:00.000Z', updated_at_utc: '2026-12-23T08:00:00.000Z'
    });
    const response = await handleAuth(new Request('https://reporta.example/api/auth/change-password', {
      method: 'POST', headers: { Authorization: 'Bearer access-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_password: 'correct', new_password: 'NewPassword123' })
    }), { DB: db });
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ ok: true });
    expect(mocks.updateAuthUserPasswordRecord).toHaveBeenCalledWith(
      db, user.user_id, 'new-scrypt-hash', 'scrypt-v1'
    );
  });

  it('registers a user with a compatible scrypt hash and creates an account profile', async () => {
    mocks.findAuthUserRecordByUserId.mockResolvedValue(null);
    mocks.createAuthUserRecord.mockResolvedValue({ ...user, user_id: 'new@example.com', display_name: 'New User' });
    const response = await handleAuth(new Request('https://reporta.example/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: 'new@example.com', display_name: 'New User', password: 'StrongPass123' })
    }), { DB: db });
    expect(response?.status).toBe(201);
    await expect(response?.json()).resolves.toMatchObject({
      ok: true, user: { user_id: 'new@example.com', display_name: 'New User' }
    });
    expect(mocks.ensureAuthAccountIdentity).toHaveBeenCalledWith(db, expect.objectContaining({ user_id: 'new@example.com' }), expect.objectContaining({ accountId: expect.any(String) }));
    expect(mocks.createAuthUserRecord).toHaveBeenCalledWith(db, expect.objectContaining({
      user_id: 'new@example.com', password_hash: 'new-scrypt-hash',
      password_algo: 'scrypt-v1', role: 'developer', source: 'custom'
    }));
    expect(mocks.upsertAccount).toHaveBeenCalledWith(db, expect.objectContaining({
      primaryEmail: 'new@example.com', displayName: 'New User', status: 'active'
    }));
  });

  it('requires and consumes a signup code when configured', async () => {
    mocks.findAuthUserRecordByUserId.mockResolvedValue(null);
    const response = await handleAuth(new Request('https://reporta.example/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: 'new@example.com', password: 'StrongPass123', signup_code: '123456' })
    }), { DB: db, AUTH_REQUIRE_SIGNUP_CODE: 'true' });
    expect(response?.status).toBe(201);
    expect(accessCodeMocks.consumeSignupCode).toHaveBeenCalledWith(db, '123456');
  });

  it('resets a password only with a valid user-bound reset code', async () => {
    const response = await handleAuth(new Request('https://reporta.example/api/auth/forgot-password/reset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: user.user_id, reset_code: '123456', new_password: 'NewPassword123' })
    }), { DB: db });
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ ok: true });
    expect(accessCodeMocks.consumePasswordResetCode).toHaveBeenCalledWith(db, {
      code: '123456', userId: user.user_id
    });
    expect(mocks.updateAuthUserPasswordRecord).toHaveBeenCalledWith(db, user.user_id, 'new-scrypt-hash', 'scrypt-v1');
  });

  it('restricts access-code administration to admin sessions', async () => {
    mocks.findAuthUserRecordByUserId.mockResolvedValueOnce({ ...user, role: 'admin' });
    mocks.findAuthSessionRecordByToken.mockResolvedValue({
      session_id: 'admin-session', account_id: 'account-admin', user_id: 'admin@example.com',
      role: 'admin', display_name: 'Admin', session_type: 'access',
      refresh_family_id: null, issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2099-01-01T00:00:00.000Z', reauth_expires_at_utc: '2099-01-01T00:00:00.000Z',
      created_at_utc: '2026-12-23T08:00:00.000Z', updated_at_utc: '2026-12-23T08:00:00.000Z'
    });
    const response = await handleAuth(new Request('https://reporta.example/api/auth/admin/signup-code', {
      method: 'POST', headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_minutes: 20 })
    }), { DB: db });
    expect(response?.status).toBe(201);
    await expect(response?.json()).resolves.toMatchObject({ ok: true, code: '123456' });
    expect(accessCodeMocks.createAccessCode).toHaveBeenCalledWith(db, expect.objectContaining({
      type: 'signup', createdBy: 'admin@example.com', ttlMinutes: 20
    }));
  });

  it('lists D1 auth users using only public identity fields', async () => {
    mocks.listAuthUserRecords.mockResolvedValue([
      { ...user, user_id: 'z@example.com' },
      { ...user, user_id: 'a@example.com' }
    ]);
    const response = await handleAuth(new Request('https://reporta.example/api/auth/users'), { DB: db });
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual([
      { user_id: 'a@example.com', role: 'developer', display_name: 'Person' },
      { user_id: 'z@example.com', role: 'developer', display_name: 'Person' }
    ]);
  });

});
