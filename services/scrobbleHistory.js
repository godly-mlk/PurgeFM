import { getRecentScrobbles } from './lastfm.js';
import { query, isDbEnabled } from '../db/index.js';
import { inferOriginalFromOverrides } from './metadata.js';
import { cleanStr } from './credentials.js';

export const LOCAL_GRACE_WINDOW_MS = 120000;
export const MAX_HISTORY = 100;

const normKey = (val) => (cleanStr(val) || '').toLowerCase();
const trackKey = (artist, title) => `${normKey(artist)}::${normKey(title)}`;

function toEpochMs(isoOrDate) {
  const ms = new Date(isoOrDate).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * Inserts a committed scrobble into PostgreSQL and trims rows beyond MAX_HISTORY per user.
 * @param {Object} entry
 * @param {string|number} userId
 * @returns {Promise<number|null>} Inserted row ID or null
 */
export async function saveScrobbleToDb(entry, userId) {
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
        cleanStr(entry.trackId),
        cleanStr(entry.originalTitle) || entry.originalTitle,
        cleanStr(entry.normalizedTitle) || entry.normalizedTitle,
        cleanStr(entry.originalArtist) || '',
        cleanStr(entry.artist) || entry.artist,
        cleanStr(entry.album) || '',
        cleanStr(entry.albumArt),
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

/**
 * Loads the most recent MAX_HISTORY scrobbles for a user from PostgreSQL.
 * @param {string|number} userId
 * @returns {Promise<Array<Object>>}
 */
export async function loadScrobblesFromDb(userId) {
  if (!isDbEnabled()) return [];
  try {
    const uid = String(userId);
    const { rows } = await query(
      `SELECT id, track_id, original_title, normalized_title, original_artist, artist, album, album_art, scrobbled_at
       FROM scrobbles
       WHERE user_id = $1
       ORDER BY scrobbled_at DESC, id DESC
       LIMIT $2`,
      [uid, MAX_HISTORY]
    );
    return rows.map((r) => {
      const inferred = inferOriginalFromOverrides(
        r.normalized_title,
        r.artist,
        r.album || '',
        uid
      );
      const origTitle = r.original_title || inferred?.originalTitle || r.normalized_title;
      const origArtist = r.original_artist || inferred?.originalArtist || r.artist;
      const hasChanged = origTitle !== r.normalized_title || origArtist !== r.artist;
      const isPurged = Boolean(inferred || hasChanged);

      return {
        dbId: r.id,
        trackId: cleanStr(r.track_id),
        originalTitle: origTitle,
        normalizedTitle: r.normalized_title,
        originalArtist: origArtist,
        artist: r.artist,
        album: cleanStr(r.album) || '',
        albumArt: cleanStr(r.album_art),
        overridden: Boolean(inferred),
        isPurged,
        scrobbledAt: new Date(r.scrobbled_at).toISOString(),
      };
    });
  } catch (err) {
    console.warn('[WARN] Failed to load scrobbles from PostgreSQL:', err.message);
    return [];
  }
}

/**
 * Deletes a single scrobble entry from PostgreSQL by dbId or composite metadata fallback.
 * @param {Object} removed
 * @param {string|number} userId
 * @returns {Promise<void>}
 */
export async function removeScrobbleFromDb(removed, userId) {
  if (!removed || !isDbEnabled()) return;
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

/**
 * Checks whether two scrobble entries represent the same track within a given time window.
 * @param {Object} a
 * @param {Object} b
 * @param {number} [windowMs]
 * @returns {boolean}
 */
function isSameTrackAndTime(a, b, windowMs = LOCAL_GRACE_WINDOW_MS) {
  if (!a || !b) return false;
  if (normKey(a.artist) !== normKey(b.artist)) return false;
  if (normKey(a.normalizedTitle) !== normKey(b.normalizedTitle)) return false;

  const aMs = new Date(a.scrobbledAt).getTime();
  const bMs = new Date(b.scrobbledAt).getTime();
  if (Number.isNaN(aMs) || Number.isNaN(bMs)) return true;

  return Math.abs(aMs - bMs) <= windowMs;
}

/**
 * Builds a merged history entry from a remote Last.fm track, preserving DB-persisted metadata.
 * @param {Object} item - Last.fm recent track
 * @param {Object|undefined} matchedPrev - Matching in-memory/DB entry
 * @param {string|number} userId
 * @returns {Object}
 */
function buildMergedEntry(item, matchedPrev, userId) {
  const normTitle = cleanStr(item.normalizedTitle) || cleanStr(item.originalTitle) || '';
  const normArtist = cleanStr(item.artist) || '';
  const normAlbum = cleanStr(item.album) || '';
  const inferred = inferOriginalFromOverrides(
    normTitle,
    normArtist,
    normAlbum || matchedPrev?.album || '',
    String(userId)
  );

  const originalTitle =
    matchedPrev?.originalTitle && matchedPrev.originalTitle !== normTitle
      ? matchedPrev.originalTitle
      : inferred?.originalTitle || cleanStr(item.originalTitle) || normTitle;
  const originalArtist =
    matchedPrev?.originalArtist && matchedPrev.originalArtist !== normArtist
      ? matchedPrev.originalArtist
      : inferred?.originalArtist || normArtist;

  const hasChanged = originalTitle !== normTitle || originalArtist !== normArtist;
  const isPurged =
    typeof matchedPrev?.isPurged === 'boolean'
      ? matchedPrev.isPurged
      : Boolean(inferred || hasChanged);

  return {
    dbId: matchedPrev?.dbId ?? null,
    trackId: matchedPrev?.trackId ?? null,
    originalTitle,
    normalizedTitle: normTitle,
    originalArtist,
    artist: normArtist,
    album: normAlbum || matchedPrev?.album || '',
    albumArt: cleanStr(item.albumArt) || matchedPrev?.albumArt || null,
    overridden: Boolean(matchedPrev?.overridden || inferred),
    isPurged,
    scrobbledAt: item.scrobbledAt || new Date().toISOString(),
  };
}

/**
 * Merges remote Last.fm recent tracks with in-memory/DB-persisted scrobbles
 * while preserving DB-backed entries against Last.fm API indexing lag.
 * @param {Object} state - Per-user runtime state
 * @param {string|number} userId
 * @param {Object} [creds]
 * @returns {Promise<{ synced: boolean, total: number, error?: string }>}
 */
export async function mergeLastFmHistory(state, userId, creds = {}) {
  try {
    if (state.scrobbleHistory.length === 0 && isDbEnabled()) {
      const dbRows = await loadScrobblesFromDb(userId);
      if (dbRows.length > 0) {
        state.scrobbleHistory.push(...dbRows);
      }
    }

    const lfmRecent = await getRecentScrobbles(MAX_HISTORY, creds);
    if (!Array.isArray(lfmRecent)) return { synced: false, total: state.scrobbleHistory.length };

    state.lastSyncAtMs = Date.now();

    const prevByKey = new Map();
    for (const item of state.scrobbleHistory) {
      if (!item) continue;
      const artist = item.artist || '';
      const title = item.normalizedTitle || item.originalTitle || '';
      if (!artist && !title) continue;
      const key = trackKey(artist, title);
      if (!prevByKey.has(key)) prevByKey.set(key, item);
    }

    const syncedList = [];
    for (const item of lfmRecent.slice(0, MAX_HISTORY)) {
      if (!item || typeof item !== 'object') continue;
      if (item.nowPlaying || item?.['@attr']?.nowplaying === 'true') continue;

      const artist = typeof item.artist === 'string' ? item.artist.trim() : '';
      const title =
        typeof (item.normalizedTitle || item.originalTitle) === 'string'
          ? (item.normalizedTitle || item.originalTitle).trim()
          : '';
      if (!artist || !title) continue;

      try {
        const key = trackKey(artist, title);
        const safeItem = {
          ...item,
          artist,
          album: typeof item.album === 'string' ? item.album : '',
          originalTitle: typeof item.originalTitle === 'string' ? item.originalTitle : title,
          normalizedTitle: typeof item.normalizedTitle === 'string' ? item.normalizedTitle : title,
        };
        const candidate = buildMergedEntry(safeItem, prevByKey.get(key), userId);
        if (!candidate) continue;

        if (!syncedList.some((existing) => isSameTrackAndTime(existing, candidate))) {
          syncedList.push(candidate);
        }
      } catch (itemErr) {
        console.warn(
          `[WARN] Skipping malformed Last.fm track for user ${userId}:`,
          itemErr.message
        );
      }
    }

    const nowMs = Date.now();
    const preservedLocalEntries = state.scrobbleHistory.filter((localItem) => {
      if (!localItem) return false;
      const localMs = new Date(localItem.scrobbledAt).getTime();
      const isRecentLocal = !Number.isNaN(localMs) && nowMs - localMs <= LOCAL_GRACE_WINDOW_MS;
      if (!isRecentLocal && !localItem.dbId) return false;

      return !syncedList.some((remoteItem) => isSameTrackAndTime(localItem, remoteItem));
    });

    const merged = [...preservedLocalEntries, ...syncedList]
      .sort((a, b) => {
        const bMs = toEpochMs(b?.scrobbledAt);
        const aMs = toEpochMs(a?.scrobbledAt);
        return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
      })
      .slice(0, MAX_HISTORY);

    state.scrobbleHistory.length = 0;
    state.scrobbleHistory.push(...merged);

    return { synced: true, total: state.scrobbleHistory.length };
  } catch (err) {
    console.warn(`[WARN] Last.fm scrobble sync failed for user ${userId}:`, err.message);
    return { synced: false, total: state.scrobbleHistory.length, error: err.message };
  }
}