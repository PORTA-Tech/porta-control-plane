import { scrypt } from 'scrypt-js';

const PASSWORD_ALGORITHM = 'scrypt-v1';
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fromHex(value: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Compatible with the existing Node scrypt-v1 representation:
 * 16-byte random salt (hex), colon, 64-byte scrypt key (hex).
 *
 * Node's scrypt defaults are N=16384, r=8, p=1; those parameters are explicit
 * here so existing production hashes can be verified without a password reset.
 */
export async function hashPasswordScryptV1(password: string): Promise<string> {
  if (!password) throw new Error('Password must not be empty.');
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await scrypt(
    new TextEncoder().encode(password),
    salt,
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    KEY_BYTES
  );
  return `${toHex(salt)}:${toHex(derived)}`;
}

export async function verifyPasswordScryptV1(passwordHash: string, password: string): Promise<boolean> {
  if (!password || typeof passwordHash !== 'string') return false;
  const parts = passwordHash.split(':');
  if (parts.length !== 2) return false;
  const salt = fromHex(parts[0] ?? '');
  const expected = fromHex(parts[1] ?? '');
  if (!salt || salt.length !== SALT_BYTES || !expected || expected.length !== KEY_BYTES) return false;

  const actual = await scrypt(
    new TextEncoder().encode(password),
    salt,
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    KEY_BYTES
  );
  if (actual.length !== expected.length) return false;

  // Compare every byte so the first differing position does not shorten work.
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= (actual[i] ?? 0) ^ (expected[i] ?? 0);
  return difference === 0;
}

export const PASSWORD_HASH_ALGORITHM = PASSWORD_ALGORITHM;
