import { describe, expect, it } from 'vitest';
import { consumePasswordResetCode, consumeSignupCode, createAccessCode, listActiveAccessCodes } from './authAccessCodes.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

type Row = {
  id: string; code_type: 'signup' | 'password_reset'; code: string; user_id: string | null;
  created_by: string; created_at_utc: string; expires_at_utc: string; used_at_utc: string | null;
};

function fakeDb() {
  const rows = new Map<string, Row>();
  const db: D1Database = {
    prepare: (sql: string) => {
      let values: unknown[] = [];
      const statement: D1PreparedStatement = {
        bind: (...args: unknown[]) => { values = args; return statement; },
        first: async <T>() => {
          if (sql.includes('SELECT id FROM auth_access_codes')) {
            const [code, type, now, userA, userB] = values;
            const row = [...rows.values()].find(r => r.code === code && r.code_type === type &&
              r.used_at_utc === null && r.expires_at_utc > String(now) &&
              (userA === null || r.user_id?.toLowerCase() === String(userB).toLowerCase()));
            return (row ? { id: row.id } : null) as T | null;
          }
          return null;
        },
        run: async () => {
          if (sql.includes('INSERT INTO auth_access_codes')) {
            const [id, code_type, code, user_id, created_by, created_at_utc, expires_at_utc] = values;
            rows.set(String(id), { id: String(id), code_type: code_type as Row['code_type'],
              code: String(code), user_id: user_id as string | null, created_by: String(created_by),
              created_at_utc: String(created_at_utc), expires_at_utc: String(expires_at_utc), used_at_utc: null });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE auth_access_codes')) {
            const [usedAt, id, now] = values;
            const row = rows.get(String(id));
            if (row && row.used_at_utc === null && row.expires_at_utc > String(now)) {
              row.used_at_utc = String(usedAt);
              return { success: true, meta: { changes: 1 } };
            }
            return { success: true, meta: { changes: 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
        all: async <T>() => {
          const [now, typeA, typeB] = values;
          const result = [...rows.values()].filter(r => r.used_at_utc === null &&
            r.expires_at_utc > String(now) && (typeA === 'all' || r.code_type === typeB));
          return { success: true, results: result.map(row => ({ ...row, type: row.code_type })) as T[] };
        }
      };
      return statement;
    }
  };
  return { db, rows };
}

describe('D1 auth access codes', () => {
  it('creates six-digit signup codes and lists only active codes', async () => {
    const { db } = fakeDb();
    const code = await createAccessCode(db, { type: 'signup', createdBy: 'admin@example.com' });
    expect(code.code).toMatch(/^\d{6}$/);
    expect(await listActiveAccessCodes(db, 'signup')).toMatchObject([{ code: code.code, type: 'signup' }]);
  });

  it('consumes a signup code once only', async () => {
    const { db } = fakeDb();
    const code = await createAccessCode(db, { type: 'signup', createdBy: 'admin' });
    expect(await consumeSignupCode(db, code.code)).toEqual({ ok: true });
    expect(await consumeSignupCode(db, code.code)).toMatchObject({ ok: false, error_code: 'INVALID_SIGNUP_CODE' });
    expect(await listActiveAccessCodes(db, 'all')).toEqual([]);
  });

  it('binds password reset codes to the intended user', async () => {
    const { db } = fakeDb();
    const code = await createAccessCode(db, {
      type: 'password_reset', createdBy: 'admin', userId: 'person@example.com'
    });
    expect(await consumePasswordResetCode(db, { code: code.code, userId: 'other@example.com' }))
      .toMatchObject({ ok: false, error_code: 'INVALID_RESET_CODE' });
    expect(await consumePasswordResetCode(db, { code: code.code, userId: 'PERSON@example.com' }))
      .toEqual({ ok: true });
  });
});
