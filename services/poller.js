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

// Guards against overlapping poll executions and duplicate scrobble submissions.
let isPollingTickRunning = false;
let committingScrobbleKey = null;
let lastCommittedGuard = { key: null, tsMs: 0 };
const DUPLICATE_GUARD_WINDOW_MS = 20000;

// Tracks the prior playback state so skipped or stopped tracks reaching 50% can be finalized.
let previousTrackSnapshot = null;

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

function buildScrobbleGuardKey(trackMeta) {
  const artist = (trackMeta.artist || '').trim().toLowerCase();
  const title = (trackMeta.normalizedTitle || trackMeta.track || '').trim().toLowerCase();
  const album = (trackMeta.album || '').trim().toLowerCase();
  return `${artist}::${title}::${album}`;
}

function hasReachedFiftyPercentThreshold(durationSec, effectiveProgressSec) {
  if (!Number.isFinite(durationSec) || durationSec < 30) return false;
  const scrobbleThresholdSec = Math.min(durationSec * 0.5, 240);
  return effectiveProgressSec >= scrobbleThresholdSec;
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

// Commits a scrobble once per eligible track window to Last.fm, memory history, and PostgreSQL.
async function commitScrobbleOnce(snapshot, reason = 'threshold') {
  if (!snapshot) return false;
  if (hasScrobbledCurrent && snapshot.trackKey === currentTrackKey) return false;

  const guardKey = buildScrobbleGuardKey(snapshot);
  const nowMs = Date.now();

  if (committingScrobbleKey === guardKey) {
    return false;
  }
  if (
    lastCommittedGuard.key === guardKey &&
    nowMs - lastCommittedGuard.tsMs < DUPLICATE_GUARD_WINDOW_MS
  ) {
    console.log(`[SKIP-DUP] Blocked duplicate scrobble (${reason}): ${guardKey}`);
    return false;
  }

  committingScrobbleKey = guardKey;
  try {
    const durationSec = Math.max(1, Math.floor(snapshot.durationMs / 1000));
    const tsSec = snapshot.startedAtSec || Math.floor(nowMs / 1000) - 30;

    await scrobbleTrack({
      artist: snapshot.artist,
      track: snapshot.normalizedTitle,
      album: snapshot.album,
      timestampSec: tsSec,
      durationSec,
    });

    lastCommittedGuard = { key: guardKey, tsMs: nowMs };
    if (snapshot.trackKey === currentTrackKey) {
      hasScrobbledCurrent = true;
    }

    const historyEntry = {
      trackId: snapshot.trackId,
      originalTitle: snapshot.originalTitle,
      normalizedTitle: snapshot.normalizedTitle,
      originalArtist: snapshot.originalArtist,
      artist: snapshot.artist,
      album: snapshot.album,
      albumArt: snapshot.albumArt,
      scrobbledAt: new Date(nowMs).toISOString(),
    };

    scrobbleHistory.unshift(historyEntry);
    if (scrobbleHistory.length > MAX_HISTORY) {
      scrobbleHistory.pop();
    }

    await saveScrobbleToDb(historyEntry);
    console.log(
      `[SCROBBLED:${reason}] ${snapshot.artist} - ${snapshot.normalizedTitle} [${snapshot.album}]`
    );
    return true;
  } finally {
    committingScrobbleKey = null;
  }
}

// Finalizes an active track session on skip or playback stop, committing if at least 50% was played.
async function finalizeTrackSessionOnSkipOrEnd(reason = 'ended') {
  if (previousTrackSnapshot && !hasScrobbledCurrent) {
    const nowMs = Date.now();
    const durationSec = (previousTrackSnapshot.durationMs || 0) / 1000;
    const latestProgressSec = (previousTrackSnapshot.progressMs || 0) / 1000;
    const elapsedSinceStartSec = previousTrackSnapshot.startedAtSec
      ? Math.max(0, Math.floor(nowMs / 1000) - previousTrackSnapshot.startedAtSec)
      : 0;
    const effectiveProgressSec = Math.max(latestProgressSec, elapsedSinceStartSec);

    if (hasReachedFiftyPercentThreshold(durationSec, effectiveProgressSec)) {
      await commitScrobbleOnce(previousTrackSnapshot, reason);
    }
  }

  previousTrackSnapshot = null;
  currentTrackKey = null;
  startedAtSec = null;
  hasScrobbledCurrent = false;
  latestNowPlaying = { isPlaying: false };
}

export async function syncScrobblesWithLastFm() {
  try {
    const lfmRecent = await getRecentScrobbles(MAX_HISTORY);
    if (!Array.isArray(lfmRecent)) return { removed: 0, total: scrobbleHistory.length };

    lastSyncAtMs = Date.now();

    // Build a matchable pool of recent Last.fm scrobbles (artist + normalized title + timestamp).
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

      // Retain entries older than the fetched Last.fm window because absence cannot be confirmed.
      if (oldestLfmTs !== Infinity && entryTs < oldestLfmTs - 120000) {
        kept.push(entry);
        continue;
      }

      // Match by normalized key and timestamp tolerance to handle repeated plays independently.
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
  if (isPollingTickRunning) return;
  isPollingTickRunning = true;

  try {
    // Periodically reconcile local history with Last.fm to detect externally deleted scrobbles.
    if (Date.now() - lastSyncAtMs >= 60000) {
      await syncScrobblesWithLastFm();
    }

    const track = await getCurrentlyPlaying();

    // Clear active now-playing state and evaluate the previous track when playback stops.
    if (!track.isPlaying || !track.localizedTitle) {
      await finalizeTrackSessionOnSkipOrEnd('playback_ended');
      return;
    }

    const { finalTitle, finalArtist, finalAlbum, finalAlbumArt } =
      await resolveNormalizedTrack(track);

    const trackKey = `${finalArtist} - ${finalTitle} (${track.isrc || 'no-isrc'})`;
    const isNewTrack = currentTrackKey !== null && trackKey !== currentTrackKey;
    const isReplayed =
      !isNewTrack &&
      currentTrackKey === trackKey &&
      hasScrobbledCurrent &&
      (track.progressMs || 0) < 15000;

    // Finalize the prior track before starting a new session when a skip occurs.
    if (isNewTrack) {
      await finalizeTrackSessionOnSkipOrEnd('track_skipped');
    }

    const isFirstTickOfSession = currentTrackKey === null || isReplayed;

    if (isFirstTickOfSession) {
      currentTrackKey = trackKey;
      startedAtSec = Math.floor((Date.now() - (track.progressMs || 0)) / 1000);
      hasScrobbledCurrent = false;

      await updateNowPlaying({
        artist: finalArtist,
        track: finalTitle,
        album: finalAlbum,
        durationSec: Math.floor((track.durationMs || 0) / 1000),
      });

      console.log(`[NOW PLAYING] ${finalArtist} - ${finalTitle} [${finalAlbum}]`);
    }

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

    previousTrackSnapshot = {
      trackKey,
      trackId: track.trackId,
      originalTitle: track.localizedTitle,
      normalizedTitle: finalTitle,
      originalArtist: track.localizedArtist,
      artist: finalArtist,
      album: finalAlbum,
      albumArt: finalAlbumArt,
      durationMs: track.durationMs || 0,
      progressMs: Math.max(
        previousTrackSnapshot?.trackKey === trackKey ? previousTrackSnapshot.progressMs || 0 : 0,
        track.progressMs || 0
      ),
      startedAtSec,
    };

    const durationSec = (track.durationMs || 0) / 1000;
    const progressSec = (track.progressMs || 0) / 1000;

    if (!hasScrobbledCurrent && hasReachedFiftyPercentThreshold(durationSec, progressSec)) {
      await commitScrobbleOnce(previousTrackSnapshot, 'threshold_50pct');
    }
  } catch (error) {
    console.error('[ERROR] Poller cycle failed:', error.message);
  } finally {
    isPollingTickRunning = false;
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