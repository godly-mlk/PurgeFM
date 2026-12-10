import crypto from 'crypto'; // Node.js 내장 MD5 해시 모듈

const LASTFM_API_URL = 'https://ws.audioscrobbler.com/2.0/';

/**
 * Last.fm API 서명(api_sig) 생성 함수
 * 규칙: format을 제외한 모든 파라미터를 알파벳순 정렬 후 key+value 결합 + SHARED_SECRET -> MD5 해시
 */
function generateApiSignature(params) {
  const sortedKeys = Object.keys(params)
    .filter((key) => key !== 'format' && params[key] !== undefined && params[key] !== null)
    .sort();

  const signatureBase =
    sortedKeys.map((key) => `${key}${params[key]}`).join('') +
    process.env.LASTFM_SHARED_SECRET;

  return crypto.createHash('md5').update(signatureBase, 'utf8').digest('hex');
}

/**
 * Last.fm 인증 페이지 URL 생성 (최초 1회 세션 키 발급용)
 */
export function getLastFmAuthUrl(callbackUrl) {
  const apiKey = process.env.LASTFM_API_KEY;
  const params = new URLSearchParams({ api_key: apiKey });
  if (callbackUrl) {
    params.set('cb', callbackUrl);
  }
  return `https://www.last.fm/api/auth/?${params.toString()}`;
}

/**
 * 인증 후 받은 token으로 영구 Session Key(sk) 발급
 */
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

/**
 * Now Playing 상태 업데이트 (track.updateNowPlaying)
 */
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

/**
 * 정식 스크로블 전송 (track.scrobble)
 */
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