 import { cleanStr } from './credentials.js';
import {
  getSpotifyAuthUrl,
  exchangeCodeForTokens,
  refreshAccessToken,
  getClientCredentialsToken,
  spotifyGet,
} from './spotifyAuth.js';

export { getSpotifyAuthUrl, exchangeCodeForTokens, refreshAccessToken };

const MAX_ART_CACHE_ENTRIES = 500;
const albumArtCache = new Map();

function setBoundedArtCache(key, value) {
  if (!value) return;
  if (albumArtCache.size >= MAX_ART_CACHE_ENTRIES) {
    const oldestKey = albumArtCache.keys().next().value;
    if (oldestKey !== undefined) albumArtCache.delete(oldestKey);
  }
  albumArtCache.set(key, value);
}

/**
 * Extracts Retry-After seconds from a Spotify HTTP response when rate-limited.
 * @param {Response} res
 * @param {string} [context]
 * @returns {number|undefined}
 */
function parseRetryAfterSec(res, context = '') {
  const raw = res?.headers?.get?.('retry-after');
  console.warn(
    `[SPOTIFY 429 RAW]${context ? ` [${context}]` : ''} Retry-After: ${raw ?? 'none'}`
  );
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Normalizes a raw Spotify track object into PurgeFM's internal track shape.
 * @param {Object} t
 * @param {string|null} [addedAt]
 * @returns {Object}
 */
function mapSpotifyTrack(t, addedAt = null) {
  return {
    trackId: cleanStr(t.id),
    localizedTitle: t.name,
    localizedArtist: t.artists?.[0]?.name || '',
    allArtists: (t.artists || []).map((a) => a.name),
    album: t.album?.name || '',
    isrc: cleanStr(t.external_ids?.isrc),
    durationMs: t.duration_ms,
    albumArt: cleanStr(t.album?.images?.[0]?.url),
    ...(addedAt !== null ? { addedAt } : {}),
  };
}

/**
 * Fetches the user's currently playing Spotify track.
 * @param {Object} [creds]
 * @param {Object|null} [credentialsService]
 * @returns {Promise<Object>}
 */
export async function getCurrentlyPlaying(creds = {}, credentialsService = null) {
  const accessToken = await refreshAccessToken(creds, credentialsService);
  const playerRes = await spotifyGet(
    'https://api.spotify.com/v1/me/player/currently-playing',
    accessToken
  );

  if (playerRes.status === 204) {
    return {
      isPlaying: false,
      status: 204,
      message: 'No active playback (or Private Session is ON).',
    };
  }

  if (!playerRes.ok) {
    const errText = await playerRes.text();
    if (playerRes.status !== 429) {
      console.error('[ERROR] Spotify API response:', playerRes.status, errText);
    }
    const err = new Error(errText);
    err.status = playerRes.status;
    if (playerRes.status === 429) {
      err.retryAfterSec = parseRetryAfterSec(
        playerRes,
        `currently-playing user=${creds?.user_id ?? 'default'}`
      );
    }
    throw err;
  }

  const song = await playerRes.json();
  if (!song.item) {
    return {
      isPlaying: song.is_playing ?? false,
      message: 'Unsupported playback item (e.g., advertisement or podcast).',
    };
  }

  return {
    isPlaying: song.is_playing,
    ...mapSpotifyTrack(song.item),
    progressMs: song.progress_ms,
  };
}

/**
 * Queries the US Spotify catalog via Client Credentials to retrieve non-localized English track titles.
 * @param {string|null} trackId
 * @param {string|null} isrc
 * @param {Object} [creds]
 * @returns {Promise<string|null>}
 */
export async function getGlobalTrackTitle(trackId, isrc, creds = {}) {
  const appToken = await getClientCredentialsToken(creds);
  if (!appToken) return null;

  const safeIsrc = cleanStr(isrc);
  if (safeIsrc) {
    const searchUrl = `https://api.spotify.com/v1/search?q=isrc:${encodeURIComponent(
      safeIsrc
    )}&type=track&market=US&limit=5`;
    const searchRes = await spotifyGet(searchUrl, appToken);

    if (searchRes.ok) {
      const searchData = await searchRes.json();
      const tracks = searchData.tracks?.items || [];
      const englishTrack = tracks.find((t) => t.name && !/[가-힣]/.test(t.name));
      if (englishTrack) return englishTrack.name;
    }
  }

  const safeTrackId = cleanStr(trackId);
  if (safeTrackId) {
    const res = await spotifyGet(
      `https://api.spotify.com/v1/tracks/${encodeURIComponent(safeTrackId)}?market=US`,
      appToken
    );
    if (res.ok) {
      const data = await res.json();
      return data.name || null;
    }
  }

  return null;
}

/**
 * Lists the current user's Spotify playlists.
 * @param {number} [limit]
 * @param {Object} [creds]
 * @param {Object|null} [credentialsService]
 * @returns {Promise<Array<Object>>}
 */
export async function getUserPlaylists(limit = 50, creds = {}, credentialsService = null) {
  const accessToken = await refreshAccessToken(creds, credentialsService);
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 50);
  const res = await spotifyGet(
    `https://api.spotify.com/v1/me/playlists?limit=${safeLimit}`,
    accessToken
  );

  if (!res.ok) {
    const errText = await res.text();
    const err = new Error(`Spotify Playlists Error (${res.status}): ${errText}`);
    err.status = res.status;
    if (res.status === 429) {
      err.retryAfterSec = parseRetryAfterSec(res, `playlists user=${creds?.user_id ?? 'default'}`);
    }
    throw err;
  }

  const data = await res.json();
  return (data.items || [])
    .filter(Boolean)
    .map((pl) => ({
      id: pl.id,
      name: pl.name,
      description: pl.description || '',
      image: cleanStr(pl.images?.[0]?.url),
      trackCount: pl.tracks?.total ?? pl.items?.total ?? 0,
      owner: pl.owner?.display_name || '',
      isPublic: pl.public,
      externalUrl: cleanStr(pl.external_urls?.spotify),
    }));
}

