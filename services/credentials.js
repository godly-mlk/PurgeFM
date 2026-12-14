/**
 * Trims a string value and converts empty/non-string values to null.
 * @param {unknown} val
 * @returns {string|null}
 */
export const cleanStr = (val) => {
  val = typeof val === 'string' ? val.trim() || null : null;
  return val;
};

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
    return rows[0] || null;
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
   * @param {string|number} userId
   * @param {Object} [config]
   * @returns {Promise<Object>}
   */
  async function upsertByokConfig(userId, config = {}) {
    const spotifyClientId = cleanStr(config.spotifyClientId ?? config.spotify_client_id);
    const spotifyClientSecret = cleanStr(config.spotifyClientSecret ?? config.spotify_client_secret);
    const lastfmApiKey = cleanStr(config.lastfmApiKey ?? config.lastfm_api_key);
    const lastfmSharedSecret = cleanStr(config.lastfmSharedSecret ?? config.lastfm_shared_secret);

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
         spotify_client_id = COALESCE($2, credentials.spotify_client_id),
         spotify_client_secret = COALESCE($3, credentials.spotify_client_secret),
         lastfm_api_key = COALESCE($4, credentials.lastfm_api_key),
         lastfm_shared_secret = COALESCE($5, credentials.lastfm_shared_secret),
         updated_at = NOW()
       RETURNING
         user_id,
         spotify_client_id,
         lastfm_api_key,
         lastfm_username,
         updated_at`,
      [userId, spotifyClientId, spotifyClientSecret, lastfmApiKey, lastfmSharedSecret]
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
    const accessToken = cleanStr(tokens.access_token);
    const refreshToken = cleanStr(tokens.refresh_token);
    const expiresInSec = Number(tokens.expires_in || 3600);
    const expiresAt = accessToken
      ? new Date(Date.now() + Math.max(expiresInSec, 0) * 1000).toISOString()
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
    const sessionKey = cleanStr(session.key);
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

  return {
    getByUserId,
    getConnectedUserIds,
    upsertByokConfig,
    upsertByUserId: upsertByokConfig,
    saveSpotifyTokens,
    saveLastFmSession,
  };
}

export default createCredentialsService;