import type { D1Database } from './sentReports.js';
import { deviceSecretMatches, getDeviceCredential } from './deviceCredentials.js';
import { getDeviceProfile } from './devices.js';

export type DeviceAuthMode = 'log' | 'enforce';

export interface DeviceIdentity {
  authenticatedDeviceId?: string;
  deviceAuthenticated: boolean;
}

export interface DeviceAuthEnvironment {
  PORTA_DEVICE_AUTH_MODE?: string;
}

export function getDeviceAuthMode(env: DeviceAuthEnvironment): DeviceAuthMode {
  return env.PORTA_DEVICE_AUTH_MODE === 'enforce' ? 'enforce' : 'log';
}

function readHeader(request: Request, name: string): string | null {
  const value = request.headers.get(name);
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Mirrors the existing Express middleware's non-blocking identity attachment.
 * A missing or invalid credential is recorded as unauthenticated; enforcement is
 * deliberately a separate decision so rollout can remain in log mode.
 */
export async function attachDeviceIdentity(
  db: D1Database,
  request: Request
): Promise<DeviceIdentity> {
  const deviceId = readHeader(request, 'x-porta-device-id');
  const secret = readHeader(request, 'x-porta-device-secret');
  if (!deviceId || !secret) return { deviceAuthenticated: false };

  const credential = await getDeviceCredential(db, deviceId);
  if (!credential || !(await deviceSecretMatches(secret, credential.secretHash))) {
    return { deviceAuthenticated: false };
  }
  return { authenticatedDeviceId: deviceId, deviceAuthenticated: true };
}

export type DeviceAuthDecision =
  | { allowed: true; identity: DeviceIdentity }
  | {
      allowed: false;
      identity: DeviceIdentity;
      status: 401;
      body: {
        error: 'unauthorized';
        error_code: 'DEVICE_CREDENTIAL_REQUIRED';
        message: string;
      };
    };

export async function requireDeviceAuth(
  db: D1Database,
  request: Request,
  env: DeviceAuthEnvironment
): Promise<DeviceAuthDecision> {
  const identity = await attachDeviceIdentity(db, request);
  if (identity.deviceAuthenticated || getDeviceAuthMode(env) === 'log') {
    return { allowed: true, identity };
  }
  return {
    allowed: false,
    identity,
    status: 401,
    body: {
      error: 'unauthorized',
      error_code: 'DEVICE_CREDENTIAL_REQUIRED',
      message: 'This endpoint requires a device credential.'
    }
  };
}

export interface DeviceAccountAccessDecision {
  allowed: boolean;
  reason?: 'no_device_credential' | 'device_not_found' | 'device_not_linked_to_account';
  enforcing: boolean;
}

export async function allowDeviceAccountAccess(
  db: D1Database,
  identity: DeviceIdentity,
  accountId: string,
  env: DeviceAuthEnvironment
): Promise<DeviceAccountAccessDecision> {
  const enforcing = getDeviceAuthMode(env) === 'enforce';
  if (!identity.deviceAuthenticated || !identity.authenticatedDeviceId) {
    return { allowed: !enforcing, reason: 'no_device_credential', enforcing };
  }

  const device = await getDeviceProfile(db, identity.authenticatedDeviceId);
  if (!device) return { allowed: !enforcing, reason: 'device_not_found', enforcing };
  if (device.currentAccountId !== accountId) {
    return { allowed: !enforcing, reason: 'device_not_linked_to_account', enforcing };
  }
  return { allowed: true, enforcing };
}
