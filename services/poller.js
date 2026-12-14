import { getCurrentlyPlaying } from './spotify.js';
import { updateNowPlaying } from './lastfm.js';
import { isDbEnabled } from '../db/index.js';
import { cleanStr } from './credentials.js';
import { resolveNormalizedTrack } from './metadata.js';
import {
  DEFAULT_USER_ID,
  getUserState,
  finalizeActiveSession,
  bootstrapUserHistory,
  isDuplicateOfLatestScrobble,
  syncScrobblesWithLastFm,
} from './sessionManager.js';

// Re-export so existing route imports of these symbols stay unchanged.
export {
  getDashboardState,
  syncScrobblesWithLastFm,
  deleteScrobbleByIndex,
} from './sessionManager.js';
export { resolveNormalizedTrack } from './metadata.js';

/**
 * Loads per-user Spotify/Last.fm credentials when a credentials service is available.
 * @param {string|number} userId
 * @param {Object|null} credentialsService
 * @returns {Promise<Object>}
 */
async function resolveUserCredentials(userId, credentialsService) {
  if (!credentialsService || userId === DEFAULT_USER_ID) {
    return { user_id: userId };
  }
  const creds = await credentialsService.getByUserId(userId);
  return creds ? { ...creds, user_id: userId } : { user_id: userId };
}

/**
 * Evaluates whether a track's metadata changed after normalization or custom override rules.
 * @param {Object} track - Raw Spotify track
 * @param {Object} normalized - Normalized track fields
 * @returns {boolean}
 */
function computeIsPurged(track, normalized) {
  if (!normalized) return false;
  const origAlbum = cleanStr(track.album) || '';
  return (
    normalized.finalTitle !== track.localizedTitle ||
    normalized.finalArtist !== track.localizedArtist ||
    normalized.finalAlbum !== origAlbum
  );
}

/**
 * Builds the dashboard Now Playing payload from a normalized track.
 * @param {Object} track - Raw Spotify track
 * @param {Object} normalized - Normalized track fields
 * @returns {Object}
 */
function buildNowPlaying(track, normalized) {
  const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist, finalAlbumArt, overridden } =
    normalized;
  const progressMs = Math.max(0, Number(track.progressMs) || 0);
  const durationMs = Math.max(0, Number(track.durationMs) || 0);

  return {
    isPlaying: true,
    overridden: Boolean(overridden),
    isPurged: computeIsPurged(track, normalized),
    albumArt: finalAlbumArt,
    originalTitle: track.localizedTitle,
    originalArtist: track.localizedArtist,
    originalAlbum: cleanStr(track.album) || '',
    normalizedTitle: finalTitle,
    normalizedArtist: finalArtist,
    normalizedAlbum: finalAlbum,
    albumArtist: finalAlbumArtist,
    album: finalAlbum,
    progressMs,
    durationMs,
    fetchedAtMs: Date.now(),
  };
}

/**
 * Creates a new active playback session from a normalized track.
 * @param {Object} track - Raw Spotify track
 * @param {Object} normalized - Normalized track fields
 * @param {string} trackKey
 * @returns {Object}
 */
function createSession(track, normalized, trackKey) {
  const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist, finalAlbumArt, overridden } =
    normalized;
  const progressMs = Math.max(0, Number(track.progressMs) || 0);
  const durationMs = Math.max(0, Number(track.durationMs) || 0);
  const progressSec = progressMs / 1000;

  return {
    trackKey,
    trackId: cleanStr(track.trackId),
    originalTitle: track.localizedTitle,
    originalArtist: track.localizedArtist,
    finalTitle,
    finalArtist,
    finalAlbum,
    finalAlbumArtist,
    finalAlbumArt,
    overridden: Boolean(overridden),
    isPurged: computeIsPurged(track, normalized),
    durationSec: durationMs / 1000,
    maxProgressSec: progressSec,
    startedAtSec: Math.floor((Date.now() - progressMs) / 1000),
    finalized: false,
  };
}

/**
 * Refreshes a live session's metadata/progress as playback continues.
 * @param {Object} track - Raw Spotify track
 * @param {Object} session
 * @param {Object} normalized
 * @param {number} durationSec
 * @param {number} progressSec
 * @returns {void}
 */
