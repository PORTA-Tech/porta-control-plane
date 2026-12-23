import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceProfile, DeviceRegistrationRequest } from '@porta/api-contracts';
import { parseDeviceRegistrationRequest, registerDeviceOnD1 } from './deviceIdentity.js';

const store = vi.hoisted(() => ({
  profile: null as DeviceProfile | null,
  credential: null as { secretHash: string; createdAtUtc: string } | null,
  upsert: vi.fn(async (_db: unknown, profile: DeviceProfile) => { store.profile = profile; }),
  issue: vi.fn(async () => ({ secret: 'one-time-secret', record: { secretHash: 'hash', createdAtUtc: '2026-01-01T00:00:00.000Z' } })),
  audit: vi.fn(async () => {}),
  getCredential: vi.fn(async () => store.credential),
  getProfile: vi.fn(async () => store.profile)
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
