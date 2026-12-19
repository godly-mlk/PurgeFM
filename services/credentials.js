import { encryptSecret, decryptSecret } from './crypto.js';

/**
 * Trims a string value and converts empty/non-string values to null.
 * @param {unknown} val
 * @returns {string|null}
 */
export const cleanStr = (val) => {
  val = typeof val === 'string' ? val.trim() || null : null;
  return val;
};

function safeDecrypt(val, fieldName) {
  if (!val) return val;
  try {
    return decryptSecret(val);
  } catch (err) {
    console.error(`[ERROR] Failed to decrypt ${fieldName}:`, err.message);
    return null;
  }
}

function decryptCredentialRow(row) {
  if (!row) return null;
  return {
    ...row,
    spotify_client_secret: safeDecrypt(row.spotify_client_secret, 'spotify_client_secret'),
    spotify_access_token: safeDecrypt(row.spotify_access_token, 'spotify_access_token'),
    spotify_refresh_token: safeDecrypt(row.spotify_refresh_token, 'spotify_refresh_token'),
    lastfm_shared_secret: safeDecrypt(row.lastfm_shared_secret, 'lastfm_shared_secret'),
    lastfm_session_key: safeDecrypt(row.lastfm_session_key, 'lastfm_session_key'),
  };
}

/**
 * Creates a repository for per-user BYOK API keys and OAuth tokens.
 * @param {{ query: Function }} db
 */
