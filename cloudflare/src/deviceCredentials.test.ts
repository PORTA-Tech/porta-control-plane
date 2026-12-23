import { describe, expect, it, vi } from 'vitest';
import {
  deviceSecretMatches,
  generateDeviceSecret,
  hashDeviceSecret
} from './deviceCredentials.js';

describe('D1 device credential cryptography', () => {
  it('generates a 256-bit base64url secret', () => {
    const secret = generateDeviceSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('hashes secrets with SHA-256 and verifies without exposing plaintext', async () => {
    const secret = 'device-secret-value';
    const hash = await hashDeviceSecret(secret);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toContain(secret);
    expect(await deviceSecretMatches(secret, hash)).toBe(true);
    expect(await deviceSecretMatches('wrong-secret', hash)).toBe(false);
  });

  it('rejects malformed stored hashes', async () => {
    expect(await deviceSecretMatches('anything', 'not-a-sha256-hash')).toBe(false);
  });
});
