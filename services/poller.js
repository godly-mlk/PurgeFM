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
let lastSyncAtMs = 0;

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
      `SELECT id, original_title, normalized_title, artist, album, album_art, scrobbled_at
       FROM scrobbles
       WHERE user_id = $1
       ORDER BY scrobbled_at DESC
       LIMIT $2`,
      [DEFAULT_USER_ID, MAX_HISTORY]
    );
    return rows.map((r) => ({
      dbId: r.id,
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

export async function syncScrobblesWithLastFm() {
  try {
    const lfmRecent = await getRecentScrobbles(MAX_HISTORY);
    if (!Array.isArray(lfmRecent)) return { removed: 0, total: scrobbleHistory.length };

    lastSyncAtMs = Date.now();

    // Last.fm에 현재 존재하는 (아티스트::제목)과 타임스탬프 목록 구성
    const lfmPool = lfmRecent.map((item) => ({
      key: `${(item.artist || '').trim().toLowerCase()}::${(item.normalizedTitle || '').trim().toLowerCase()}`,
      tsMs: item.scrobbledAt ? new Date(item.scrobbledAt).getTime() : 0,
      matched: false,
    }));

    const oldestLfmTs = lfmPool.reduce(
      (min, cur) => (cur.tsMs > 0 && cur.tsMs < min ? cur.tsMs : min),
      Infinity
    );

    const kept = [];
    const deletedEntries = [];

    for (const entry of scrobbleHistory) {
      const entryTs = new Date(entry.scrobbledAt).getTime();
      const entryKey = `${(entry.artist || '').trim().toLowerCase()}::${(entry.normalizedTitle || '').trim().toLowerCase()}`;

      // Last.fm 조회 윈도우(최신 30곡)보다 더 오래된 기록은 삭제 여부 단정 불가하므로 유지
      if (oldestLfmTs !== Infinity && entryTs < oldestLfmTs - 120000) {
        kept.push(entry);
        continue;
      }

      // 같은 곡 + ±3분 이내 타임스탬프가 Last.fm에 살아있는지 매칭 (중복 재생 2회 중 1회 삭제도 정확히 감지)
      const matchIdx = lfmPool.findIndex(
        (cand) =>
          !cand.matched &&
          cand.key === entryKey &&
          Math.abs(cand.tsMs - entryTs) <= 180000
      );

      if (matchIdx !== -1) {
        lfmPool[matchIdx].matched = true;
        kept.push(entry);
      } else {
        deletedEntries.push(entry);
      }
    }

    if (deletedEntries.length > 0) {
      scrobbleHistory.length = 0;
      scrobbleHistory.push(...kept);

      if (isDbEnabled()) {
        for (const del of deletedEntries) {
          if (del.dbId) {
            await query(`DELETE FROM scrobbles WHERE id = $1 AND user_id = $2`, [
              del.dbId,
              DEFAULT_USER_ID,
            ]);
          } else {
            await query(
              `DELETE FROM scrobbles
               WHERE user_id = $1
                 AND LOWER(artist) = LOWER($2)
                 AND LOWER(normalized_title) = LOWER($3)
                 AND ABS(EXTRACT(EPOCH FROM (scrobbled_at - $4::timestamptz))) <= 180`,
              [DEFAULT_USER_ID, del.artist, del.normalizedTitle, del.scrobbledAt]
            );
          }
        }
      }

      console.log(`[SYNC] Removed ${deletedEntries.length} deleted scrobble(s) from PurgeFM & DB.`);
    }

    return { removed: deletedEntries.length, total: scrobbleHistory.length };
  } catch (err) {
    console.warn('[WARN] Last.fm scrobble sync failed:', err.message);
    return { removed: 0, total: scrobbleHistory.length, error: err.message };
  }
}

async function pollPlayback() {
  try {
    // 60초마다 Last.fm과 자동 동기화 (삭제된 스크로블 감지)
    if (Date.now() - lastSyncAtMs >= 60000) {
      await syncScrobblesWithLastFm();
    }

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
    await syncScrobblesWithLastFm();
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
export async function deleteScrobbleByIndex(index) {
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= scrobbleHistory.length) {
    return { deleted: false, total: scrobbleHistory.length };
  }

  const [removed] = scrobbleHistory.splice(idx, 1);

  if (removed && isDbEnabled()) {
    try {
      if (removed.dbId) {
        await query(`DELETE FROM scrobbles WHERE id = $1 AND user_id = $2`, [
          removed.dbId,
          DEFAULT_USER_ID,
        ]);
      } else {
        await query(
          `DELETE FROM scrobbles
           WHERE ctid IN (
             SELECT ctid FROM scrobbles
             WHERE user_id = $1
               AND LOWER(artist) = LOWER($2)
               AND LOWER(normalized_title) = LOWER($3)
               AND scrobbled_at = $4::timestamptz
             LIMIT 1
           )`,
          [DEFAULT_USER_ID, removed.artist, removed.normalizedTitle, removed.scrobbledAt]
        );
      }
    } catch (err) {
      console.error('[ERROR] Failed to delete scrobble from PostgreSQL:', err.message);
    }
  }

  return { deleted: true, total: scrobbleHistory.length };
}