import { describe, expect, it } from 'vitest';
import {
  hashPasswordScryptV1,
  verifyPasswordScryptV1,
  PASSWORD_HASH_ALGORITHM
} from './passwords.js';

const NODE_SCRYPT_V1_VECTOR =
  '000102030405060708090a0b0c0d0e0f:d4d01a3a33439d8b510205657a704b5da3508637be41117ccc62e326cf72dae6ec5723ad2e3cc3248e964fcb0af89e9f8282e218fd9768116684db1a227bc4c8';

describe('Workers scrypt-v1 password compatibility', () => {
  it('verifies a fixed Node-compatible scrypt-v1 vector', async () => {
    expect(PASSWORD_HASH_ALGORITHM).toBe('scrypt-v1');
    await expect(verifyPasswordScryptV1(NODE_SCRYPT_V1_VECTOR, 'Reporta-Password-2026')).resolves.toBe(true);
    await expect(verifyPasswordScryptV1(NODE_SCRYPT_V1_VECTOR, 'wrong-password')).resolves.toBe(false);
  });

  it('creates hashes in the existing salt:key hex format', async () => {
    const hash = await hashPasswordScryptV1('Reporta-Password-2026');
    expect(hash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    await expect(verifyPasswordScryptV1(hash, 'Reporta-Password-2026')).resolves.toBe(true);
    await expect(verifyPasswordScryptV1(hash, 'incorrect')).resolves.toBe(false);
  });

  it.each(['', 'bad', 'aa:bb', '0'.repeat(32), 'z'.repeat(32) + ':' + '0'.repeat(128)])(
    'rejects malformed hash %s',
    async (hash) => {
      await expect(verifyPasswordScryptV1(hash, 'anything')).resolves.toBe(false);
    }
  );
});
