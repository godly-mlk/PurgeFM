import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { cleanStr } from './credentials.js';

const scryptAsync = promisify(crypto.scrypt);
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  // Unique random salt prevents precomputed rainbow-table lookups and hides identical passwords.
  const derived = await scryptAsync(password, salt, 64);
  return `${salt}:${derived.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;

  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = await scryptAsync(password, salt, keyBuf.length);
  // Constant-time comparison avoids leaking hash prefix matches via response timing.
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function createUsersService(db) {
  return {
    async createUser({ username, displayName, password }) {
      const cleanUsername = (cleanStr(username) || '').toLowerCase();
      const cleanDisplayName = cleanStr(displayName) || cleanUsername;
      const rawPassword = typeof password === 'string' ? password : '';

      // Enforce non-empty credentials and length bounds before touching the database.
      if (
        !cleanUsername ||
        rawPassword.length < MIN_PASSWORD_LENGTH ||
        rawPassword.length > MAX_PASSWORD_LENGTH
      ) {
        const err = new Error(
          `username and password (${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} characters) are required`
        );
        err.statusCode = 400;
        throw err;
      }

      // Check explicitly so duplicate usernames return a clean conflict error instead of a raw DB error.
      const existing = await db.query(
        `SELECT id FROM users WHERE LOWER(username) = $1`,
        [cleanUsername]
      );
      if (existing.rows.length > 0) {
        const err = new Error('Username already exists');
        err.statusCode = 409;
        throw err;
      }

      const passwordHash = await hashPassword(rawPassword);

      try {
        // Keep polling toggle state in the UI rather than persisting a fixed initial DB flag.
        const { rows } = await db.query(
          `INSERT INTO users (username, display_name, password_hash)
           VALUES ($1, $2, $3)
           RETURNING id, username, display_name, created_at`,
          [cleanUsername, cleanDisplayName, passwordHash]
        );

        return {
          user: rows[0],
          // Surface key setup, duplicate-scrobble prevention, and free Pro-like normalization right at signup.
          notices: [
            'Disable native Spotify scrobbling to avoid duplicate scrobbles.',
            'Leave BYOK keys/sessions as null until configured; scrobbling stays paused until connected.',
            'Last.fm Pro-style normalization and overrides are available for free in this app.',
          ],
        };
      } catch (err) {
        if (err?.code === '23505') {
          const conflictErr = new Error('Username already exists');
          conflictErr.statusCode = 409;
          throw conflictErr;
        }
        throw err;
      }
    },

    // Return only safe account fields after login so session payloads stay minimal.
    async verifyCredentials({ username, password }) {
      const cleanUsername = (cleanStr(username) || '').toLowerCase();
      if (
        !cleanUsername ||
        typeof password !== 'string' ||
        !password ||
        password.length > MAX_PASSWORD_LENGTH
      ) {
        return null;
      }

      const { rows } = await db.query(
        `SELECT id, username, display_name, password_hash
         FROM users
         WHERE LOWER(username) = $1`,
        [cleanUsername]
      );

      const user = rows[0];
      if (!user) return null;

      const matched = await verifyPassword(password, user.password_hash);
      if (!matched) return null;

      return {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
      };
    },

    async getUserById(userId) {
      // Omit password_hash so credential hashes never leak into read responses or logs.
      const { rows } = await db.query(
        `SELECT id, username, display_name, created_at, updated_at
         FROM users
         WHERE id = $1`,
        [userId]
      );
      return rows[0] || null;
    },

    async updateUserById(userId, patch = {}) {
      const nextDisplayName = cleanStr(patch.displayName);

      // COALESCE keeps existing values intact when a PATCH payload omits a field.
      const { rows } = await db.query(
        `UPDATE users
         SET
           display_name = COALESCE($2, display_name),
           updated_at = NOW()
         WHERE id = $1
         RETURNING id, username, display_name, updated_at`,
        [userId, nextDisplayName]
      );

      return rows[0] || null;
    },

    async deleteUserById(userId) {
      // Scope deletion strictly to userId so a user can only remove their own account.
      const { rows } = await db.query(
        `DELETE FROM users
         WHERE id = $1
         RETURNING id`,
        [userId]
      );
      return rows[0] || null;
    },
  };
}