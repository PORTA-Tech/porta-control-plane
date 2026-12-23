import type { DeviceProfile, DeviceRegistrationRequest } from '@porta/api-contracts';
import { getDeviceCredential, issueDeviceSecret, recordDeviceCredentialIssuance } from './deviceCredentials.js';
import { getDeviceProfile, upsertDeviceProfile } from './devices.js';
import type { D1Database } from './sentReports.js';

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function optionalString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}
function optionalConsent(value: unknown): boolean {
  return value === undefined || value === null || value === 'accepted' || value === 'declined' || value === 'revoked';
}
function optionalTelemetry(value: unknown): boolean {
  return value === undefined || value === null || value === 'essential' || value === 'enhanced';
}

export function parseDeviceRegistrationRequest(body: unknown): (DeviceRegistrationRequest & { supportsCredentialStorage?: boolean }) | null {
  if (!body || typeof body !== 'object') return null;
  const p = body as Record<string, unknown>;
  if (!nonEmpty(p.deviceId) || !nonEmpty(p.machineName) || !nonEmpty(p.platform) ||
      !nonEmpty(p.agentVersion) || !optionalString(p.deviceDisplayName) ||
      !optionalString(p.accountId) || !optionalString(p.orgId) ||
      !optionalConsent(p.deviceCaptureConsentState) ||
      !optionalString(p.deviceCaptureConsentVersion) || !optionalString(p.deviceCaptureConsentedAt) ||
      !optionalTelemetry(p.deviceCaptureTelemetryLevel) || !optionalString(p.sessionToken) ||
      !optionalString(p.localProofToken)) return null;
  return {
    deviceId: p.deviceId.trim(),
    machineName: p.machineName.trim(),
    deviceDisplayName: p.deviceDisplayName?.trim() ?? null,
    platform: p.platform.trim(),
    agentVersion: p.agentVersion.trim(),
    accountId: p.accountId?.trim() ?? null,
    orgId: p.orgId?.trim() ?? null,
    deviceCaptureConsentState: p.deviceCaptureConsentState ?? null,
    deviceCaptureConsentVersion: p.deviceCaptureConsentVersion?.trim() ?? null,
    deviceCaptureConsentedAt: p.deviceCaptureConsentedAt?.trim() ?? null,
    deviceCaptureTelemetryLevel: p.deviceCaptureTelemetryLevel ?? null,
    sessionToken: p.sessionToken?.trim() ?? null,
    localProofToken: p.localProofToken?.trim() ?? null,
    ...(p.supportsCredentialStorage === true ? { supportsCredentialStorage: true } : {})
  } as DeviceRegistrationRequest & { supportsCredentialStorage?: boolean };
}

const CREDENTIAL_STORAGE_MIN_AGENT = { major: 1, minor: 2, patch: 124 };
function canStoreIssuedCredential(payload: DeviceRegistrationRequest & { supportsCredentialStorage?: boolean }): boolean {
  if (payload.supportsCredentialStorage === true) return true;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(payload.agentVersion.trim());
  if (!match) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (major !== CREDENTIAL_STORAGE_MIN_AGENT.major) return major > CREDENTIAL_STORAGE_MIN_AGENT.major;
  if (minor !== CREDENTIAL_STORAGE_MIN_AGENT.minor) return minor > CREDENTIAL_STORAGE_MIN_AGENT.minor;
  return patch >= CREDENTIAL_STORAGE_MIN_AGENT.patch;
}

export async function registerDeviceOnD1(input: {
  db: D1Database;
  payload: DeviceRegistrationRequest & { supportsCredentialStorage?: boolean };
  sourceIp: string | null;
  userAgent: string | null;
}): Promise<{ value: { ok: true; linkState: 'linked' | 'unlinked'; device: DeviceProfile }; deviceSecret: string | null }> {
  const { db, payload } = input;
  const existing = await getDeviceProfile(db, payload.deviceId);
  const timestamp = new Date().toISOString();
  const profile: DeviceProfile = {
    deviceId: payload.deviceId,
    orgId: existing?.orgId ?? null,
    machineName: payload.machineName,
    deviceDisplayName: payload.deviceDisplayName ?? existing?.deviceDisplayName ?? payload.machineName,
    platform: payload.platform,
    agentVersion: payload.agentVersion,
    status: existing?.status ?? 'active',
    firstSeenAt: existing?.firstSeenAt ?? timestamp,
    lastSeenAt: timestamp,
    currentAccountId: existing?.currentAccountId ?? null,
    revokedAt: existing?.revokedAt ?? null,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp
  };
  await upsertDeviceProfile(db, profile);

  let deviceSecret: string | null = null;
  // Registration is intentionally unauthenticated: the Windows service registers at boot
  // before a user signs in. Only already-linked, non-revoked devices on credential-capable
  // agent versions receive a one-time secret, and an existing credential is never replaced.
  if (canStoreIssuedCredential(payload) && profile.currentAccountId && profile.status !== 'revoked') {
    const existingCredential = await getDeviceCredential(db, profile.deviceId);
    if (!existingCredential) {
      const issued = await issueDeviceSecret(db, profile.deviceId);
      deviceSecret = issued.secret;
      await recordDeviceCredentialIssuance(db, {
        issuanceId: crypto.randomUUID(),
        deviceId: profile.deviceId,
        accountId: profile.currentAccountId,
        issuedAtUtc: issued.record.createdAtUtc,
        source: 'register-bootstrap',
        sourceIp: input.sourceIp,
        userAgent: input.userAgent,
        replacedExisting: false
      });
    }
  }
  return {
    value: { ok: true, linkState: profile.currentAccountId && profile.status === 'active' ? 'linked' : 'unlinked', device: profile },
    deviceSecret
  };
}
