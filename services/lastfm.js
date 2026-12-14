import crypto from 'crypto';
import { cleanStr } from './credentials.js';

// Lowercased, trimmed key used for scrobble matching/deduplication.
const matchKey = (val) => (cleanStr(val) || '').toLowerCase();

const LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';
const LASTFM_DEFAULT_PLACEHOLDER_HASH = '2a96cbd8b46e442fc41c2b86b821562f';
const REQUEST_TIMEOUT_MS = 8000;
const RAPID_SCROBBLE_COOLDOWN_MS = 15000;

// Scope in-flight and cooldown maps by user/session so concurrent users never collide.
const inFlightScrobbles = new Map();
const recentScrobbleHits = new Map();

function resolveLastFmConfig(creds = {}) {
  return {
    userId: creds.user_id ?? null,
    apiKey: cleanStr(creds.lastfm_api_key) || cleanStr(process.env.LASTFM_API_KEY),
    sharedSecret: cleanStr(creds.lastfm_shared_secret) || cleanStr(process.env.LASTFM_SHARED_SECRET),
    sessionKey: cleanStr(creds.lastfm_session_key) || cleanStr(process.env.LASTFM_SESSION_KEY),
    username: cleanStr(creds.lastfm_username) || cleanStr(process.env.LASTFM_USERNAME),
  };
}

// Last.fm signature rules require alphabetical sorting of all parameters except 'format'.
function generateApiSignature(params, sharedSecret) {
  if (!sharedSecret) {
    throw new Error('Last.fm shared secret is missing');
  }

  const sortedKeys = Object.keys(params)
    .filter((key) => key !== 'format' && params[key] !== undefined && params[key] !== null)
    .sort();

  const signatureBase =
    sortedKeys.map((key) => `${key}${params[key]}`).join('') + sharedSecret;

  return crypto.createHash('md5').update(signatureBase, 'utf8').digest('hex');
}

async function parseJsonSafely(res, contextLabel) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${contextLabel} returned non-JSON response (HTTP ${res.status})`);
  }
}

export function getLastFmAuthUrl(callbackUrl, creds = {}) {
  const { apiKey } = resolveLastFmConfig(creds);
  if (!apiKey) {
    throw new Error('Last.fm API key is missing');
  }

  const params = new URLSearchParams({ api_key: apiKey });
  if (callbackUrl) {
    params.set('cb', callbackUrl);
  }
  return `https://www.last.fm/api/auth/?${params.toString()}`;
}

