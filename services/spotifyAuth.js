import { cleanStr } from './credentials.js';

export const REQUEST_TIMEOUT_MS = 8000;
const TOKEN_REFRESH_BUFFER_MS = 30000;

const inFlightUserTokenMap = new Map();

let cachedClientAccessToken = null;
let cachedClientTokenExpiresAtMs = 0;
let inFlightClientTokenPromise = null;

/**
 * Resolves Spotify client ID and secret from per-user BYOK credentials or env fallback.
 * @param {Object} [creds]
 * @returns {{ clientId: string, clientSecret: string }}
 */
function resolveSpotifyClientPair(creds = {}) {
  const clientId = cleanStr(creds.spotify_client_id) || cleanStr(process.env.SPOTIFY_CLIENT_ID);
  const clientSecret =
    cleanStr(creds.spotify_client_secret) || cleanStr(process.env.SPOTIFY_CLIENT_SECRET);

  if (!clientId || !clientSecret) {
    throw new Error('Spotify client ID or client secret is missing.');
  }
  return { clientId, clientSecret };
}

/**
 * Resolves Spotify client ID only (used when building the authorization redirect URL).
 * @param {Object} [creds]
 * @returns {string}
 */
function resolveSpotifyClientId(creds = {}) {
  const clientId = cleanStr(creds.spotify_client_id) || cleanStr(process.env.SPOTIFY_CLIENT_ID);
  if (!clientId) {
    throw new Error('Spotify client ID is missing.');
  }
  return clientId;
}

/**
 * Builds the Base64 Basic authorization header for Spotify token endpoints.
 * @param {Object} [creds]
 * @returns {string}
 */
function getBasicAuthHeader(creds = {}) {
  const { clientId, clientSecret } = resolveSpotifyClientPair(creds);
  return Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
}

/**
 * Posts a form-encoded body to the Spotify token endpoint.
 * @param {Object} body - Token grant parameters
 * @param {Object} [creds] - Per-user BYOK credentials
 * @returns {Promise<Response>}
 */
function requestToken(body, creds = {}) {
  return fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${getBasicAuthHeader(creds)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/**
 * Generates the Spotify OAuth 2.0 authorization URL for a user's BYOK client ID.
 * @param {Object} [creds]
 * @param {string} [state]
 * @returns {string}
 */
export function getSpotifyAuthUrl(creds = {}, state = '') {
  const clientId = resolveSpotifyClientId(creds);
  const scope = [
    'user-read-currently-playing',
    'user-read-playback-state',
    'playlist-read-private',
    'playlist-read-collaborative',
  ].join(' ');

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope,
    redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
  });

  const safeState = cleanStr(state);
  if (safeState) {
    params.set('state', safeState);
  }

  return `https://accounts.spotify.com/authorize?${params.toString()}`;
}

/**
 * Exchanges an OAuth authorization code for access and refresh tokens and persists them.
 * @param {string} code
 * @param {Object} [creds]
 * @param {Object|null} [credentialsService]
 * @returns {Promise<Object>}
 */
export async function exchangeCodeForTokens(code, creds = {}, credentialsService = null) {
  const tokenResponse = await requestToken(
    {
      grant_type: 'authorization_code',
      code,
      redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
    },
    creds
  );

  if (!tokenResponse.ok) {
    const errText = await tokenResponse.text();
    throw new Error(`Spotify Token Exchange Error (${tokenResponse.status}): ${errText}`);
  }

  const tokenData = await tokenResponse.json();
  if (creds.user_id && credentialsService && tokenData.access_token) {
    await credentialsService.saveSpotifyTokens(creds.user_id, tokenData);
  }

  return tokenData;
}

/**
 * Returns a valid user access token, refreshing and deduplicating concurrent refresh calls per user.
 * @param {Object} [creds]
 * @param {Object|null} [credentialsService]
 * @param {boolean} [forceRefresh]
 * @returns {Promise<string>}
 */