export function createCredentialsService(db) {
  /**
   * Fetches stored Spotify & Last.fm credentials for a given user.
   * @param {string|number} userId
   * @returns {Promise<Object|null>}
   */
  async function getByUserId(userId) {
    const { rows } = await db.query(
      `SELECT
         user_id,
         spotify_client_id,
         spotify_client_secret,
         spotify_access_token,
         spotify_refresh_token,
         spotify_expires_at,
         lastfm_api_key,
         lastfm_shared_secret,
         lastfm_session_key,
         lastfm_username,
         updated_at
       FROM credentials
       WHERE user_id = $1`,
      [userId]
    );
    return decryptCredentialRow(rows[0]);
  }

  /**
   * Lists all user IDs that have an active Spotify refresh token.
   * @returns {Promise<Array<string|number>>}
   */
  async function getConnectedUserIds() {
    const { rows } = await db.query(
      `SELECT user_id
       FROM credentials
       WHERE spotify_refresh_token IS NOT NULL
         AND spotify_refresh_token <> ''`
    );
    return rows.map((r) => r.user_id);
  }

  /**
   * Inserts or partially updates BYOK client credentials while preserving existing secrets when omitted.
   * Clears stale OAuth tokens if the corresponding app Client ID or API Key changes.
   * @param {string|number} userId
   * @param {Object} [config]
   * @returns {Promise<Object>}
   */
 async function upsertByokConfig(userId, config = {}) {
    const hasSpotifyIdField =
      Object.prototype.hasOwnProperty.call(config, 'spotifyClientId') ||
      Object.prototype.hasOwnProperty.call(config, 'spotify_client_id');
    const hasSpotifySecretField =
      Object.prototype.hasOwnProperty.call(config, 'spotifyClientSecret') ||
      Object.prototype.hasOwnProperty.call(config, 'spotify_client_secret');
    const hasLastfmKeyField =
      Object.prototype.hasOwnProperty.call(config, 'lastfmApiKey') ||
      Object.prototype.hasOwnProperty.call(config, 'lastfm_api_key');

    const spotifyClientId = cleanStr(config.spotifyClientId ?? config.spotify_client_id);
    const rawSpotifyClientSecret = cleanStr(
      config.spotifyClientSecret ?? config.spotify_client_secret
    );
    const lastfmApiKey = cleanStr(config.lastfmApiKey ?? config.lastfm_api_key);
    const rawLastfmSharedSecret = cleanStr(
      config.lastfmSharedSecret ?? config.lastfm_shared_secret
    );

    // spotifyClientId가 없으면 시크릿도 무조건 null 처리 (잘못된 시크릿 혼자 남는 것 방지)
    const spotifyClientSecret =
      hasSpotifyIdField && !spotifyClientId
        ? null
        : encryptSecret(rawSpotifyClientSecret);
    const lastfmSharedSecret = encryptSecret(rawLastfmSharedSecret);

    const { rows } = await db.query(
      `INSERT INTO credentials (
         user_id,
         spotify_client_id,
         spotify_client_secret,
         lastfm_api_key,
         lastfm_shared_secret
       )
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET
         spotify_client_id = CASE WHEN $6::boolean THEN $2 ELSE credentials.spotify_client_id END,
         spotify_client_secret = CASE
           WHEN $6::boolean AND $2 IS NULL THEN NULL
           WHEN $8::boolean THEN $3
           ELSE credentials.spotify_client_secret
         END,
         spotify_access_token = CASE
           WHEN $6::boolean AND credentials.spotify_client_id IS DISTINCT FROM $2 THEN NULL
           ELSE credentials.spotify_access_token
         END,
         spotify_refresh_token = CASE
           WHEN $6::boolean AND credentials.spotify_client_id IS DISTINCT FROM $2 THEN NULL
           ELSE credentials.spotify_refresh_token
         END,
         spotify_expires_at = CASE
           WHEN $6::boolean AND credentials.spotify_client_id IS DISTINCT FROM $2 THEN NULL
           ELSE credentials.spotify_expires_at
         END,
         lastfm_api_key = CASE WHEN $7::boolean THEN $4 ELSE credentials.lastfm_api_key END,
         lastfm_shared_secret = COALESCE($5, credentials.lastfm_shared_secret),
         lastfm_session_key = CASE
           WHEN $7::boolean AND credentials.lastfm_api_key IS DISTINCT FROM $4 THEN NULL
           ELSE credentials.lastfm_session_key
         END,
         lastfm_username = CASE
           WHEN $7::boolean AND credentials.lastfm_api_key IS DISTINCT FROM $4 THEN NULL
           ELSE credentials.lastfm_username
         END,
         updated_at = NOW()
       RETURNING
         user_id,
         spotify_client_id,
         lastfm_api_key,
         lastfm_username,
         updated_at`,
      [
        userId,
        spotifyClientId,
        spotifyClientSecret,
        lastfmApiKey,
        lastfmSharedSecret,
        hasSpotifyIdField,
        hasLastfmKeyField,
        hasSpotifySecretField,
      ]
    );
    return rows[0];
  }

  /**
   * Persists Spotify OAuth access/refresh tokens and expiration timestamp.
   * @param {string|number} userId
   * @param {{ access_token?: string, refresh_token?: string, expires_in?: number }} [tokens]
   * @returns {Promise<Object>}
   */
  async function saveSpotifyTokens(userId, tokens = {}) {
    const rawAccessToken = cleanStr(tokens.access_token);
    const rawRefreshToken = cleanStr(tokens.refresh_token);
    const accessToken = encryptSecret(rawAccessToken);
    const refreshToken = encryptSecret(rawRefreshToken);

    const parsedExpiresIn = Number(tokens.expires_in);
    const expiresInSec = Number.isFinite(parsedExpiresIn) && parsedExpiresIn > 0 ? parsedExpiresIn : 3600;
    const bufferedSec = Math.max(expiresInSec - 30, 0);
    const expiresAt = rawAccessToken
      ? new Date(Date.now() + bufferedSec * 1000).toISOString()
      : null;

    const { rows } = await db.query(
      `INSERT INTO credentials (
         user_id,
         spotify_access_token,
         spotify_refresh_token,
         spotify_expires_at
       )
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET
         spotify_access_token = COALESCE($2, credentials.spotify_access_token),
         spotify_refresh_token = COALESCE($3, credentials.spotify_refresh_token),
         spotify_expires_at = COALESCE($4, credentials.spotify_expires_at),
         updated_at = NOW()
       RETURNING user_id, spotify_expires_at, updated_at`,
      [userId, accessToken, refreshToken, expiresAt]
    );
    return rows[0];
  }

  /**
   * Persists Last.fm session key and username after Web Auth callback.
   * @param {string|number} userId
   * @param {{ key?: string, name?: string }} [session]
   * @returns {Promise<Object>}
   */
  async function saveLastFmSession(userId, session = {}) {
    const rawSessionKey = cleanStr(session.key);
    const sessionKey = encryptSecret(rawSessionKey);
    const username = cleanStr(session.name);

    const { rows } = await db.query(
      `INSERT INTO credentials (
         user_id,
         lastfm_session_key,
         lastfm_username
       )
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET
         lastfm_session_key = COALESCE($2, credentials.lastfm_session_key),
         lastfm_username = COALESCE($3, credentials.lastfm_username),
         updated_at = NOW()
       RETURNING user_id, lastfm_username, updated_at`,
      [userId, sessionKey, username]
    );
    return rows[0];
  }

  /**
   * Clears stored Spotify OAuth tokens for a user while keeping their BYOK app keys.
   * @param {string|number} userId
   */
  async function disconnectSpotify(userId) {
    await db.query(
      `UPDATE credentials
       SET spotify_access_token = NULL,
           spotify_refresh_token = NULL,
           spotify_expires_at = NULL,
           updated_at = NOW()
       WHERE user_id = $1`,
      [userId]
    );
  }

  /**
   * Clears stored Last.fm session credentials for a user while keeping their BYOK API keys.
   * @param {string|number} userId
   */
  async function disconnectLastFm(userId) {
    await db.query(
      `UPDATE credentials
       SET lastfm_session_key = NULL,
           lastfm_username = NULL,
           updated_at = NOW()
       WHERE user_id = $1`,
      [userId]
    );
  }

  return {
    getByUserId,
    getConnectedUserIds,
    upsertByokConfig,
    upsertByUserId: upsertByokConfig,
    saveSpotifyTokens,
    saveLastFmSession,
    disconnectSpotify,
    disconnectLastFm,
  };
}

export default createCredentialsService;