function refreshSession(track, session, normalized, durationSec, progressSec) {
  session.finalTitle = normalized.finalTitle;
  session.finalArtist = normalized.finalArtist;
  session.finalAlbum = normalized.finalAlbum;
  session.finalAlbumArtist = normalized.finalAlbumArtist;
  session.finalAlbumArt = normalized.finalAlbumArt;
  session.overridden = Boolean(normalized.overridden);
  session.isPurged = computeIsPurged(track, normalized);
  if (durationSec > 0) session.durationSec = durationSec;
  if (progressSec > session.maxProgressSec) session.maxProgressSec = progressSec;
}

/**
 * Executes a single playback polling cycle for one user:
 * syncs history, checks Spotify playback, updates Now Playing, and finalizes ended tracks.
 * @param {string|number} [userId]
 * @param {Object|null} [credentialsService]
 * @returns {Promise<void>}
 */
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

    if (!track.isPlaying || !cleanStr(track.localizedTitle)) {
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

    const normalized = await resolveNormalizedTrack(track, creds);
    const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist } = normalized;

    const trackKey =
      cleanStr(track.trackId) ||
      `${(cleanStr(track.localizedArtist) || '').toLowerCase()}::${(cleanStr(track.localizedTitle) || '').toLowerCase()}`;
    const durationSec = Math.max(0, Number(track.durationMs) || 0) / 1000;
    const progressSec = Math.max(0, Number(track.progressMs) || 0) / 1000;

    const isDifferentTrack = state.activeSession && state.activeSession.trackKey !== trackKey;
    const isLoopReplayed =
      state.activeSession &&
      !isDifferentTrack &&
      state.activeSession.maxProgressSec >= Math.min(state.activeSession.durationSec * 0.5, 240) &&
      progressSec < 15;

    if (isDifferentTrack || isLoopReplayed) {
      const finishedSession = state.activeSession;
      state.activeSession = null;
      await finalizeActiveSession(userId, creds, finishedSession);
    }

    state.latestNowPlaying = buildNowPlaying(track, normalized);

    if (!state.activeSession) {
      state.activeSession = createSession(track, normalized, trackKey);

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
      refreshSession(track, state.activeSession, normalized, durationSec, progressSec);
    }

    state.isInitialBootPoll = false;
  } catch (error) {
    console.error(`[ERROR] Poller cycle failed for user ${userId}:`, error.message);
  } finally {
    state.isPolling = false;
  }
}

/**
 * Starts the recurring background auto-scrobbler loop across all connected users (or a single user).
 * @param {number} [intervalMs]
 * @param {{ userId?: string|number|null, credentialsService?: Object|null }} [options]
 * @returns {Promise<NodeJS.Timeout>}
 */
export async function startScrobblePoller(
  intervalMs = 10000,
  { userId = null, credentialsService = null } = {}
) {
  let isRunningCycle = false;

  const runCycle = async () => {
    if (isRunningCycle) return;
    isRunningCycle = true;

    try {
      if (userId) {
        const creds = await resolveUserCredentials(userId, credentialsService);
        await bootstrapUserHistory(userId, creds);
        await pollUserPlayback(userId, credentialsService);
        return;
      }

      let targetUserIds = [];
      if (isDbEnabled() && typeof credentialsService?.getConnectedUserIds === 'function') {
        try {
          targetUserIds = await credentialsService.getConnectedUserIds();
        } catch (err) {
          console.error('[ERROR] Failed to fetch connected user IDs:', err.message);
        }
      }

      if (targetUserIds.length === 0 && cleanStr(process.env.SPOTIFY_REFRESH_TOKEN)) {
        targetUserIds = [DEFAULT_USER_ID];
      }

      await Promise.allSettled(
        targetUserIds.map(async (uid) => {
          const creds = await resolveUserCredentials(uid, credentialsService);
          await bootstrapUserHistory(uid, creds);
          await pollUserPlayback(uid, credentialsService);
        })
      );
    } finally {
      isRunningCycle = false;
    }
  };

  console.log(
    `[INFO] PurgeFM Auto-Scrobbler started (${intervalMs / 1000}s interval, multi-user=${!userId})`
  );

  await runCycle();
  return setInterval(() => {
    runCycle().catch((err) => {
      console.error('[ERROR] Unhandled scrobbler interval error:', err.message);
    });
  }, intervalMs);
}