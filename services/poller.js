import { getCurrentlyPlaying, getGlobalTrackTitle } from './spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './musicbrainz.js';
import { updateNowPlaying, scrobbleTrack, getRecentScrobbles } from './lastfm.js';
import { findMatchingOverride, getAllOverrides } from './overrides.js';
import { query, isDbEnabled } from '../db/index.js';

const DEFAULT_USER_ID = 'default';

// Tracks the currently playing session; scrobbles are committed only when the track ends or skips.
let activeSession = null;
let lastSyncAtMs = 0;
let isPolling = false;
let isInitialBootPoll = true;
let lastCommittedScrobble = null;

let latestNowPlaying = { isPlaying: false };
const scrobbleHistory = [];
const MAX_HISTORY = 30;
const albumArtCache = new Map();
const finalizingKeys = new Set();

export function getDashboardState() {
  return {
    serverStatus: 'running',
    pollIntervalSec: 10,
    lastfmUsername: process.env.LASTFM_USERNAME || 'NSWER4',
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
  const finalAlbumArtist = matchedRule?.targetAlbumArtist || '';
  let finalAlbumArt = track.albumArt || null;

  if (matchedRule?.targetAlbum) {
    finalAlbum = matchedRule.targetAlbum;
    const overriddenCover = await resolveOverrideAlbumArt(
      finalAlbumArtist || finalArtist,
      finalAlbum
    );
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
    finalAlbumArtist,
    finalAlbumArt,
    mbMetadata,
    overridden: Boolean(matchedRule),
  };
}

async function saveScrobbleToDb(entry) {
  if (!isDbEnabled()) return null;
  try {
    const { rows } = await query(
      `INSERT INTO scrobbles (
        user_id, track_id, original_title, normalized_title,
        original_artist, artist, album, album_art, scrobbled_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING id`,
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

    await query(
      `DELETE FROM scrobbles
       WHERE user_id = $1
         AND id NOT IN (
           SELECT id FROM scrobbles
           WHERE user_id = $1
           ORDER BY scrobbled_at DESC, id DESC
           LIMIT $2
         )`,
      [DEFAULT_USER_ID, MAX_HISTORY]
    );

    return rows[0]?.id ?? null;
  } catch (err) {
    console.error('[ERROR] Failed to persist scrobble to PostgreSQL:', err.message);
    return null;
  }
}

async function loadScrobblesFromDb() {
  if (!isDbEnabled()) return [];
  try {
    const { rows } = await query(
      `SELECT id, track_id, original_title, normalized_title, artist, album, album_art, scrobbled_at
       FROM scrobbles
       WHERE user_id = $1
       ORDER BY scrobbled_at DESC, id DESC
       LIMIT $2`,
      [DEFAULT_USER_ID, MAX_HISTORY]
    );
    return rows.map((r) => ({
      dbId: r.id,
      trackId: r.track_id || null,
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

function inferOriginalFromOverrides(normTitle, normArtist, normAlbum) {
  const rules = getAllOverrides();
  const tKey = (normTitle || '').trim().toLowerCase();
  const aKey = (normArtist || '').trim().toLowerCase();
  const alKey = (normAlbum || '').trim().toLowerCase();

  const matched = rules.find((rule) => {
    const targetTitle = (rule.targetTitle || '').trim().toLowerCase();
    const targetArtist = (rule.targetArtist || '').trim().toLowerCase();
    const targetAlbum = (rule.targetAlbum || '').trim().toLowerCase();

    return (
      (targetTitle && targetTitle === tKey) ||
      (targetArtist && targetArtist === aKey) ||
      (targetAlbum && targetAlbum === alKey)
    );
  });

  if (!matched) return null;

  return {
    originalTitle: matched.matchTitle || normTitle,
    originalArtist: matched.matchArtist || normArtist,
  };
}

function isNearDuplicateEntry(prev, next) {
  if (!prev || !next) return false;
  const sameArtist =
    (prev.artist || '').trim().toLowerCase() === (next.artist || '').trim().toLowerCase();
  const sameTitle =
    (prev.normalizedTitle || '').trim().toLowerCase() ===
    (next.normalizedTitle || '').trim().toLowerCase();
  if (!sameArtist || !sameTitle) return false;

  const prevMs = new Date(prev.scrobbledAt).getTime();
  const nextMs = new Date(next.scrobbledAt).getTime();
  if (Number.isNaN(prevMs) || Number.isNaN(nextMs)) return false;

  return Math.abs(prevMs - nextMs) <= 120000;
}

export async function syncScrobblesWithLastFm() {
  try {
    const lfmRecent = await getRecentScrobbles(MAX_HISTORY);
    if (!Array.isArray(lfmRecent)) return { synced: false, total: scrobbleHistory.length };

    lastSyncAtMs = Date.now();

    const prevByKey = new Map();
    for (const item of scrobbleHistory) {
      const key = `${(item.artist || '').trim().toLowerCase()}::${(item.normalizedTitle || '').trim().toLowerCase()}`;
      if (!prevByKey.has(key)) {
        prevByKey.set(key, item);
      }
    }

    const syncedList = [];
    for (const item of lfmRecent.slice(0, MAX_HISTORY)) {
      const normTitle = item.normalizedTitle || item.originalTitle || '';
      const normArtist = item.artist || '';
      const normAlbum = item.album || '';
      const key = `${normArtist.trim().toLowerCase()}::${normTitle.trim().toLowerCase()}`;
      const matchedPrev = prevByKey.get(key);
      const inferred = inferOriginalFromOverrides(
        normTitle,
        normArtist,
        normAlbum || matchedPrev?.album || ''
      );

      const candidate = {
        dbId: matchedPrev?.dbId ?? null,
        trackId: matchedPrev?.trackId ?? null,
        originalTitle:
          matchedPrev?.originalTitle && matchedPrev.originalTitle !== normTitle
            ? matchedPrev.originalTitle
            : inferred?.originalTitle || item.originalTitle || normTitle,
        normalizedTitle: normTitle,
        originalArtist:
          matchedPrev?.originalArtist && matchedPrev.originalArtist !== normArtist
            ? matchedPrev.originalArtist
            : inferred?.originalArtist || normArtist,
        artist: normArtist,
        album: normAlbum || matchedPrev?.album || '',
        albumArt: item.albumArt || matchedPrev?.albumArt || null,
        scrobbledAt: item.scrobbledAt || new Date().toISOString(),
      };

      const prevEntry = syncedList[syncedList.length - 1];
      if (!isNearDuplicateEntry(prevEntry, candidate)) {
        syncedList.push(candidate);
      }
    }

    scrobbleHistory.length = 0;
    scrobbleHistory.push(...syncedList);

    return { synced: true, total: scrobbleHistory.length };
  } catch (err) {
    console.warn('[WARN] Last.fm scrobble sync failed:', err.message);
    return { synced: false, total: scrobbleHistory.length, error: err.message };
  }
}

function getGuardWindowSec(session) {
  return Math.min(Math.max((session.durationSec || 60) * 0.5, 45), 120);
}

// Dynamic guard window: blocks rapid skip/split duplicates without breaking <2m track streaks.
function isDuplicateOfLatestScrobble(session) {
  const artistKey = (session.finalArtist || '').trim().toLowerCase();
  const titleKey = (session.finalTitle || '').trim().toLowerCase();
  const guardWindowSec = getGuardWindowSec(session);

  if (lastCommittedScrobble) {
    const sameCommittedTrack =
      lastCommittedScrobble.artistKey === artistKey &&
      lastCommittedScrobble.titleKey === titleKey;
    const elapsedCommittedSec = (Date.now() - lastCommittedScrobble.committedAtMs) / 1000;
    if (sameCommittedTrack && elapsedCommittedSec >= 0 && elapsedCommittedSec <= guardWindowSec) {
      return true;
    }
  }

  const latest = scrobbleHistory[0];
  if (!latest) return false;

  const latestMs = new Date(latest.scrobbledAt).getTime();
  if (Number.isNaN(latestMs)) return false;

  const elapsedSinceLatestSec = Math.abs(Date.now() - latestMs) / 1000;
  if (elapsedSinceLatestSec > guardWindowSec) return false;

  const sameTrackId =
    session.trackId && latest.trackId && session.trackId === latest.trackId;
  const sameNormalizedMeta =
    (latest.artist || '').trim().toLowerCase() === artistKey &&
    (latest.normalizedTitle || '').trim().toLowerCase() === titleKey;

  return Boolean(sameTrackId || sameNormalizedMeta);
}

// Finalizes the previous track ONLY after it finishes, skips, or stops (provided >= 50% was played).
async function finalizeActiveSession(session) {
  if (!session || session.finalized) return;

  const lockKey = `${session.trackKey}::${session.startedAtSec}`;
  if (finalizingKeys.has(lockKey)) return;

  finalizingKeys.add(lockKey);
  session.finalized = true;

  try {
    const scrobbleThresholdSec = Math.min(session.durationSec * 0.5, 240);
    if (session.durationSec < 30 || session.maxProgressSec < scrobbleThresholdSec) {
      console.log(
        `[SKIPPED] ${session.finalArtist} - ${session.finalTitle} (${Math.floor(
          session.maxProgressSec
        )}s / ${Math.floor(session.durationSec)}s)`
      );
      return;
    }

    if (isDuplicateOfLatestScrobble(session)) {
      const guardWindowSec = getGuardWindowSec(session);
      console.log(
        `[DUPLICATE GUARD] Ignored duplicate scrobble within ${Math.round(guardWindowSec)}s: ${session.finalArtist} - ${session.finalTitle}`
      );
      return;
    }

    await scrobbleTrack({
      artist: session.finalArtist,
      track: session.finalTitle,
      album: session.finalAlbum,
      albumArtist: session.finalAlbumArtist,
      timestampSec: session.startedAtSec,
      durationSec: Math.floor(session.durationSec),
    });

    lastCommittedScrobble = {
      artistKey: (session.finalArtist || '').trim().toLowerCase(),
      titleKey: (session.finalTitle || '').trim().toLowerCase(),
      committedAtMs: Date.now(),
    };

    const historyEntry = {
      trackId: session.trackId,
      originalTitle: session.originalTitle,
      normalizedTitle: session.finalTitle,
      originalArtist: session.originalArtist,
      artist: session.finalArtist,
      album: session.finalAlbum,
      albumArt: session.finalAlbumArt,
      scrobbledAt: new Date().toISOString(),
    };

    const insertedId = await saveScrobbleToDb(historyEntry);
    if (insertedId) {
      historyEntry.dbId = insertedId;
    }

    scrobbleHistory.unshift(historyEntry);
    if (scrobbleHistory.length > MAX_HISTORY) {
      scrobbleHistory.length = MAX_HISTORY;
    }

    console.log(`[SCROBBLED] ${session.finalArtist} - ${session.finalTitle} [${session.finalAlbum}]`);
  } catch (err) {
    console.error('[ERROR] Failed to finalize scrobble:', err.message);
  } finally {
    finalizingKeys.delete(lockKey);
  }
}

async function pollPlayback() {
  if (isPolling) return;
  isPolling = true;

  try {
    if (Date.now() - lastSyncAtMs >= 20000) {
      await syncScrobblesWithLastFm();
    }

    const track = await getCurrentlyPlaying();

    // Playback stopped or paused: finalize previous session if >= 50%, then clear Now Playing.
    if (!track.isPlaying || !track.localizedTitle) {
      if (activeSession) {
        const endedSession = activeSession;
        activeSession = null;
        latestNowPlaying = { isPlaying: false };
        await finalizeActiveSession(endedSession);
      } else {
        latestNowPlaying = { isPlaying: false };
      }
      isInitialBootPoll = false;
      return;
    }

    const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist, finalAlbumArt } =
      await resolveNormalizedTrack(track);

    const trackKey =
      track.trackId ||
      `${(track.localizedArtist || '').trim().toLowerCase()}::${(track.localizedTitle || '').trim().toLowerCase()}`;
    const durationSec = (track.durationMs || 0) / 1000;
    const progressSec = (track.progressMs || 0) / 1000;

    const isDifferentTrack = activeSession && activeSession.trackKey !== trackKey;
    const isLoopReplayed =
      activeSession &&
      !isDifferentTrack &&
      activeSession.maxProgressSec >= Math.min(activeSession.durationSec * 0.5, 240) &&
      progressSec < 15;

    // Track changed or restarted from the beginning: finalize the previous session first.
    if (isDifferentTrack || isLoopReplayed) {
      const finishedSession = activeSession;
      activeSession = null;
      await finalizeActiveSession(finishedSession);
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
      albumArtist: finalAlbumArtist,
      album: finalAlbum,
      progressMs: track.progressMs,
      durationMs: track.durationMs,
      fetchedAtMs: Date.now(),
    };

    if (!activeSession) {
      activeSession = {
        trackKey,
        trackId: track.trackId || null,
        originalTitle: track.localizedTitle,
        originalArtist: track.localizedArtist,
        finalTitle,
        finalArtist,
        finalAlbum,
        finalAlbumArtist,
        finalAlbumArt,
        durationSec,
        maxProgressSec: progressSec,
        startedAtSec: Math.floor((Date.now() - (track.progressMs || 0)) / 1000),
        finalized: false,
      };

      if (!(isInitialBootPoll && isDuplicateOfLatestScrobble(activeSession))) {
        await updateNowPlaying({
          artist: finalArtist,
          track: finalTitle,
          album: finalAlbum,
          albumArtist: finalAlbumArtist,
          durationSec: Math.floor(durationSec),
        });
        console.log(`[NOW PLAYING] ${finalArtist} - ${finalTitle} [${finalAlbum}]`);
      }
    } else {
      activeSession.finalTitle = finalTitle;
      activeSession.finalArtist = finalArtist;
      activeSession.finalAlbum = finalAlbum;
      activeSession.finalAlbumArtist = finalAlbumArtist;
      activeSession.finalAlbumArt = finalAlbumArt;
      if (durationSec > 0) activeSession.durationSec = durationSec;
      if (progressSec > activeSession.maxProgressSec) {
        activeSession.maxProgressSec = progressSec;
      }
    }

    isInitialBootPoll = false;
  } catch (error) {
    console.error('[ERROR] Poller cycle failed:', error.message);
  } finally {
    isPolling = false;
  }
}

export async function startScrobblePoller(intervalMs = 10000) {
  console.log(`[INFO] PurgeFM Auto-Scrobbler started (${intervalMs / 1000}s interval)`);

  const dbHistory = await loadScrobblesFromDb();
  if (dbHistory.length > 0) {
    scrobbleHistory.push(...dbHistory.slice(0, MAX_HISTORY));
    console.log(`[INFO] Loaded ${scrobbleHistory.length} recent scrobbles from PostgreSQL`);
    await syncScrobblesWithLastFm();
  } else {
    try {
      const initialTracks = await getRecentScrobbles(MAX_HISTORY);
      if (initialTracks.length > 0) {
        scrobbleHistory.push(...initialTracks.slice(0, MAX_HISTORY));
        console.log(`[INFO] Loaded ${scrobbleHistory.length} recent scrobbles from Last.fm`);
      }
    } catch (err) {
      console.warn('[WARN] Failed to load initial Last.fm history:', err.message);
    }
  }

  await pollPlayback();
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