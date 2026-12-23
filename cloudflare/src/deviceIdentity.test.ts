import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceProfile, DeviceRegistrationRequest } from '@porta/api-contracts';
import { authenticateAccountSession, parseDeviceRegistrationRequest, registerDeviceOnD1 } from './deviceIdentity.js';

const store = vi.hoisted(() => ({
  profile: null as DeviceProfile | null,
  credential: null as { secretHash: string; createdAtUtc: string } | null,
  upsert: vi.fn(async (_db: unknown, profile: DeviceProfile) => { store.profile = profile; }),
  issue: vi.fn(async () => ({ secret: 'one-time-secret', record: { secretHash: 'hash', createdAtUtc: '2026-01-01T00:00:00.000Z' } })),
  audit: vi.fn(async () => {}),
  getCredential: vi.fn(async () => store.credential),
  getProfile: vi.fn(async () => store.profile),
  session: null as null | { account_id: string; user_id: string; session_type: 'access' | 'refresh'; revoked_at_utc: string | null; expires_at_utc: string }
}));

vi.mock('./devices.js', () => ({
  getDeviceProfile: store.getProfile,
  upsertDeviceProfile: store.upsert
}));
vi.mock('./deviceCredentials.js', () => ({
  getDeviceCredential: store.getCredential,
  issueDeviceSecret: store.issue,
  recordDeviceCredentialIssuance: store.audit
}));
vi.mock('./authSessions.js', () => ({
  findAuthSessionRecordByToken: vi.fn(async () => store.session)
}));

const db = {} as never;
function registration(overrides: Partial<DeviceRegistrationRequest> = {}): DeviceRegistrationRequest {
  return {
    deviceId: 'device-1', machineName: 'WORKSTATION', platform: 'windows',
    agentVersion: '1.2.124', deviceDisplayName: null, accountId: null, orgId: null,
    deviceCaptureConsentState: null, deviceCaptureConsentVersion: null,
    deviceCaptureConsentedAt: null, deviceCaptureTelemetryLevel: null,
    sessionToken: null, localProofToken: null,
    ...overrides
  } as DeviceRegistrationRequest;
}

describe('D1 device registration', () => {
  beforeEach(() => {
    store.profile = {
      deviceId: 'device-1', orgId: 'org-1', machineName: 'OLD', deviceDisplayName: 'Desk',
      platform: 'windows', agentVersion: '1.2.100', status: 'active',
      firstSeenAt: '2025-01-01T00:00:00.000Z', lastSeenAt: '2025-01-01T00:00:00.000Z',
      currentAccountId: 'account-1', revokedAt: null,
      createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2025-01-01T00:00:00.000Z'
    } as DeviceProfile;
    store.credential = null;
    store.session = null;
    vi.clearAllMocks();
  });

  it('validates the registration payload without requiring an account session', () => {
    expect(parseDeviceRegistrationRequest(registration())).not.toBeNull();
    expect(parseDeviceRegistrationRequest({ deviceId: 'x' })).toBeNull();
  });

  it('preserves existing link state and bootstraps a supported linked device once', async () => {
    const result = await registerDeviceOnD1({
      db, payload: registration(), sourceIp: '192.0.2.1', userAgent: 'agent-test'
    });
    expect(result.value.device.currentAccountId).toBe('account-1');
    expect(result.deviceSecret).toBe('one-time-secret');
    expect(store.issue).toHaveBeenCalledOnce();
    expect(store.audit).toHaveBeenCalledOnce();
  });

  it('does not issue a credential to an older agent', async () => {
    const result = await registerDeviceOnD1({
      db, payload: registration({ agentVersion: '1.2.123' }), sourceIp: null, userAgent: null
    });
    expect(result.deviceSecret).toBeNull();
    expect(store.issue).not.toHaveBeenCalled();
  });

  it('does not replace a credential during registration', async () => {
    store.credential = { secretHash: 'existing-hash', createdAtUtc: '2025-01-01T00:00:00.000Z' };
    const result = await registerDeviceOnD1({
      db, payload: registration(), sourceIp: null, userAgent: null
    });
    expect(result.deviceSecret).toBeNull();
    expect(store.issue).not.toHaveBeenCalled();
  });

  it('does not issue a credential to a revoked device', async () => {
    store.profile = { ...store.profile!, status: 'revoked' };
    const result = await registerDeviceOnD1({
      db, payload: registration(), sourceIp: null, userAgent: null
    });
    expect(result.deviceSecret).toBeNull();
    expect(store.issue).not.toHaveBeenCalled();
  });
});


describe('account session authentication', () => {
  beforeEach(() => {
    store.session = {
      account_id: 'account-1',
      user_id: 'person@example.com',
      session_type: 'access',
      revoked_at_utc: null,
      expires_at_utc: new Date(Date.now() + 60_000).toISOString()
    };
  });

  it('accepts a live access token and returns its account identity', async () => {
    await expect(authenticateAccountSession(db, 'access-token')).resolves.toEqual({
      accountId: 'account-1', userId: 'person@example.com'
    });
  });

  it('rejects refresh tokens as bearer sessions', async () => {
    store.session = { ...store.session!, session_type: 'refresh' };
    await expect(authenticateAccountSession(db, 'refresh-token')).resolves.toBeNull();
  });

  it('rejects revoked and expired access sessions', async () => {
    store.session = { ...store.session!, revoked_at_utc: new Date().toISOString() };
    await expect(authenticateAccountSession(db, 'revoked-token')).resolves.toBeNull();
    store.session = { ...store.session!, revoked_at_utc: null, expires_at_utc: '2020-01-01T00:00:00.000Z' };
    await expect(authenticateAccountSession(db, 'expired-token')).resolves.toBeNull();
    store.session = { ...store.session!, expires_at_utc: 'not-a-date' };
    await expect(authenticateAccountSession(db, 'malformed-expiry-token')).resolves.toBeNull();
  });
});