export async function refreshAccessToken(creds = {}, credentialsService = null, forceRefresh = false) {
  const refreshToken =
    cleanStr(creds.spotify_refresh_token) || cleanStr(process.env.SPOTIFY_REFRESH_TOKEN);
  const expiresAtMs = creds.spotify_expires_at ? new Date(creds.spotify_expires_at).getTime() : 0;

  if (
    !forceRefresh &&
    cleanStr(creds.spotify_access_token) &&
    expiresAtMs > Date.now() + TOKEN_REFRESH_BUFFER_MS
  ) {
    return creds.spotify_access_token;
  }

  if (!refreshToken) {
    throw new Error('Spotify refresh token is missing.');
  }

  // Deduplicate concurrent refreshes so one user's parallel requests share a single HTTP call.
  const lockKey = creds.user_id ? `user:${creds.user_id}` : `rt:${refreshToken.slice(-12)}`;
  if (inFlightUserTokenMap.has(lockKey)) {
    return inFlightUserTokenMap.get(lockKey);
  }

  const refreshPromise = (async () => {
    const tokenRes = await requestToken(
      { grant_type: 'refresh_token', refresh_token: refreshToken },
      creds
    );

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(`Spotify Refresh Token Error (${tokenRes.status}): ${errText}`);
    }

    const tokenData = await tokenRes.json();
    const expiresInSec = Number(tokenData.expires_in || 3600);
    const nextAccessToken = tokenData.access_token;
    const nextRefreshToken = cleanStr(tokenData.refresh_token) || refreshToken;

    creds.spotify_access_token = nextAccessToken;
    creds.spotify_refresh_token = nextRefreshToken;
    creds.spotify_expires_at = new Date(Date.now() + expiresInSec * 1000).toISOString();

    if (creds.user_id && credentialsService) {
      await credentialsService.saveSpotifyTokens(creds.user_id, {
        ...tokenData,
        refresh_token: nextRefreshToken,
      });
    }

    return nextAccessToken;
  })();

  inFlightUserTokenMap.set(lockKey, refreshPromise);
  try {
    return await refreshPromise;
  } finally {
    inFlightUserTokenMap.delete(lockKey);
  }
}

/**
 * Retrieves a shared app-level Client Credentials token for public US catalog lookups.
 * @param {Object} [creds]
 * @returns {Promise<string|null>}
 */
export async function getClientCredentialsToken(creds = {}) {
  const useCustomCreds = Boolean(
    cleanStr(creds?.spotify_client_id) && cleanStr(creds?.spotify_client_secret)
  );

  if (
    !useCustomCreds &&
    cachedClientAccessToken &&
    Date.now() < cachedClientTokenExpiresAtMs - TOKEN_REFRESH_BUFFER_MS
  ) {
    return cachedClientAccessToken;
  }

  if (!useCustomCreds && inFlightClientTokenPromise) {
    return inFlightClientTokenPromise;
  }

  const fetchToken = async () => {
    try {
      const tokenRes = await requestToken({ grant_type: 'client_credentials' }, creds);
      if (!tokenRes.ok) return null;
      const data = await tokenRes.json();
      if (!data.access_token) return null;

      const expiresInSec = Number(data.expires_in || 3600);
      if (!useCustomCreds) {
        cachedClientAccessToken = data.access_token;
        cachedClientTokenExpiresAtMs = Date.now() + expiresInSec * 1000;
      }
      return data.access_token;
    } catch {
      return null;
    }
  };

  if (useCustomCreds) {
    return fetchToken();
  }

  inFlightClientTokenPromise = fetchToken();
  try {
    return await inFlightClientTokenPromise;
  } finally {
    inFlightClientTokenPromise = null;
  }
}

/**
 * Performs an authenticated GET request against the Spotify Web API with timeout handling.
 * @param {string} url
 * @param {string} accessToken
 * @returns {Promise<Response>}
 */
export function spotifyGet(url, accessToken) {
  return fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}