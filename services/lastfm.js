import crypto from 'crypto';

const LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';

// Last.fm API signature requires alphabetical sorting of all params except 'format'
function generateApiSignature(params) {
  const sortedKeys = Object.keys(params)
    .filter((key) => key !== 'format' && params[key] !== undefined && params[key] !== null)
    .sort();

  const signatureBase =
    sortedKeys.map((key) => `${key}${params[key]}`).join('') +
    process.env.LASTFM_SHARED_SECRET;

  return crypto.createHash('md5').update(signatureBase, 'utf8').digest('hex');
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
  const res = await fetch(`${LASTFM_API_URL}?${query.toString()}`);
  const data = await res.json();

  if (data.error) {
    throw new Error(`Last.fm Session Error (${data.error}): ${data.message}`);
  }

  return data.session;
}

export async function updateNowPlaying({ artist, track, album, durationSec }) {
  const params = {
    method: 'track.updateNowPlaying',
    api_key: process.env.LASTFM_API_KEY,
    sk: process.env.LASTFM_SESSION_KEY,
    artist,
    track,
    ...(album && { album }),
    ...(durationSec && { duration: Math.floor(durationSec) }),
  };

  params.api_sig = generateApiSignature(params);
  params.format = 'json';

  const res = await fetch(LASTFM_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });

  return res.json();
}

export async function scrobbleTrack({ artist, track, album, timestampSec, durationSec }) {
  const params = {
    method: 'track.scrobble',
    api_key: process.env.LASTFM_API_KEY,
    sk: process.env.LASTFM_SESSION_KEY,
    artist,
    track,
    timestamp: Math.floor(timestampSec || Date.now() / 1000),
    ...(album && { album }),
    ...(durationSec && { duration: Math.floor(durationSec) }),
  };

  params.api_sig = generateApiSignature(params);
  params.format = 'json';

  const res = await fetch(LASTFM_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });

  const data = await res.json();

  if (data.error) {
    throw new Error(`Last.fm Scrobble Error (${data.error}): ${data.message}`);
  }

  return data;
}

export async function getRecentScrobbles(limit = 20) {
  const apiKey = process.env.LASTFM_API_KEY;
  const username = process.env.LASTFM_USERNAME || 'NSWER4';
  if (!apiKey) return [];

  const params = new URLSearchParams({
    method: 'user.getrecenttracks',
    user: username,
    api_key: apiKey,
    limit: String(limit),
    format: 'json',
  });

  const res = await fetch(`${LASTFM_API_URL}?${params.toString()}`);
  if (!res.ok) return [];

  const data = await res.json();
  const tracks = data?.recenttracks?.track || [];

  return tracks
    .filter((t) => !t['@attr']?.nowplaying)
    .map((t) => {
      const images = t.image || [];
      const albumArt = images[2]?.['#text'] || images[3]?.['#text'] || null;
      const uts = Number(t.date?.uts || 0);

      return {
        originalTitle: t.name,
        normalizedTitle: t.name,
        artist: t.artist?.['#text'] || '',
        album: t.album?.['#text'] || '',
        albumArt: albumArt || null,
        scrobbledAt: uts ? new Date(uts * 1000).toISOString() : new Date().toISOString(),
      };
    });
}