export async function getLastFmSession(token, creds = {}) {
  const { apiKey, sharedSecret } = resolveLastFmConfig(creds);
  if (!apiKey || !sharedSecret) {
    throw new Error('Last.fm API key or shared secret is missing');
  }

  const params = {
    method: 'auth.getSession',
    api_key: apiKey,
    token,
  };

  params.api_sig = generateApiSignature(params, sharedSecret);
  params.format = 'json';

  const query = new URLSearchParams(params);
  const res = await fetch(`${LASTFM_API_URL}?${query.toString()}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await parseJsonSafely(res, 'Last.fm Session');

  if (data.error) {
    throw new Error(`Last.fm Session Error (${data.error}): ${data.message}`);
  }

  return data.session;
}

export async function updateNowPlaying(
  { artist, track, album, albumArtist, durationSec },
  creds = {}
) {
  const { apiKey, sharedSecret, sessionKey } = resolveLastFmConfig(creds);
  if (!apiKey || !sharedSecret || !sessionKey) {
    return { skipped: true };
  }

  const params = {
    method: 'track.updateNowPlaying',
    api_key: apiKey,
    sk: sessionKey,
    artist,
    track,
    ...(album && { album }),
    ...(albumArtist && { albumArtist }),
    ...(durationSec && durationSec > 0 && { duration: Math.floor(durationSec) }),
  };

  params.api_sig = generateApiSignature(params, sharedSecret);
  params.format = 'json';

  const res = await fetch(LASTFM_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const data = await parseJsonSafely(res, 'Last.fm NowPlaying');
  if (data.error) {
    throw new Error(`Last.fm NowPlaying Error (${data.error}): ${data.message}`);
  }

  return data;
}

export async function scrobbleTrack(
  { artist, track, album, albumArtist, timestampSec, durationSec },
  creds = {}
) {
  const { userId, apiKey, sharedSecret, sessionKey } = resolveLastFmConfig(creds);
  if (!apiKey || !sharedSecret || !sessionKey) {
    throw new Error('Last.fm API key, shared secret, or session key is missing');
  }

  const cleanArtist = matchKey(artist);
  const cleanTrack = matchKey(track);
  const normalizedTs = Math.floor(timestampSec || Date.now() / 1000);
  const userScope = userId ?? sessionKey.slice(-10);
  const dedupeKey = `${userScope}::${cleanArtist}::${cleanTrack}`;

  if (inFlightScrobbles.has(dedupeKey)) {
    return inFlightScrobbles.get(dedupeKey);
  }

  const now = Date.now();
  for (const [k, ts] of recentScrobbleHits.entries()) {
    if (now - ts >= RAPID_SCROBBLE_COOLDOWN_MS) {
      recentScrobbleHits.delete(k);
    }
  }

  const lastHitMs = recentScrobbleHits.get(dedupeKey);
  if (lastHitMs && now - lastHitMs < RAPID_SCROBBLE_COOLDOWN_MS) {
    return {
      raw: null,
      accepted: false,
      acceptedCount: 0,
      ignoredCount: 1,
      deduped: true,
    };
  }

  const requestPromise = (async () => {
    const params = {
      method: 'track.scrobble',
      api_key: apiKey,
      sk: sessionKey,
      artist,
      track,
      timestamp: normalizedTs,
      ...(album && { album }),
      ...(albumArtist && { albumArtist }),
      ...(durationSec && durationSec > 0 && { duration: Math.floor(durationSec) }),
    };

    params.api_sig = generateApiSignature(params, sharedSecret);
    params.format = 'json';

    const res = await fetch(LASTFM_API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const data = await parseJsonSafely(res, 'Last.fm Scrobble');

    if (data.error) {
      throw new Error(`Last.fm Scrobble Error (${data.error}): ${data.message}`);
    }

    const rawAccepted = Number(data?.scrobbles?.['@attr']?.accepted);
    const rawIgnored = Number(data?.scrobbles?.['@attr']?.ignored);
    const acceptedCount = Number.isFinite(rawAccepted) ? rawAccepted : 1;
    const ignoredCount = Number.isFinite(rawIgnored) ? rawIgnored : 0;
    const accepted = acceptedCount > 0 && ignoredCount === 0;

    if (accepted) {
      recentScrobbleHits.set(dedupeKey, Date.now());
    }

    return {
      raw: data,
      accepted,
      acceptedCount,
      ignoredCount,
    };
  })();

  inFlightScrobbles.set(dedupeKey, requestPromise);
  try {
    return await requestPromise;
  } finally {
    inFlightScrobbles.delete(dedupeKey);
  }
}

export async function getRecentScrobbles(limit = 20, creds = {}) {
  const { apiKey, username } = resolveLastFmConfig(creds);
  if (!apiKey || !username) return [];

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 200);
  // Bust intermediate caches so recently committed scrobbles appear as soon as Last.fm indexes them.
  const params = new URLSearchParams({
    method: 'user.getrecenttracks',
    user: username,
    api_key: apiKey,
    limit: String(safeLimit),
    format: 'json',
    _t: String(Date.now()),
  });

  const res = await fetch(`${LASTFM_API_URL}?${params.toString()}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) return [];

  const data = await parseJsonSafely(res, 'Last.fm RecentTracks');
  const rawTracks = data?.recenttracks?.track;
  const tracks = Array.isArray(rawTracks) ? rawTracks : rawTracks ? [rawTracks] : [];

  return tracks
    .filter((t) => !t['@attr']?.nowplaying)
    .map((t) => {
      const images = Array.isArray(t.image) ? t.image : [];
      const rawArt =
        images.find((img) => img.size === 'extralarge')?.['#text'] ||
        images.find((img) => img.size === 'large')?.['#text'] ||
        images[2]?.['#text'] ||
        '';
      const albumArt =
        rawArt && !rawArt.includes(LASTFM_DEFAULT_PLACEHOLDER_HASH) ? rawArt : null;

      const uts = Number(t.date?.uts || 0);
      const validTs = Number.isFinite(uts) && uts > 0;

      return {
        originalTitle: t.name || '',
        normalizedTitle: t.name || '',
        artist: typeof t.artist === 'string' ? t.artist : t.artist?.['#text'] || '',
        album: typeof t.album === 'string' ? t.album : t.album?.['#text'] || '',
        albumArt,
        scrobbledAt: validTs ? new Date(uts * 1000).toISOString() : null,
      };
    });
}