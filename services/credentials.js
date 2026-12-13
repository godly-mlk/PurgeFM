export function createCredentialsService(db) {
  async function getByUserId(userId) {
    // Return null when no row exists yet so callers can distinguish unconfigured users from DB errors.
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

  async function getConnectedUserIds() {
    const { rows } = await db.query(
      `SELECT user_id
       FROM credentials
       WHERE spotify_refresh_token IS NOT NULL
         AND spotify_refresh_token <> ''`
    );
    return rows.map((r) => r.user_id);
  }

  async function upsertByokConfig(userId, config = {}) {
    const spotifyClientId =
      typeof config.spotifyClientId === 'string'
        ? config.spotifyClientId.trim() || null
        : typeof config.spotify_client_id === 'string'
          ? config.spotify_client_id.trim() || null
          : null;
    const spotifyClientSecret =
      typeof config.spotifyClientSecret === 'string'
        ? config.spotifyClientSecret.trim() || null
        : typeof config.spotify_client_secret === 'string'
          ? config.spotify_client_secret.trim() || null
          : null;
    const lastfmApiKey =
      typeof config.lastfmApiKey === 'string'
        ? config.lastfmApiKey.trim() || null
        : typeof config.lastfm_api_key === 'string'
          ? config.lastfm_api_key.trim() || null
          : null;
    const lastfmSharedSecret =
      typeof config.lastfmSharedSecret === 'string'
        ? config.lastfmSharedSecret.trim() || null
        : typeof config.lastfm_shared_secret === 'string'
          ? config.lastfm_shared_secret.trim() || null
          : null;

    // Preserve existing values when a field is omitted so partial settings updates do not wipe keys.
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

  async function saveSpotifyTokens(userId, tokens = {}) {
    const accessToken = tokens.access_token || null;
    // Keep the previous refresh token if Spotify omits refresh_token during a token exchange or refresh.
    const refreshToken = tokens.refresh_token || null;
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

  async function saveLastFmSession(userId, session = {}) {
    const sessionKey = session.key || null;
    const username = session.name || null;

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