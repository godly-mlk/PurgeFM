import { scrobbleTrack, getRecentScrobbles } from './lastfm.js';
import { cleanStr } from './credentials.js';
import {
  MAX_HISTORY,
  saveScrobbleToDb,
  loadScrobblesFromDb,
  removeScrobbleFromDb,
  mergeLastFmHistory,
} from './scrobbleHistory.js';

export const DEFAULT_USER_ID = 'default';
const LOCK_RELEASE_DELAY_MS = 30000;
const userStates = new Map();
const normKey = (val) => (cleanStr(val) || '').toLowerCase();

/**
 * Initializes isolated runtime playback and history state for a single user.
 * @param {string} userId
 * @returns {Object}
 */
function createUserState(userId) {
  return {
    userId,
    activeSession: null,
    lastSyncAtMs: 0,
    isPolling: false,
    isInitialBootPoll: true,
    historyLoaded: false,
    bootstrapPromise: null,
    lastCommittedScrobble: null,
    latestNowPlaying: { isPlaying: false },
    scrobbleHistory: [],
    finalizingKeys: new Set(),
  };
}

/**
 * Retrieves (or lazily creates) runtime state for a given user ID.
 * @param {string|number} [userId]
 * @returns {Object}
 */
export function getUserState(userId = DEFAULT_USER_ID) {
  const key = cleanStr(String(userId ?? DEFAULT_USER_ID)) || DEFAULT_USER_ID;
  if (!userStates.has(key)) {
    userStates.set(key, createUserState(key));
  }
  return userStates.get(key);
}

/**
 * Returns the dashboard API payload (Now Playing + Scrobble History) for a user.
 * @param {string|number} [userId]
 * @param {string|null} [lastfmUsername]
 * @returns {Object}
 */
export function getDashboardState(userId = DEFAULT_USER_ID, lastfmUsername = null) {
  const state = getUserState(userId);
  return {
    serverStatus: 'running',
    pollIntervalSec: 10,
    lastfmUsername: cleanStr(lastfmUsername) || cleanStr(process.env.LASTFM_USERNAME) || null,
    nowPlaying: state.latestNowPlaying,
    history: state.scrobbleHistory,
  };
}

/**
 * Synchronizes a user's scrobble history with Last.fm.
 * @param {string|number} [userId]
 * @param {Object} [creds]
 * @returns {Promise<{ synced: boolean, total: number, error?: string }>}
 */
export async function syncScrobblesWithLastFm(userId = DEFAULT_USER_ID, creds = {}) {
  const state = getUserState(userId);
  return mergeLastFmHistory(state, userId, creds);
}

/**
 * Loads initial scrobble history from PostgreSQL (or Last.fm fallback) once per server boot.
 * @param {string|number} userId
 * @param {Object} creds
 * @returns {Promise<void>}
 */
export async function bootstrapUserHistory(userId, creds) {
  const state = getUserState(userId);
  if (state.historyLoaded) return;
  if (state.bootstrapPromise) return state.bootstrapPromise;

  state.bootstrapPromise = (async () => {
    const dbHistory = await loadScrobblesFromDb(userId);
    if (dbHistory.length > 0) {
      state.scrobbleHistory.splice(0, state.scrobbleHistory.length, ...dbHistory.slice(0, MAX_HISTORY));
      console.log(
        `[INFO] Loaded ${state.scrobbleHistory.length} recent scrobbles from PostgreSQL (user=${userId})`
      );
      await syncScrobblesWithLastFm(userId, creds);
      state.historyLoaded = true;
      return;
    }

    try {
      const initialTracks = await getRecentScrobbles(MAX_HISTORY, creds);
      if (initialTracks.length > 0) {
        state.scrobbleHistory.splice(
          0,
          state.scrobbleHistory.length,
          ...initialTracks.slice(0, MAX_HISTORY)
        );
        console.log(
          `[INFO] Loaded ${state.scrobbleHistory.length} recent scrobbles from Last.fm (user=${userId})`
        );
      }
    } catch (err) {
      console.warn(`[WARN] Failed to load initial Last.fm history (user=${userId}):`, err.message);
    } finally {
      state.historyLoaded = true;
      state.bootstrapPromise = null;
    }
  })();

  return state.bootstrapPromise;
}

/**
 * Computes the duplicate-guard time window for a session based on its duration.
 * @param {Object} session
 * @returns {number}
 */
function getGuardWindowSec(session) {
  return Math.min(Math.max((session.durationSec || 60) * 0.5, 45), 120);
}

/**
 * Prevents duplicate scrobbles when rapid skips, restarts, or server restarts occur.
 * @param {Object} state
 * @param {Object} session
 * @returns {boolean}
 */
