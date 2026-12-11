import { getCurrentlyPlaying, getGlobalTrackTitle } from './spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './musicbrainz.js';
import { updateNowPlaying, scrobbleTrack, getRecentScrobbles } from './lastfm.js';
import { findMatchingOverride } from './overrides.js';
import { query, isDbEnabled } from '../db/index.js';

const DEFAULT_USER_ID = 'default';

let currentTrackKey = null;
let startedAtSec = null;
let hasScrobbledCurrent = false;

let latestNowPlaying = { isPlaying: false };
const scrobbleHistory = [];
const MAX_HISTORY = 30;
const albumArtCache = new Map();

export function getDashboardState() {
  return {
    serverStatus: 'running',
    pollIntervalSec: 10,
    nowPlaying: latestNowPlaying,
    history: scrobbleHistory,
  };
}

async function resolveOverrideAlbumArt(artist, album) {
  if (!album) return null;
  const cacheKey = `${(artist || '').trim().toLowerCase()}::${album.trim().toLowerCase()}`;
  if (albumArtCache.has(cacheKey)) {
    return albumArtCache.get(cacheKey);
  }

  let coverUrl = null;

  // 1순위: Last.fm album.getInfo API
  if (process.env.LASTFM_API_KEY && artist) {
    try {
      const lfmUrl = `https://ws.audioscrobbler.com/2.0/?method=album.getinfo&api_key=${encodeURIComponent(
        process.env.LASTFM_API_KEY
      )}&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}&format=json`;
      const res = await fetch(lfmUrl);
      if (res.ok) {
        const data = await res.json();
        const images = data?.album?.image || [];
        const picked =
          images.find((img) => img.size === 'extralarge')?.['#text'] ||
          images.find((img) => img.size === 'large')?.['#text'] ||
          '';
        if (picked && !picked.includes('2a96cbd8b46e442fc41c2b86b821562f')) {
          coverUrl = picked;
        }
      }
    } catch (err) {
      console.warn('[WARN] Last.fm album art lookup failed:', err.message);
    }
  }

  // 2순위: iTunes Search API (고해상도 600x600 커버 백업)
  if (!coverUrl) {
    try {
      const term = artist ? `${artist} ${album}` : album;
      const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(
        term
      )}&entity=album&limit=1`;
      const res = await fetch(itunesUrl);
      if (res.ok) {
        const data = await res.json();
        const rawArt = data?.results?.[0]?.artworkUrl100;
        if (rawArt) {
          coverUrl = rawArt.replace('100x100bb', '600x600bb');
        }
      }
    } catch (err) {
      console.warn('[WARN] iTunes album art lookup failed:', err.message);
    }
  }

  albumArtCache.set(cacheKey, coverUrl);
  return coverUrl;
}

export async function resolveNormalizedTrack(track) {
  const matchedRule = findMatchingOverride(track.localizedTitle, track.localizedArtist);

  const hasKoreanTitle = /[가-힣]/.test(track.localizedTitle || '');
  const hasKoreanArtist = /[가-힣]/.test(track.localizedArtist || '');
  const hasKoreanAlbum = /[가-힣]/.test(track.album || '');

  const needMbForTitleOrArtist = !matchedRule && (hasKoreanTitle || hasKoreanArtist);
  const needMbForAlbum = !matchedRule?.targetAlbum && hasKoreanAlbum;

  let mbMetadata = null;
  if (needMbForTitleOrArtist || needMbForAlbum) {
    try {
      mbMetadata = await lookupMetadataByIsrc(track.isrc);
    } catch (mbErr) {
      console.warn('[WARN] MusicBrainz lookup failed:', mbErr.message);
    }
  }

  // 1) 제목 & 아티스트 결정
  let finalTitle = track.localizedTitle;
  let finalArtist = hasKoreanArtist
    ? mbMetadata?.artist || track.localizedArtist
    : track.localizedArtist;

  if (matchedRule) {
    finalTitle = matchedRule.targetTitle || finalTitle;
    finalArtist = matchedRule.targetArtist || finalArtist;
  } else if (hasKoreanTitle) {
    const extractedEnglish = extractEnglishFromBilingual(track.localizedTitle);
    if (!/[가-힣]/.test(extractedEnglish) && extractedEnglish !== track.localizedTitle) {
      finalTitle = extractedEnglish;
    } else {
      let candidate = mbMetadata?.title || track.localizedTitle;

      if (/[가-힣]/.test(candidate) && (track.trackId || track.isrc)) {
        const usTitle = await getGlobalTrackTitle(track.trackId, track.isrc);
        if (usTitle && !/[가-힣]/.test(usTitle)) {
          candidate = usTitle;
        }
      }

      if (/[가-힣]/.test(candidate)) {
        candidate = extractEnglishFromBilingual(candidate);
      }

      finalTitle = candidate;
    }

    finalTitle = formatToHyphenStyle(finalTitle);
  }

  // 2) 앨범명 + 오버라이드된 앨범 커버 결정
  let finalAlbum = track.album || '';
  let finalAlbumArt = track.albumArt || null;

  if (matchedRule?.targetAlbum) {
    finalAlbum = matchedRule.targetAlbum;
    const overriddenCover = await resolveOverrideAlbumArt(finalArtist, finalAlbum);
    if (overriddenCover) {
      finalAlbumArt = overriddenCover;
    }
  } else if (hasKoreanAlbum) {
    const extractedAlbum = extractEnglishFromBilingual(finalAlbum);
    if (!/[가-힣]/.test(extractedAlbum) && extractedAlbum !== finalAlbum) {
      finalAlbum = extractedAlbum;
    } else if (mbMetadata?.album && !/[가-힣]/.test(mbMetadata.album)) {
      finalAlbum = mbMetadata.album;
    }
    finalAlbum = formatToHyphenStyle(finalAlbum);
  }

  return {
    finalTitle,
    finalArtist,
    finalAlbum,
    finalAlbumArt,
    mbMetadata,
    overridden: Boolean(matchedRule),
  };
}

async function saveScrobbleToDb(entry) {
  if (!isDbEnabled()) return;
  try {
    await query(
      `INSERT INTO scrobbles (
        user_id, track_id, original_title, normalized_title,
        original_artist, artist, album, album_art, scrobbled_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        DEFAULT_USER_ID,
        entry.trackId || null,
        entry.originalTitle,
        entry.normalizedTitle,
        entry.originalArtist || '',
        entry.artist,
        entry.album || '',
        entry.albumArt || null,
        entry.scrobbledAt,
      ]
    );
  } catch (err) {
    console.error('[ERROR] Failed to persist scrobble to PostgreSQL:', err.message);
  }
}

