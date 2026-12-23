import { describe, expect, it } from 'vitest';
import { verifyAuthUserPasswordOnD1 } from './authUsers.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

const VALID_HASH =
  '000102030405060708090a0b0c0d0e0f:d4d01a3a33439d8b510205657a704b5da3508637be41117ccc62e326cf72dae6ec5723ad2e3cc3248e964fcb0af89e9f8282e218fd9768116684db1a227bc4c8';

function fakeDb(overrides: Record<string, unknown> = {}): D1Database {
  const row = {
    account_id: 'account-1',
    user_id: 'person@example.com',
    password_hash: VALID_HASH,
    password_algo: 'scrypt-v1',
    role: 'developer',
    source: 'custom',
    display_name: 'Person',
    avatar_url: null,
    auth_provider: 'local',
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    last_login_at: null,
    ...overrides
  };
  const db: D1Database = {
    prepare: () => {
      const statement: D1PreparedStatement = {
        bind: () => statement,
        first: async <T>() => row as T,
        run: async () => ({ success: true, meta: { changes: 0 } }),
        all: async <T>() => ({ success: true, results: [row as T] })
      };
      return statement;
    }
  };
  return db;
}

describe('D1 auth user password verification', () => {
  it('verifies existing scrypt-v1 credentials without rewriting the hash', async () => {
    const result = await verifyAuthUserPasswordOnD1(fakeDb(), 'person@example.com', 'Reporta-Password-2026');
    expect(result?.user_id).toBe('person@example.com');
    expect(result?.password_hash).toBe(VALID_HASH);
  });

  it('rejects incorrect passwords, inactive users, and unknown algorithms', async () => {
    await expect(verifyAuthUserPasswordOnD1(fakeDb(), 'person@example.com', 'wrong-password')).resolves.toBeNull();
    await expect(verifyAuthUserPasswordOnD1(fakeDb({ status: 'suspended' }), 'person@example.com', 'Reporta-Password-2026')).resolves.toBeNull();
    await expect(verifyAuthUserPasswordOnD1(fakeDb({ password_algo: 'unknown' }), 'person@example.com', 'Reporta-Password-2026')).resolves.toBeNull();
  });
});