/**
 * Fetches paginated tracks for a specific Spotify playlist with endpoint fallbacks.
 * @param {string} playlistId
 * @param {number} [limit]
 * @param {number} [offset]
 * @param {Object} [creds]
 * @param {Object|null} [credentialsService]
 * @returns {Promise<Object>}
 */
export async function getPlaylistTracks(
  playlistId,
  limit = 50,
  offset = 0,
  creds = {},
  credentialsService = null
) {
  const accessToken = await refreshAccessToken(creds, credentialsService);
  const encodedId = encodeURIComponent(playlistId);
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const metaRes = await spotifyGet(
    `https://api.spotify.com/v1/playlists/${encodedId}`,
    accessToken
  );
  if (!metaRes.ok) {
    const errText = await metaRes.text();
    const err = new Error(`Spotify Playlist Meta Error (${metaRes.status}): ${errText}`);
    err.status = metaRes.status;
    if (metaRes.status === 429) {
      err.retryAfterSec = parseRetryAfterSec(
        metaRes,
        `playlist-meta user=${creds?.user_id ?? 'default'}`
      );
    }
    throw err;
  }

  const plData = await metaRes.json();
  let resolvedTotal = plData.tracks?.total ?? plData.items?.total ?? 0;

  const query = new URLSearchParams({
    limit: String(safeLimit),
    offset: String(safeOffset),
  }).toString();
  let rawItems = null;

  for (const suffix of ['items', 'tracks']) {
    const pageRes = await spotifyGet(
      `https://api.spotify.com/v1/playlists/${encodedId}/${suffix}?${query}`,
      accessToken
    );
    if (pageRes.ok) {
      const pageData = await pageRes.json();
      rawItems = pageData.items || [];
      if (typeof pageData.total === 'number') resolvedTotal = pageData.total;
      break;
    }
  }

  if (!rawItems) {
    const container = plData.items || plData.tracks || {};
    const fullList = Array.isArray(container) ? container : container.items || [];
    rawItems = fullList.slice(safeOffset, safeOffset + safeLimit);
    if (!resolvedTotal) resolvedTotal = fullList.length;
  }

  const tracks = rawItems
    .map((entry) => ({
      t: entry?.track || entry?.item || (entry?.type === 'track' ? entry : null),
      addedAt: entry?.added_at || null,
    }))
    .filter(({ t }) => t && (t.type === 'track' || t.name))
    .map(({ t, addedAt }) => mapSpotifyTrack(t, addedAt));

  return {
    id: plData.id,
    name: plData.name,
    description: plData.description || '',
    image: cleanStr(plData.images?.[0]?.url),
    owner: plData.owner?.display_name || '',
    totalTracks: resolvedTotal,
    limit: safeLimit,
    offset: safeOffset,
    tracks,
  };
}

/**
 * Searches the US Spotify catalog for an album's cover artwork URL.
 * @param {string|null} artist
 * @param {string|null} album
 * @param {Object} [creds]
 * @param {Object|null} [credentialsService]
 * @returns {Promise<string|null>}
 */
export async function searchAlbumArt(artist, album, creds = {}, credentialsService = null) {
  const safeAlbum = cleanStr(album);
  const safeArtist = cleanStr(artist);
  if (!safeAlbum) return null;

  const cacheKey = `${(safeArtist || '').toLowerCase()}::${safeAlbum.toLowerCase()}`;
  if (albumArtCache.has(cacheKey)) {
    return albumArtCache.get(cacheKey);
  }

  try {
    const token = await refreshAccessToken(creds, credentialsService);
    const q = safeArtist ? `album:${safeAlbum} artist:${safeArtist}` : `album:${safeAlbum}`;
    const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(
      q
    )}&type=album&market=US&limit=1`;

    const res = await spotifyGet(url, token);
    if (res.ok) {
      const data = await res.json();
      const coverUrl = cleanStr(data?.albums?.items?.[0]?.images?.[0]?.url);
      if (coverUrl) {
        setBoundedArtCache(cacheKey, coverUrl);
        return coverUrl;
      }
    }
  } catch (err) {
    console.warn('[WARN] Spotify album art lookup failed:', err.message);
  }

  return null;
}
