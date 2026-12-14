import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const ENC_PREFIX = 'enc:v1:';

let cachedKey = null;

function resolveEncryptionKey() {
  if (cachedKey) return cachedKey;

  const rawKey =
    (typeof process.env.ENCRYPTION_KEY === 'string' && process.env.ENCRYPTION_KEY.trim()) ||
    (typeof process.env.SESSION_SECRET === 'string' && process.env.SESSION_SECRET.trim()) ||
    '';

  if (!rawKey) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('ENCRYPTION_KEY or SESSION_SECRET must be set in production.');
    }
    cachedKey = crypto.createHash('sha256').update('purgefm-local-dev-key').digest();
    return cachedKey;
  }

  // Normalize any string/hex/base64 key into a fixed 32-byte AES-256 key.
  cachedKey = crypto.createHash('sha256').update(rawKey, 'utf8').digest();
  return cachedKey;
}

/**
 * Encrypts a string using AES-256-GCM. Returns null/empty as-is.
 * @param {string|null|undefined} plaintext
 * @returns {string|null}
 */
export function encryptSecret(plaintext) {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    return plaintext ?? null;
  }
  if (plaintext.startsWith(ENC_PREFIX)) {
    return plaintext;
  }

  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts an AES-256-GCM encrypted string. Falls back gracefully for legacy plaintext values.
 * @param {string|null|undefined} payload
 * @returns {string|null}
 */
export function decryptSecret(payload) {
  if (typeof payload !== 'string' || payload.length === 0) {
    return payload ?? null;
  }
  if (!payload.startsWith(ENC_PREFIX)) {
    return payload;
  }

  const parts = payload.slice(ENC_PREFIX.length).split(':');
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    throw new Error('Malformed encrypted payload format.');
  }

  const [ivB64, tagB64, dataB64] = parts;
  const key = resolveEncryptionKey();
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const encrypted = Buffer.from(dataB64, 'base64');

  if (iv.length !== IV_LENGTH) {
    throw new Error('Invalid IV length in encrypted payload.');
  }
  if (authTag.length !== AUTH_TAG_LENGTH) {
    throw new Error('Invalid authentication tag length in encrypted payload.');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}