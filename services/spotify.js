const REQUEST_TIMEOUT_MS = 8000;
const TOKEN_REFRESH_BUFFER_MS = 30000;

const inFlightUserTokenMap = new Map();

let cachedClientAccessToken = null;
let cachedClientTokenExpiresAtMs = 0;
let inFlightClientTokenPromise = null;

const albumArtCache = new Map();

function resolveSpotifyClientPair(creds = {}) {
  const clientId = creds.spotify_client_id || process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = creds.spotify_client_secret || process.env.SPOTIFY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error('Spotify client ID or client secret is missing.');
  }
  return { clientId, clientSecret };
}

function getBasicAuthHeader(creds = {}) {
  const { clientId, clientSecret } = resolveSpotifyClientPair(creds);
  return Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
}

export function getSpotifyAuthUrl(creds = {}) {
  const { clientId } = resolveSpotifyClientPair(creds);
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

  return `https://accounts.spotify.com/authorize?${params.toString()}`;
}

export async function exchangeCodeForTokens(code, creds = {}, credentialsService = null) {
  const tokenResponse = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${getBasicAuthHeader(creds)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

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

// Refresh per-user tokens without colliding across users or firing duplicate refresh calls.
export async function refreshAccessToken(creds = {}, credentialsService = null, forceRefresh = false) {
  const refreshToken = creds.spotify_refresh_token || process.env.SPOTIFY_REFRESH_TOKEN;
  const expiresAtMs = creds.spotify_expires_at ? new Date(creds.spotify_expires_at).getTime() : 0;
  const nowMs = Date.now();

  if (
    !forceRefresh &&
    creds.spotify_access_token &&
    expiresAtMs > nowMs + TOKEN_REFRESH_BUFFER_MS
  ) {
    return creds.spotify_access_token;
  }

  if (!refreshToken) {
    throw new Error('Spotify refresh token is missing.');
  }

  const lockKey = creds.user_id ? `user:${creds.user_id}` : `rt:${refreshToken.slice(-12)}`;
  if (inFlightUserTokenMap.has(lockKey)) {
    return inFlightUserTokenMap.get(lockKey);
  }

  const refreshPromise = (async () => {
    const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${getBasicAuthHeader(creds)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text();
      throw new Error(`Spotify Refresh Token Error (${tokenRes.status}): ${errText}`);
    }

    const tokenData = await tokenRes.json();
    const expiresInSec = Number(tokenData.expires_in || 3600);
    const nextAccessToken = tokenData.access_token;
    const nextRefreshToken = tokenData.refresh_token || refreshToken;

    // Update in-memory creds object so callers within the same cycle immediately see the new token.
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

// Catalog lookups only need app credentials and can remain shared across users.
async function getClientCredentialsToken() {
  const nowMs = Date.now();
  if (
    cachedClientAccessToken &&
    nowMs < cachedClientTokenExpiresAtMs - TOKEN_REFRESH_BUFFER_MS
  ) {
    return cachedClientAccessToken;
  }

  if (inFlightClientTokenPromise) {
    return inFlightClientTokenPromise;
  }

  inFlightClientTokenPromise = (async () => {
    const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${getBasicAuthHeader()}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!tokenRes.ok) return null;
    const data = await tokenRes.json();
    if (!data.access_token) return null;

    const expiresInSec = Number(data.expires_in || 3600);
    cachedClientAccessToken = data.access_token;
    cachedClientTokenExpiresAtMs = Date.now() + expiresInSec * 1000;
    return cachedClientAccessToken;
  })();

  try {
    return await inFlightClientTokenPromise;
  } finally {
    inFlightClientTokenPromise = null;
  }
}

export async function getCurrentlyPlaying(creds = {}, credentialsService = null) {
  const accessToken = await refreshAccessToken(creds, credentialsService);

  const playerRes = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (playerRes.status === 204) {
    return {
      isPlaying: false,
      status: 204,
      message: 'No active playback (or Private Session is ON).',
    };
  }

  if (!playerRes.ok) {
    const errText = await playerRes.text();
    console.error('[ERROR] Spotify API response:', playerRes.status, errText);
    const err = new Error(errText);
    err.status = playerRes.status;
    throw err;
  }

  const song = await playerRes.json();

  // Guard against ads or podcasts where item is null.
  if (!song.item) {
    return {
      isPlaying: song.is_playing ?? false,
      message: 'Unsupported playback item (e.g., advertisement or podcast).',
    };
  }

  return {
    isPlaying: song.is_playing,
    trackId: song.item.id,
    localizedTitle: song.item.name,
    localizedArtist: song.item.artists[0]?.name || '',
    allArtists: song.item.artists.map((a) => a.name),
    album: song.item.album.name,
    isrc: song.item.external_ids?.isrc || null,
    durationMs: song.item.duration_ms,
    progressMs: song.progress_ms,
    albumArt: song.item.album.images?.[0]?.url || null,
  };
}

// Query US market via Client Credentials to bypass regional Korean localization.
export async function getGlobalTrackTitle(trackId, isrc) {
  const appToken = await getClientCredentialsToken();
  if (!appToken) return null;

  // Search by ISRC first to handle albums with region-split track IDs.
  if (isrc) {
    const searchUrl = `https://api.spotify.com/v1/search?q=isrc:${encodeURIComponent(isrc)}&type=track&market=US&limit=5`;
    const searchRes = await fetch(searchUrl, {
      headers: { Authorization: `Bearer ${appToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (searchRes.ok) {
      const searchData = await searchRes.json();
      const tracks = searchData.tracks?.items || [];
      const englishTrack = tracks.find((t) => t.name && !/[가-힣]/.test(t.name));
      if (englishTrack) return englishTrack.name;
    }
  }

  if (trackId) {
    const res = await fetch(`https://api.spotify.com/v1/tracks/${trackId}?market=US`, {
      headers: { Authorization: `Bearer ${appToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.ok) {
      const data = await res.json();
      return data.name || null;
    }
  }

  return null;
}

export async function getUserPlaylists(limit = 50, creds = {}, credentialsService = null) {
  const accessToken = await refreshAccessToken(creds, credentialsService);

  const res = await fetch(`https://api.spotify.com/v1/me/playlists?limit=${limit}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Spotify Playlists Error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  return (data.items || [])
    .filter(Boolean)
    .map((pl) => ({
      id: pl.id,
      name: pl.name,
      description: pl.description || '',
      image: pl.images?.[0]?.url || null,
      trackCount: pl.tracks?.total ?? pl.items?.total ?? 0,
      owner: pl.owner?.display_name || '',
      isPublic: pl.public,
      externalUrl: pl.external_urls?.spotify || null,
    }));
}

export async function getPlaylistTracks(
  playlistId,
  limit = 50,
  offset = 0,
  creds = {},
  credentialsService = null
) {
  const accessToken = await refreshAccessToken(creds, credentialsService);

  // Fetch playlist metadata without fields filtering for broad compatibility.
  const metaRes = await fetch(
    `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }
  );

  if (!metaRes.ok) {
    const errText = await metaRes.text();
    throw new Error(`Spotify Playlist Meta Error (${metaRes.status}): ${errText}`);
  }

  const plData = await metaRes.json();
  const totalTracks = plData.tracks?.total ?? plData.items?.total ?? 0;

  // Fetch paginated tracks with fallback across endpoint variants.
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  }).toString();

  let rawItems = null;
  let resolvedTotal = totalTracks;

  const itemsRes = await fetch(
    `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/items?${query}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }
  );

  if (itemsRes.ok) {
    const itemsData = await itemsRes.json();
    rawItems = itemsData.items || [];
    if (typeof itemsData.total === 'number') resolvedTotal = itemsData.total;
  } else {
    const tracksRes = await fetch(
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/tracks?${query}`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }
    );

    if (tracksRes.ok) {
      const tracksData = await tracksRes.json();
      rawItems = tracksData.items || [];
      if (typeof tracksData.total === 'number') resolvedTotal = tracksData.total;
    } else {
      const container = plData.items || plData.tracks || {};
      const fullList = Array.isArray(container) ? container : container.items || [];
      rawItems = fullList.slice(offset, offset + limit);
      if (!resolvedTotal) resolvedTotal = fullList.length;
    }
  }

  const tracks = (rawItems || [])
    .map((entry) => ({
      t: entry?.track || entry?.item || (entry?.type === 'track' ? entry : null),
      addedAt: entry?.added_at || null,
    }))
    .filter(({ t }) => t && (t.type === 'track' || t.name))
    .map(({ t, addedAt }) => ({
      trackId: t.id,
      localizedTitle: t.name,
      localizedArtist: t.artists?.[0]?.name || '',
      allArtists: (t.artists || []).map((a) => a.name),
      album: t.album?.name || '',
      isrc: t.external_ids?.isrc || null,
      durationMs: t.duration_ms,
      albumArt: t.album?.images?.[0]?.url || null,
      addedAt,
    }));

  return {
    id: plData.id,
    name: plData.name,
    description: plData.description || '',
    image: plData.images?.[0]?.url || null,
    owner: plData.owner?.display_name || '',
    totalTracks: resolvedTotal,
    limit,
    offset,
    tracks,
  };
}

export async function searchAlbumArt(artist, album, creds = {}, credentialsService = null) {
  if (!album) return null;
  const cacheKey = `${(artist || '').toLowerCase()}::${album.toLowerCase()}`;
  if (albumArtCache.has(cacheKey)) {
    return albumArtCache.get(cacheKey);
  }

  try {
    const token = await refreshAccessToken(creds, credentialsService);
    const q = artist ? `album:${album} artist:${artist}` : `album:${album}`;
    const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(q)}&type=album&market=US&limit=1`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (res.ok) {
      const data = await res.json();
      const coverUrl = data?.albums?.items?.[0]?.images?.[0]?.url || null;
      if (coverUrl) {
        albumArtCache.set(cacheKey, coverUrl);
        return coverUrl;
      }
    }
  } catch (err) {
    console.warn('[WARN] Spotify album art lookup failed:', err.message);
  }

  return null;
}