export function isDuplicateOfLatestScrobble(state, session) {
  const artistKey = normKey(session.finalArtist);
  const titleKey = normKey(session.finalTitle);
  const guardWindowSec = getGuardWindowSec(session);

  if (state.lastCommittedScrobble) {
    const sameTrack =
      state.lastCommittedScrobble.artistKey === artistKey &&
      state.lastCommittedScrobble.titleKey === titleKey;
    const elapsedSec = (Date.now() - state.lastCommittedScrobble.committedAtMs) / 1000;
    if (sameTrack && elapsedSec >= 0 && elapsedSec <= guardWindowSec) {
      return true;
    }
  }

  const latest = state.scrobbleHistory[0];
  if (!latest) return false;

  const latestMs = new Date(latest.scrobbledAt).getTime();
  if (Number.isNaN(latestMs)) return false;

  if (Math.abs(Date.now() - latestMs) / 1000 > guardWindowSec) return false;

  const sameTrackId =
    session.trackId && latest.trackId && session.trackId === latest.trackId;
  const sameNormalizedMeta =
    normKey(latest.artist) === artistKey && normKey(latest.normalizedTitle) === titleKey;

  return Boolean(sameTrackId || sameNormalizedMeta);
}

/**
 * Builds the in-memory history entry for a finalized session.
 * @param {Object} session
 * @returns {Object}
 */
function buildHistoryEntry(session) {
  return {
    trackId: cleanStr(session.trackId),
    originalTitle: session.originalTitle,
    normalizedTitle: session.finalTitle,
    originalArtist: session.originalArtist,
    artist: session.finalArtist,
    album: session.finalAlbum,
    albumArt: cleanStr(session.finalAlbumArt),
    overridden: Boolean(session.overridden),
    isPurged: Boolean(session.isPurged),
    scrobbledAt: new Date().toISOString(),
  };
}

/**
 * Finalizes an ended or looped playback session: validates the 50% (or 4m) threshold,
 * submits the scrobble to Last.fm, persists it to PostgreSQL, and updates in-memory history.
 * @param {string|number} userId
 * @param {Object} creds
 * @param {Object} session
 * @returns {Promise<void>}
 */
export async function finalizeActiveSession(userId, creds, session) {
  const state = getUserState(userId);
  if (!session || session.finalized) return;

  const lockKey = `${session.trackKey}::${session.startedAtSec}`;
  if (state.finalizingKeys.has(lockKey)) return;

  state.finalizingKeys.add(lockKey);

  try {
    const scrobbleThresholdSec = Math.min(session.durationSec * 0.5, 240);
    if (session.durationSec < 30 || session.maxProgressSec < scrobbleThresholdSec) {
      session.finalized = true;
      console.log(
        `[SKIPPED] [user=${userId}] ${session.finalArtist} - ${session.finalTitle} (${Math.floor(
          session.maxProgressSec
        )}s / ${Math.floor(session.durationSec)}s)`
      );
      return;
    }

    if (isDuplicateOfLatestScrobble(state, session)) {
      session.finalized = true;
      console.log(
        `[DUPLICATE GUARD] [user=${userId}] Ignored duplicate scrobble within ${Math.round(
          getGuardWindowSec(session)
        )}s: ${session.finalArtist} - ${session.finalTitle}`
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

    session.finalized = true;

    if (!scrobbleResult?.accepted) {
      if (scrobbleResult?.deduped) {
        console.log(
          `[COOLDOWN DEDUPED] [user=${userId}] Skipped burst scrobble for ${session.finalArtist} - ${session.finalTitle}`
        );
      }
      return;
    }

    state.lastCommittedScrobble = {
      artistKey: normKey(session.finalArtist),
      titleKey: normKey(session.finalTitle),
      committedAtMs: Date.now(),
    };

    const historyEntry = buildHistoryEntry(session);
    const insertedId = await saveScrobbleToDb(historyEntry, userId);
    if (insertedId) historyEntry.dbId = insertedId;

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
    setTimeout(() => {
      state.finalizingKeys.delete(lockKey);
    }, LOCK_RELEASE_DELAY_MS).unref?.();
  }
}

/**
 * Removes a scrobble entry by dashboard list index from both memory and PostgreSQL.
 * @param {number|string} index
 * @param {string|number} [userId]
 * @returns {Promise<{ deleted: boolean, total: number }>}
 */
export async function deleteScrobbleByIndex(index, userId = DEFAULT_USER_ID) {
  const state = getUserState(userId);
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= state.scrobbleHistory.length) {
    return { deleted: false, total: state.scrobbleHistory.length };
  }

  const [removed] = state.scrobbleHistory.splice(idx, 1);
  await removeScrobbleFromDb(removed, userId);

  return { deleted: true, total: state.scrobbleHistory.length };
}