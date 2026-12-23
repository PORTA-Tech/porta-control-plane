import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAuthSessionRecord,
  findAuthSessionRecordByToken,
  revokeAuthSessionFamilyRecords,
  revokeAuthSessionRecord
} from './authSessions.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

interface Row {
  session_id: string;
  token_hash: string;
  account_id: string;
  user_id: string;
  role: 'viewer' | 'operator' | 'admin' | 'auditor' | 'developer' | 'agent';
  display_name: string;
  avatar_url: string | null;
  auth_provider: null;
  session_type: 'access' | 'refresh';
  refresh_family_id: string | null;
  issued_at_utc: string;
  expires_at_utc: string;
  reauth_expires_at_utc: string;
  revoked_at_utc: string | null;
  created_at_utc: string;
  updated_at_utc: string;
}

function fakeDb() {
  const rows = new Map<string, Row>();
  const db: D1Database = {
    prepare: (sql: string) => {
      let values: unknown[] = [];
      const statement: D1PreparedStatement = {
        bind: (...args: unknown[]) => { values = args; return statement; },
        first: async <T>() => {
          if (sql.includes('WHERE token_hash')) {
            return ([...rows.values()].find((row) => row.token_hash === values[0]) ?? null) as T | null;
          }
          if (sql.includes('WHERE session_id')) {
            return (rows.get(String(values[0])) ?? null) as T | null;
          }
          return null;
        },
        run: async () => {
          if (sql.includes('INSERT INTO auth_sessions')) {
            const [session_id, token_hash, account_id, user_id, role, display_name, avatar_url, auth_provider,
              session_type, refresh_family_id, issued_at_utc, expires_at_utc, reauth_expires_at_utc,
              , created_at_utc, updated_at_utc] = values;
            if (rows.has(String(session_id))) return { success: true, meta: { changes: 0 } };
            rows.set(String(session_id), {
              session_id: String(session_id), token_hash: String(token_hash), account_id: String(account_id),
              user_id: String(user_id), role: role as Row['role'], display_name: String(display_name),
              avatar_url: avatar_url as string | null, auth_provider: auth_provider as null,
              session_type: session_type as Row['session_type'], refresh_family_id: refresh_family_id as string | null,
              issued_at_utc: String(issued_at_utc), expires_at_utc: String(expires_at_utc),
              reauth_expires_at_utc: String(reauth_expires_at_utc), revoked_at_utc: null,
              created_at_utc: String(created_at_utc), updated_at_utc: String(updated_at_utc)
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE auth_sessions SET revoked_at_utc')) {
            let changes = 0;
            for (const row of rows.values()) {
              const matches = sql.includes('token_hash = ?')
                ? row.token_hash === values[2]
                : row.refresh_family_id === values[2];
              if (matches && row.revoked_at_utc === null) {
                row.revoked_at_utc = String(values[0]);
                row.updated_at_utc = String(values[1]);
                changes++;
              }
            }
            return { success: true, meta: { changes } };
          }
          return { success: true, meta: { changes: 0 } };
        },
        all: async () => ({ success: true, results: [] })
      };
      return statement;
    }
  };
  return { db, rows };
}

describe('D1 auth session store', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('stores only a SHA-256 token hash and retrieves the session by token', async () => {
    const { db, rows } = fakeDb();
    const session = await createAuthSessionRecord(db, {
      session_id: 'session-1', token: 'secret-bearer-token', account_id: 'account-1',
      user_id: 'person@example.com', role: 'operator', display_name: 'Person',
      issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2026-12-24T08:00:00.000Z',
      reauth_expires_at_utc: '2026-12-30T08:00:00.000Z'
    });

    expect(session?.session_id).toBe('session-1');
    expect(rows.get('session-1')?.token_hash).not.toBe('secret-bearer-token');
    expect(await findAuthSessionRecordByToken(db, 'secret-bearer-token')).toMatchObject({
      session_id: 'session-1', session_type: 'access'
    });
  });

  it('revokes a token once and does not revoke it twice', async () => {
    const { db } = fakeDb();
    await createAuthSessionRecord(db, {
      session_id: 'session-2', token: 'token-2', account_id: 'account-1',
      user_id: 'person@example.com', role: 'operator', display_name: 'Person',
      issued_at_utc: '2026-12-23T08:00:00.000Z',
      expires_at_utc: '2026-12-24T08:00:00.000Z',
      reauth_expires_at_utc: '2026-12-30T08:00:00.000Z'
    });
    expect(await revokeAuthSessionRecord(db, 'token-2', '2026-12-23T09:00:00.000Z')).toBe(true);
    expect(await revokeAuthSessionRecord(db, 'token-2', '2026-12-23T09:01:00.000Z')).toBe(false);
  });

  it('revokes all active sessions in a refresh family', async () => {
    const { db } = fakeDb();
    for (const id of ['access-a', 'refresh-a']) {
      await createAuthSessionRecord(db, {
        session_id: id, token: id, account_id: 'account-1',
        user_id: 'person@example.com', role: 'operator', display_name: 'Person',
        session_type: id.startsWith('refresh') ? 'refresh' : 'access',
        refresh_family_id: 'family-1',
        issued_at_utc: '2026-12-23T08:00:00.000Z',
        expires_at_utc: '2026-12-24T08:00:00.000Z',
        reauth_expires_at_utc: '2026-12-30T08:00:00.000Z'
      });
    }
    expect(await revokeAuthSessionFamilyRecords(db, 'family-1', '2026-12-23T09:00:00.000Z')).toBe(2);
  });
});
