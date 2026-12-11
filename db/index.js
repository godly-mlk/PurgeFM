import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

let pool = null;

// Enables SSL for remote databases (such as Neon) while disabling it for local hosts.
function shouldUseSsl(connectionString) {
  return !(
    connectionString.includes('localhost') || connectionString.includes('127.0.0.1')
  );
}

if (process.env.DATABASE_URL) {
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: shouldUseSsl(process.env.DATABASE_URL)
      ? { rejectUnauthorized: false }
      : false,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  // Prevent idle client disconnects from crashing the Node.js process.
  pool.on('error', (err) => {
    console.error('[ERROR] Unexpected PostgreSQL pool error:', err.message);
  });
}

export function isDbEnabled() {
  return Boolean(pool);
}

export async function query(text, params = []) {
  if (!pool) {
    throw new Error('PostgreSQL pool is not initialized (missing DATABASE_URL).');
  }
  return pool.query(text, params);
}

export async function closeDatabase() {
  if (!pool) return;
  try {
    await pool.end();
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