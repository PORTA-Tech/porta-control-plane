import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'node:crypto';

const PASSWORD_ALGORITHM = 'scrypt-v1';
const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCRYPT_OPTIONS = { N: 16_384, r: 8, p: 1 };
function deriveScryptKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    nodeScrypt(password, salt, KEY_BYTES, SCRYPT_OPTIONS, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/**
 * Compatible with the existing Node scrypt-v1 representation:
 * 16-byte random salt (hex), colon, 64-byte scrypt key (hex).
 *
 * Cloudflare Workers' native node:crypto implementation supports scrypt.
 * Explicit cost parameters keep the stored format compatible with production.
 */
export async function hashPasswordScryptV1(password: string): Promise<string> {
  if (!password) throw new Error('Password must not be empty.');
  const salt = randomBytes(SALT_BYTES);
  const derived = await deriveScryptKey(password, salt);
  return `${salt.toString('hex')}:${derived.toString('hex')}`;
}

export async function verifyPasswordScryptV1(passwordHash: string, password: string): Promise<boolean> {
  if (!password || typeof passwordHash !== 'string') return false;
  const parts = passwordHash.split(':');
  if (parts.length !== 2) return false;
  const saltHex = parts[0] ?? '';
  const derivedHex = parts[1] ?? '';
  if (!/^[0-9a-f]{32}$/i.test(saltHex) || !/^[0-9a-f]{128}$/i.test(derivedHex)) return false;

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(derivedHex, 'hex');
  const actual = await scryptAsync(password, salt, KEY_BYTES, SCRYPT_OPTIONS) as Buffer;
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export const PASSWORD_HASH_ALGORITHM = PASSWORD_ALGORITHM;
