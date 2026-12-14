import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

let pool = null;

function parsePoolMax(rawValue) {
  const parsed = Number(rawValue);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 5;
}

// Use SSL for remote hosts such as Neon while keeping local connections plain.
function shouldUseSsl(connectionString) {
  try {
    const { hostname } = new URL(connectionString);
    return !['localhost', '127.0.0.1', '::1'].includes(hostname);
  } catch {
    return !(
      connectionString.includes('localhost') ||
      connectionString.includes('127.0.0.1') ||
      connectionString.includes('::1')
    );
  }
}

if (process.env.DATABASE_URL) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: shouldUseSsl(process.env.DATABASE_URL)
      ? { rejectUnauthorized: false }
      : false,
    max: parsePoolMax(process.env.PG_POOL_MAX),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  // Prevent idle client disconnects from crashing the Node process.
  pool.on('error', (err) => {
    console.error('[ERROR] Unexpected PostgreSQL pool error:', err.message);
  });
}

export function isDbEnabled() {
  return Boolean(pool);
}

export async function query(text, params = []) {
  // Throw explicitly so missing DB configuration is never masked as an empty result set.
  if (!pool) {
    throw new Error('PostgreSQL pool is not initialized (missing DATABASE_URL).');
  }
  return pool.query(text, params);
}

// Expose a query/status interface so service factories like createUsersService(db) stay decoupled from pool lifecycle.
export const db = {
  query,
  isEnabled: isDbEnabled,
  get pool() {
    return pool;
  },
};

export async function closeDatabase() {
  if (!pool) return;
  const activePool = pool;
  pool = null;
  try {
    await activePool.end();
    console.log('[INFO] PostgreSQL pool closed cleanly.');
  } catch (err) {
    console.warn('[WARN] Error closing PostgreSQL pool:', err.message);
  }
}

export async function initDatabase() {
  if (!pool) {
    console.warn('[WARN] DATABASE_URL is not set. Running in fallback memory/file mode.');
    return false;
  }

  try {
    // Create users first so foreign keys from credentials or user-scoped records always have a valid parent row.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(100) NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    // Store per-user BYOK keys, OAuth tokens, and Last.fm sessions so multi-user polling stays isolated.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS credentials (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        spotify_client_id TEXT,
        spotify_client_secret TEXT,
        spotify_access_token TEXT,
        spotify_refresh_token TEXT,
        spotify_expires_at TIMESTAMPTZ,
        lastfm_api_key TEXT,
        lastfm_shared_secret TEXT,
        lastfm_session_key TEXT,
        lastfm_username TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS overrides (
        id TEXT PRIMARY KEY,
        user_id VARCHAR(100) NOT NULL DEFAULT 'default',
        match_title TEXT NOT NULL DEFAULT '',
        match_artist TEXT NOT NULL DEFAULT '',
        target_title TEXT NOT NULL DEFAULT '',
        target_artist TEXT NOT NULL DEFAULT '',
        target_album TEXT NOT NULL DEFAULT '',
        target_album_artist TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ
      )
    `);

    await pool.query(
      `ALTER TABLE overrides ADD COLUMN IF NOT EXISTS target_album TEXT NOT NULL DEFAULT ''`
    );
    await pool.query(
      `ALTER TABLE overrides ADD COLUMN IF NOT EXISTS target_album_artist TEXT NOT NULL DEFAULT ''`
    );

    await pool.query(`
      CREATE TABLE IF NOT EXISTS scrobbles (
        id SERIAL PRIMARY KEY,
        user_id VARCHAR(100) NOT NULL DEFAULT 'default',
        track_id VARCHAR(100),
        original_title TEXT NOT NULL,
        normalized_title TEXT NOT NULL,
        original_artist TEXT NOT NULL DEFAULT '',
        artist TEXT NOT NULL,
        album TEXT NOT NULL DEFAULT '',
        album_art TEXT,
        scrobbled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_overrides_user_created ON overrides (user_id, created_at DESC)`
    );
    await pool.query(
      `CREATE INDEX IF NOT EXISTS idx_scrobbles_user_scrobbled_at ON scrobbles (user_id, scrobbled_at DESC)`
    );

    console.log('[INFO] PostgreSQL connected and tables verified.');
    return true;
  } catch (err) {
    console.error('[ERROR] Failed to initialize PostgreSQL:', err.message);
    return false;
  }
}