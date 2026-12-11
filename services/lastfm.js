import crypto from 'crypto';

const LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';
const REQUEST_TIMEOUT_MS = 8000;
const RAPID_SCROBBLE_COOLDOWN_MS = 15000;

// Prevents duplicate concurrent POST requests for the exact same scrobble payload.
const inFlightScrobbles = new Map();
// Prevents rapid back-to-back scrobble bursts for the same track within a short window.
const recentScrobbleHits = new Map();

// Last.fm API signature requires alphabetical sorting of all params except 'format'.
function generateApiSignature(params) {
  const sortedKeys = Object.keys(params)
    .filter((key) => key !== 'format' && params[key] !== undefined && params[key] !== null)
    .sort();

  const signatureBase =
    sortedKeys.map((key) => `${key}${params[key]}`).join('') +
    process.env.LASTFM_SHARED_SECRET;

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

export function getLastFmAuthUrl(callbackUrl) {
  const apiKey = process.env.LASTFM_API_KEY;
  const params = new URLSearchParams({ api_key: apiKey });
  if (callbackUrl) {
    params.set('cb', callbackUrl);
  }
  return `https://www.last.fm/api/auth/?${params.toString()}`;
}

export async function getLastFmSession(token) {
  const params = {
    method: 'auth.getSession',
    api_key: process.env.LASTFM_API_KEY,
    token,
  };

  params.api_sig = generateApiSignature(params);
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

export async function updateNowPlaying({ artist, track, album, albumArtist, durationSec }) {
  if (!process.env.LASTFM_API_KEY || !process.env.LASTFM_SESSION_KEY) {
    return { skipped: true };
  }

  const params = {
    method: 'track.updateNowPlaying',
    api_key: process.env.LASTFM_API_KEY,
    sk: process.env.LASTFM_SESSION_KEY,
    artist,
    track,
    ...(album && { album }),
    ...(albumArtist && { albumArtist }),
    ...(durationSec && durationSec > 0 && { duration: Math.floor(durationSec) }),
  };

  params.api_sig = generateApiSignature(params);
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

export async function scrobbleTrack({
  artist,
  track,
  album,
  albumArtist,
  timestampSec,
  durationSec,
}) {
  if (!process.env.LASTFM_API_KEY || !process.env.LASTFM_SESSION_KEY) {
    throw new Error('Last.fm API key or session key is missing');
  }

  const cleanArtist = (artist || '').trim().toLowerCase();
  const cleanTrack = (track || '').trim().toLowerCase();
  const normalizedTs = Math.floor(timestampSec || Date.now() / 1000);
  const dedupeKey = `${cleanArtist}::${cleanTrack}`;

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
      api_key: process.env.LASTFM_API_KEY,
      sk: process.env.LASTFM_SESSION_KEY,
      artist,
      track,
      timestamp: normalizedTs,
      ...(album && { album }),
      ...(albumArtist && { albumArtist }),
      ...(durationSec && durationSec > 0 && { duration: Math.floor(durationSec) }),
    };

    params.api_sig = generateApiSignature(params);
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

    const acceptedCount = Number(data?.scrobbles?.['@attr']?.accepted ?? 1);
    const ignoredCount = Number(data?.scrobbles?.['@attr']?.ignored ?? 0);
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

export async function getRecentScrobbles(limit = 20) {
  const apiKey = process.env.LASTFM_API_KEY;
  const username = process.env.LASTFM_USERNAME || 'NSWER4';
  if (!apiKey) return [];

  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 200);
  const params = new URLSearchParams({
    method: 'user.getrecenttracks',
    user: username,
    api_key: apiKey,
    limit: String(safeLimit),
    format: 'json',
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
      const albumArt =
        images.find((img) => img.size === 'extralarge')?.['#text'] ||
        images.find((img) => img.size === 'large')?.['#text'] ||
        images[2]?.['#text'] ||
        null;

      const uts = Number(t.date?.uts || 0);
      const validTs = Number.isFinite(uts) && uts > 0;

      return {
        originalTitle: t.name || '',
        normalizedTitle: t.name || '',
        artist: typeof t.artist === 'string' ? t.artist : t.artist?.['#text'] || '',
        album: typeof t.album === 'string' ? t.album : t.album?.['#text'] || '',
        albumArt: albumArt || null,
        scrobbledAt: validTs ? new Date(uts * 1000).toISOString() : null,
      };
    });
}