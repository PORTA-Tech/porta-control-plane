import { describe, expect, it } from 'vitest';
import { allowDeviceAccountAccess, attachDeviceIdentity, requireDeviceAuth } from './deviceAuth.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

function makeDb(credentialHash: string | null = null, payload: unknown = null): D1Database {
  return {
    prepare(sql: string) {
      let values: unknown[] = [];
      const statement: D1PreparedStatement = {
        bind(...args: unknown[]) { values = args; return statement; },
        async first<T>() {
          if (sql.includes('device_secret_hash')) {
            return (credentialHash ? {
              device_secret_hash: credentialHash,
              device_secret_created_at_utc: '2026-12-23T00:00:00.000Z'
            } : null) as T | null;
          }
          if (sql.includes('payload_json')) {
            return (payload ? { payload_json: payload } : null) as T | null;
          }
          return null;
        },
        async run() { return { success: true, meta: { changes: 0 } }; },
        async all<T>() { return { success: true, results: [] as T[] }; }
      };
      return statement;
    }
  };
}

describe('Workers device authentication policy', () => {
  it('marks requests without credentials unauthenticated', async () => {
    const identity = await attachDeviceIdentity(makeDb(), new Request('https://worker.test/agent'));
    expect(identity).toEqual({ deviceAuthenticated: false });
  });

  it('allows missing credentials in log mode for rollout compatibility', async () => {
    const decision = await requireDeviceAuth(
      makeDb(),
      new Request('https://worker.test/agent'),
      { PORTA_DEVICE_AUTH_MODE: 'log' }
    );
    expect(decision.allowed).toBe(true);
    if (decision.allowed) expect(decision.identity.deviceAuthenticated).toBe(false);
  });

  it('rejects missing credentials in enforce mode', async () => {
    const decision = await requireDeviceAuth(
      makeDb(),
      new Request('https://worker.test/agent'),
      { PORTA_DEVICE_AUTH_MODE: 'enforce' }
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.status).toBe(401);
      expect(decision.body.error_code).toBe('DEVICE_CREDENTIAL_REQUIRED');
    }
  });

  it('does not authorize account access without a proven device identity in enforce mode', async () => {
    const decision = await allowDeviceAccountAccess(
      makeDb(),
      { deviceAuthenticated: false },
      'account-1',
      { PORTA_DEVICE_AUTH_MODE: 'enforce' }
    );
    expect(decision).toMatchObject({ allowed: false, reason: 'no_device_credential', enforcing: true });
  });
});