async function loadScrobblesFromDb() {
  if (!isDbEnabled()) return [];
  try {
    const { rows } = await query(
      `SELECT original_title, normalized_title, artist, album, album_art, scrobbled_at
       FROM scrobbles
       WHERE user_id = $1
       ORDER BY scrobbled_at DESC
       LIMIT $2`,
      [DEFAULT_USER_ID, MAX_HISTORY]
    );
    return rows.map((r) => ({
      originalTitle: r.original_title,
      normalizedTitle: r.normalized_title,
      artist: r.artist,
      album: r.album || '',
      albumArt: r.album_art || null,
      scrobbledAt: new Date(r.scrobbled_at).toISOString(),
    }));
  } catch (err) {
    console.warn('[WARN] Failed to load scrobbles from PostgreSQL:', err.message);
    return [];
  }
}

async function pollPlayback() {
  try {
    const track = await getCurrentlyPlaying();

    if (!track.isPlaying || !track.localizedTitle) {
      currentTrackKey = null;
      hasScrobbledCurrent = false;
      latestNowPlaying = { isPlaying: false };
      return;
    }

    const { finalTitle, finalArtist, finalAlbum, finalAlbumArt } =
      await resolveNormalizedTrack(track);

    latestNowPlaying = {
      isPlaying: true,
      albumArt: finalAlbumArt,
      originalTitle: track.localizedTitle,
      originalArtist: track.localizedArtist,
      originalAlbum: track.album || '',
      normalizedTitle: finalTitle,
      normalizedArtist: finalArtist,
      normalizedAlbum: finalAlbum,
      album: finalAlbum,
      progressMs: track.progressMs,
      durationMs: track.durationMs,
    };

    const trackKey = `${finalArtist} - ${finalTitle} (${track.isrc || 'no-isrc'})`;
    const isNewTrack = trackKey !== currentTrackKey;
    const isReplayed = !isNewTrack && hasScrobbledCurrent && track.progressMs < 15000;

    if (isNewTrack || isReplayed) {
      currentTrackKey = trackKey;
      startedAtSec = Math.floor((Date.now() - track.progressMs) / 1000);
      hasScrobbledCurrent = false;

      await updateNowPlaying({
        artist: finalArtist,
        track: finalTitle,
        album: finalAlbum,
        durationSec: Math.floor(track.durationMs / 1000),
      });

      console.log(`[NOW PLAYING] ${finalArtist} - ${finalTitle} [${finalAlbum}]`);
    }

    const durationSec = track.durationMs / 1000;
    const progressSec = track.progressMs / 1000;
    const scrobbleThreshold = Math.min(durationSec * 0.5, 240);

    if (!hasScrobbledCurrent && durationSec >= 30 && progressSec >= scrobbleThreshold) {
      await scrobbleTrack({
        artist: finalArtist,
        track: finalTitle,
        album: finalAlbum,
        timestampSec: startedAtSec,
        durationSec: Math.floor(durationSec),
      });

      hasScrobbledCurrent = true;

      const historyEntry = {
        trackId: track.trackId,
        originalTitle: track.localizedTitle,
        normalizedTitle: finalTitle,
        originalArtist: track.localizedArtist,
        artist: finalArtist,
        album: finalAlbum,
        albumArt: finalAlbumArt,
        scrobbledAt: new Date().toISOString(),
      };

      scrobbleHistory.unshift(historyEntry);
      if (scrobbleHistory.length > MAX_HISTORY) {
        scrobbleHistory.pop();
      }

      await saveScrobbleToDb(historyEntry);

      console.log(`[SCROBBLED] ${finalArtist} - ${finalTitle} [${finalAlbum}]`);
    }
  } catch (error) {
    console.error('[ERROR] Poller cycle failed:', error.message);
  }
}

export async function startScrobblePoller(intervalMs = 10000) {
  console.log(`[INFO] PurgeFM Auto-Scrobbler started (${intervalMs / 1000}s interval)`);

  const dbHistory = await loadScrobblesFromDb();
  if (dbHistory.length > 0) {
    scrobbleHistory.push(...dbHistory);
    console.log(`[INFO] Loaded ${scrobbleHistory.length} recent scrobbles from PostgreSQL`);
  } else {
    try {
      const initialTracks = await getRecentScrobbles(20);
      if (initialTracks.length > 0) {
        scrobbleHistory.push(...initialTracks.slice(0, MAX_HISTORY));
        console.log(`[INFO] Loaded ${scrobbleHistory.length} recent scrobbles from Last.fm`);
      }
    } catch (err) {
      console.warn('[WARN] Failed to load initial Last.fm history:', err.message);
    }
  }

  pollPlayback();
  return setInterval(pollPlayback, intervalMs);
}