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
const LOCAL_GRACE_WINDOW_MS = 120000;
const MAX_HISTORY = 30;

const albumArtCache = new Map();
// Isolate per-user runtime state so concurrent users never overwrite each other's playback or history.
const userStates = new Map();

function createUserState(userId) {
  return {
    userId,
    activeSession: null,
    lastSyncAtMs: 0,
    isPolling: false,
    isInitialBootPoll: true,
    historyLoaded: false,
    lastCommittedScrobble: null,
    latestNowPlaying: { isPlaying: false },
    scrobbleHistory: [],
    finalizingKeys: new Set(),
  };
}

function getUserState(userId = DEFAULT_USER_ID) {
  const key = String(userId ?? DEFAULT_USER_ID);
  if (!userStates.has(key)) {
    userStates.set(key, createUserState(key));
  }
  return userStates.get(key);
}

export function getDashboardState(userId = DEFAULT_USER_ID, lastfmUsername = null) {
  const state = getUserState(userId);
  return {
    serverStatus: 'running',
    pollIntervalSec: 10,
    lastfmUsername: lastfmUsername || process.env.LASTFM_USERNAME || 'NSWER4',
    nowPlaying: state.latestNowPlaying,
    history: state.scrobbleHistory,
  };
}

async function resolveOverrideAlbumArt(artist, album, apiKey = null) {
  if (!album) return null;
  const cacheKey = `${(artist || '').trim().toLowerCase()}::${album.trim().toLowerCase()}`;
  if (albumArtCache.has(cacheKey)) {
    return albumArtCache.get(cacheKey);
  }

  let coverUrl = null;
  const resolvedApiKey = apiKey || process.env.LASTFM_API_KEY;

  if (resolvedApiKey && artist) {
    try {
      const lfmUrl = `https://ws.audioscrobbler.com/2.0/?method=album.getinfo&api_key=${encodeURIComponent(
        resolvedApiKey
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

export async function resolveNormalizedTrack(track, creds = {}) {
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
      finalAlbum,
      creds.lastfm_api_key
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

async function saveScrobbleToDb(entry, userId = DEFAULT_USER_ID) {
  if (!isDbEnabled()) return null;
  try {
    const { rows } = await query(
      `INSERT INTO scrobbles (
        user_id, track_id, original_title, normalized_title,
        original_artist, artist, album, album_art, scrobbled_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING id`,
      [
        String(userId),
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
      [String(userId), MAX_HISTORY]
    );

    return rows[0]?.id ?? null;
  } catch (err) {
    console.error('[ERROR] Failed to persist scrobble to PostgreSQL:', err.message);
    return null;
  }
}

async function loadScrobblesFromDb(userId = DEFAULT_USER_ID) {
  if (!isDbEnabled()) return [];
  try {
    const { rows } = await query(
      `SELECT id, track_id, original_title, normalized_title, artist, album, album_art, scrobbled_at
       FROM scrobbles
       WHERE user_id = $1
       ORDER BY scrobbled_at DESC, id DESC
       LIMIT $2`,
      [String(userId), MAX_HISTORY]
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

  return Math.abs(prevMs - nextMs) <= LOCAL_GRACE_WINDOW_MS;
}

function matchesEntryWithinWindow(a, b, windowMs = LOCAL_GRACE_WINDOW_MS) {
  if (!a || !b) return false;
  const sameArtist =
    (a.artist || '').trim().toLowerCase() === (b.artist || '').trim().toLowerCase();
  const sameTitle =
    (a.normalizedTitle || '').trim().toLowerCase() ===
    (b.normalizedTitle || '').trim().toLowerCase();
  if (!sameArtist || !sameTitle) return false;

  const aMs = new Date(a.scrobbledAt).getTime();
  const bMs = new Date(b.scrobbledAt).getTime();
  if (Number.isNaN(aMs) || Number.isNaN(bMs)) return true;

  return Math.abs(aMs - bMs) <= windowMs;
}

export async function syncScrobblesWithLastFm(userId = DEFAULT_USER_ID, creds = {}) {
  const state = getUserState(userId);
  try {
    const lfmRecent = await getRecentScrobbles(MAX_HISTORY, creds);
    if (!Array.isArray(lfmRecent)) return { synced: false, total: state.scrobbleHistory.length };

    state.lastSyncAtMs = Date.now();

    const prevByKey = new Map();
    for (const item of state.scrobbleHistory) {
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

    // Preserve DB-persisted or recent local scrobbles so Last.fm API lag or title mismatches never wipe them.
    const nowMs = Date.now();
    const preservedLocalEntries = state.scrobbleHistory.filter((localItem) => {
      const localMs = new Date(localItem.scrobbledAt).getTime();
      const isRecentLocal = !Number.isNaN(localMs) && nowMs - localMs <= LOCAL_GRACE_WINDOW_MS;
      const isPersistedInDb = Boolean(localItem.dbId);

      if (!isRecentLocal && !isPersistedInDb) {
        return false;
      }

      return !syncedList.some((remoteItem) =>
        matchesEntryWithinWindow(localItem, remoteItem, LOCAL_GRACE_WINDOW_MS)
      );
    });

    const merged = [...preservedLocalEntries, ...syncedList]
      .sort((a, b) => new Date(b.scrobbledAt).getTime() - new Date(a.scrobbledAt).getTime())
      .slice(0, MAX_HISTORY);

    state.scrobbleHistory.length = 0;
    state.scrobbleHistory.push(...merged);

    return { synced: true, total: state.scrobbleHistory.length };
  } catch (err) {
    console.warn(`[WARN] Last.fm scrobble sync failed for user ${userId}:`, err.message);
    return { synced: false, total: state.scrobbleHistory.length, error: err.message };
  }
}

function getGuardWindowSec(session) {
  return Math.min(Math.max((session.durationSec || 60) * 0.5, 45), 120);
}

// Use a dynamic window so rapid skip/split events deduplicate without breaking <2m track streaks.
function isDuplicateOfLatestScrobble(state, session) {
  const artistKey = (session.finalArtist || '').trim().toLowerCase();
  const titleKey = (session.finalTitle || '').trim().toLowerCase();
  const guardWindowSec = getGuardWindowSec(session);

  if (state.lastCommittedScrobble) {
    const sameCommittedTrack =
      state.lastCommittedScrobble.artistKey === artistKey &&
      state.lastCommittedScrobble.titleKey === titleKey;
    const elapsedCommittedSec = (Date.now() - state.lastCommittedScrobble.committedAtMs) / 1000;
    if (sameCommittedTrack && elapsedCommittedSec >= 0 && elapsedCommittedSec <= guardWindowSec) {
      return true;
    }
  }

  const latest = state.scrobbleHistory[0];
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

async function finalizeActiveSession(userId, creds, session) {
  const state = getUserState(userId);
  if (!session || session.finalized) return;

  const lockKey = `${session.trackKey}::${session.startedAtSec}`;
  if (state.finalizingKeys.has(lockKey)) return;

  state.finalizingKeys.add(lockKey);
  session.finalized = true;

  try {
    const scrobbleThresholdSec = Math.min(session.durationSec * 0.5, 240);
    if (session.durationSec < 30 || session.maxProgressSec < scrobbleThresholdSec) {
      console.log(
        `[SKIPPED] [user=${userId}] ${session.finalArtist} - ${session.finalTitle} (${Math.floor(
          session.maxProgressSec
        )}s / ${Math.floor(session.durationSec)}s)`
      );
      return;
    }

    if (isDuplicateOfLatestScrobble(state, session)) {
      const guardWindowSec = getGuardWindowSec(session);
      console.log(
        `[DUPLICATE GUARD] [user=${userId}] Ignored duplicate scrobble within ${Math.round(guardWindowSec)}s: ${session.finalArtist} - ${session.finalTitle}`
      );
      return;
    }

    const scrobbleResult = await scrobbleTrack(
      {
        artist: session.finalArtist,
        track: session.finalTitle,
        album: session.finalAlbum,
        albumArtist: session.finalAlbumArtist,
        timestampSec: session.startedAtSec,
        durationSec: Math.floor(session.durationSec),
      },
      creds
    );

    if (scrobbleResult?.deduped) {
      console.log(
        `[COOLDOWN DEDUPED] [user=${userId}] Skipped burst scrobble for ${session.finalArtist} - ${session.finalTitle}`
      );
      return;
    }

    state.lastCommittedScrobble = {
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

    const insertedId = await saveScrobbleToDb(historyEntry, userId);
    if (insertedId) {
      historyEntry.dbId = insertedId;
    }

    state.scrobbleHistory.unshift(historyEntry);
    if (state.scrobbleHistory.length > MAX_HISTORY) {
      state.scrobbleHistory.length = MAX_HISTORY;
    }

    console.log(
      `[SCROBBLED] [user=${userId}] ${session.finalArtist} - ${session.finalTitle} [${session.finalAlbum}]`
    );
  } catch (err) {
    console.error(`[ERROR] Failed to finalize scrobble for user ${userId}:`, err.message);
  } finally {
    state.finalizingKeys.delete(lockKey);
  }
}

async function resolveUserCredentials(userId, credentialsService) {
  if (!credentialsService || userId === DEFAULT_USER_ID) {
    return { user_id: userId };
  }
  const creds = await credentialsService.getByUserId(userId);
  return creds ? { ...creds, user_id: userId } : { user_id: userId };
}

export async function pollUserPlayback(userId = DEFAULT_USER_ID, credentialsService = null) {
  const state = getUserState(userId);
  if (state.isPolling) return;
  state.isPolling = true;

  try {
    const creds = await resolveUserCredentials(userId, credentialsService);

    if (Date.now() - state.lastSyncAtMs >= 20000) {
      await syncScrobblesWithLastFm(userId, creds);
    }

    const track = await getCurrentlyPlaying(creds, credentialsService);

    // Clear Now Playing once playback stops or pauses so stale status does not linger.
    if (!track.isPlaying || !track.localizedTitle) {
      if (state.activeSession) {
        const endedSession = state.activeSession;
        state.activeSession = null;
        state.latestNowPlaying = { isPlaying: false };
        await finalizeActiveSession(userId, creds, endedSession);
      } else {
        state.latestNowPlaying = { isPlaying: false };
      }
      state.isInitialBootPoll = false;
      return;
    }

    const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist, finalAlbumArt } =
      await resolveNormalizedTrack(track, creds);

    const trackKey =
      track.trackId ||
      `${(track.localizedArtist || '').trim().toLowerCase()}::${(track.localizedTitle || '').trim().toLowerCase()}`;
    const durationSec = (track.durationMs || 0) / 1000;
    const progressSec = (track.progressMs || 0) / 1000;

    const isDifferentTrack = state.activeSession && state.activeSession.trackKey !== trackKey;
    const isLoopReplayed =
      state.activeSession &&
      !isDifferentTrack &&
      state.activeSession.maxProgressSec >= Math.min(state.activeSession.durationSec * 0.5, 240) &&
      progressSec < 15;

    // Finalize the prior track before starting a new session so its played duration stays accurate.
    if (isDifferentTrack || isLoopReplayed) {
      const finishedSession = state.activeSession;
      state.activeSession = null;
      await finalizeActiveSession(userId, creds, finishedSession);
    }

    state.latestNowPlaying = {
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

    if (!state.activeSession) {
      state.activeSession = {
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

      if (!(state.isInitialBootPoll && isDuplicateOfLatestScrobble(state, state.activeSession))) {
        await updateNowPlaying(
          {
            artist: finalArtist,
            track: finalTitle,
            album: finalAlbum,
            albumArtist: finalAlbumArtist,
            durationSec: Math.floor(durationSec),
          },
          creds
        );
        console.log(
          `[NOW PLAYING] [user=${userId}] ${finalArtist} - ${finalTitle} [${finalAlbum}]`
        );
      }
    } else {
      state.activeSession.finalTitle = finalTitle;
      state.activeSession.finalArtist = finalArtist;
      state.activeSession.finalAlbum = finalAlbum;
      state.activeSession.finalAlbumArtist = finalAlbumArtist;
      state.activeSession.finalAlbumArt = finalAlbumArt;
      if (durationSec > 0) state.activeSession.durationSec = durationSec;
      if (progressSec > state.activeSession.maxProgressSec) {
        state.activeSession.maxProgressSec = progressSec;
      }
    }

    state.isInitialBootPoll = false;
  } catch (error) {
    console.error(`[ERROR] Poller cycle failed for user ${userId}:`, error.message);
  } finally {
    state.isPolling = false;
  }
}

async function bootstrapUserHistory(userId, credentialsService) {
  const state = getUserState(userId);
  if (state.historyLoaded) return;
  state.historyLoaded = true;

  const creds = await resolveUserCredentials(userId, credentialsService);
  const dbHistory = await loadScrobblesFromDb(userId);
  if (dbHistory.length > 0) {
    state.scrobbleHistory.push(...dbHistory.slice(0, MAX_HISTORY));
    console.log(
      `[INFO] Loaded ${state.scrobbleHistory.length} recent scrobbles from PostgreSQL (user=${userId})`
    );
    await syncScrobblesWithLastFm(userId, creds);
  } else {
    try {
      const initialTracks = await getRecentScrobbles(MAX_HISTORY, creds);
      if (initialTracks.length > 0) {
        state.scrobbleHistory.push(...initialTracks.slice(0, MAX_HISTORY));
        console.log(
          `[INFO] Loaded ${state.scrobbleHistory.length} recent scrobbles from Last.fm (user=${userId})`
        );
      }
    } catch (err) {
      console.warn(`[WARN] Failed to load initial Last.fm history (user=${userId}):`, err.message);
    }
  }
}

export async function startScrobblePoller(
  intervalMs = 10000,
  { userId = null, credentialsService = null } = {}
) {
  const runCycle = async () => {
    // Explicit single-user mode
    if (userId) {
      await bootstrapUserHistory(userId, credentialsService);
      await pollUserPlayback(userId, credentialsService);
      return;
    }

    // Multi-user DB mode: iterate all users with connected Spotify tokens
    let targetUserIds = [];
    if (isDbEnabled() && typeof credentialsService?.getConnectedUserIds === 'function') {
      try {
        targetUserIds = await credentialsService.getConnectedUserIds();
      } catch (err) {
        console.error('[ERROR] Failed to fetch connected user IDs:', err.message);
      }
    }

    // Fallback to legacy single-user env mode when no DB users exist and env token is set
    if (targetUserIds.length === 0 && process.env.SPOTIFY_REFRESH_TOKEN) {
      targetUserIds = [DEFAULT_USER_ID];
    }

    await Promise.allSettled(
      targetUserIds.map(async (uid) => {
        await bootstrapUserHistory(uid, credentialsService);
        await pollUserPlayback(uid, credentialsService);
      })
    );
  };

  console.log(
    `[INFO] PurgeFM Auto-Scrobbler started (${intervalMs / 1000}s interval, multi-user=${!userId})`
  );

  await runCycle();
  return setInterval(runCycle, intervalMs);
}

export async function deleteScrobbleByIndex(index, userId = DEFAULT_USER_ID) {
  const state = getUserState(userId);
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= state.scrobbleHistory.length) {
    return { deleted: false, total: state.scrobbleHistory.length };
  }

  const [removed] = state.scrobbleHistory.splice(idx, 1);

  if (removed && isDbEnabled()) {
    try {
      if (removed.dbId) {
        await query(`DELETE FROM scrobbles WHERE id = $1 AND user_id = $2`, [
          removed.dbId,
          String(userId),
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
          [String(userId), removed.artist, removed.normalizedTitle, removed.scrobbledAt]
        );
      }
    } catch (err) {
      console.error('[ERROR] Failed to delete scrobble from PostgreSQL:', err.message);
    }
  }

  return { deleted: true, total: state.scrobbleHistory.length };
}