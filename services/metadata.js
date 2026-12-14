import { getGlobalTrackTitle } from './spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './musicbrainz.js';
import { findMatchingOverride, getAllOverrides } from './overrides.js';
import { cleanStr } from './credentials.js';

// Absolute art URL from Last.fm's placeholder cover; treated as "unknown".
const LASTFM_PLACEHOLDER_MARKER = '2a96cbd8b46e442fc41c2b86b821562f';
const KOREAN_RANGE = /[가-힣]/;
const ART_LOOKUP_TIMEOUT_MS = 6000;
const MAX_ART_CACHE_ENTRIES = 500;
const albumArtCache = new Map();

const REMASTER_META_TAIL =
  '(?:\\d{4}\\s+)?remaster(?:ed)?(?:\\s+(?:version|edition|mix|remaster|remastered|take|track))?';
const REMASTER_BRACKET_RE = new RegExp(
  `\\s*[\\(\\[][^\\)\\]]*\\b${REMASTER_META_TAIL}\\b[^\\)\\]]*[\\)\\]]`,
  'gi'
);
const REMASTER_HYPHEN_TAIL_RE = new RegExp(
  `\\s*[-–—]\\s*${REMASTER_META_TAIL}(?=\\s*(?:[\\(\\[]|$))`,
  'gi'
);
const REMASTER_STANDALONE_RE = new RegExp(`\\bremaster(?:ed)?\\b`, 'gi');
const EMPTY_BRACKETS_RE = /\(\s*\)|\[\s*\]/g;
const TRAILING_HYPHEN_RE = /\s*[-–—]+\s*$/g;

const hasKorean = (value) => KOREAN_RANGE.test(value || '');
const artCacheKey = (artist, album) => `${(artist || '').toLowerCase()}::${album.toLowerCase()}`;

function setBoundedArtCache(key, value) {
  if (!value) return; // Avoid permanently caching transient lookup misses
  if (albumArtCache.size >= MAX_ART_CACHE_ENTRIES) {
    const oldestKey = albumArtCache.keys().next().value;
    if (oldestKey !== undefined) albumArtCache.delete(oldestKey);
  }
  albumArtCache.set(key, value);
}

/**
 * Strips "remaster" / "remastered" tags and surrounding suffixes from a track title.
 * @param {string} title
 * @returns {string}
 */
function stripRemasterTags(title) {
  if (typeof title !== 'string' || !title.trim()) return title || '';

  const cleaned = title
    .replace(REMASTER_BRACKET_RE, ' ')
    .replace(REMASTER_HYPHEN_TAIL_RE, ' ')
    .replace(REMASTER_STANDALONE_RE, ' ')
    .replace(EMPTY_BRACKETS_RE, ' ')
    .replace(TRAILING_HYPHEN_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return cleaned || title.trim();
}

/**
 * Picks the best available image URL from a Last.fm album.getinfo image array.
 * @param {Array<{ size?: string, '#text'?: string }>} [images]
 * @returns {string}
 */
function pickLastFmImage(images = []) {
  const sorted = Array.isArray(images) ? images : [];
  const picked =
    sorted.find((img) => img.size === 'extralarge')?.['#text'] ||
    sorted.find((img) => img.size === 'large')?.['#text'] ||
    '';
  return picked.includes(LASTFM_PLACEHOLDER_MARKER) ? '' : picked;
}

/**
 * Looks up album cover art via Last.fm album.getinfo, returning null when not found.
 * @param {string} artist
 * @param {string} album
 * @param {string} apiKey
 * @returns {Promise<string|null>}
 */
async function lookupLastFmAlbumArt(artist, album, apiKey) {
  if (!apiKey || !artist) return null;
  try {
    const url = `https://ws.audioscrobbler.com/2.0/?method=album.getinfo&api_key=${encodeURIComponent(
      apiKey
    )}&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(album)}&format=json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(ART_LOOKUP_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = await res.json();
    return pickLastFmImage(data?.album?.image) || null;
  } catch (err) {
    console.warn('[WARN] Last.fm album art lookup failed:', err.message);
    return null;
  }
}

/**
 * Looks up album cover art via the iTunes Search API, returning null when not found.
 * @param {string} artist
 * @param {string} album
 * @returns {Promise<string|null>}
 */
async function lookupItunesAlbumArt(artist, album) {
  try {
    const term = artist ? `${artist} ${album}` : album;
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(
      term
    )}&entity=album&limit=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(ART_LOOKUP_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = await res.json();
    const rawArt = data?.results?.[0]?.artworkUrl100;
    return rawArt ? rawArt.replace('100x100bb', '600x600bb') : null;
  } catch (err) {
    console.warn('[WARN] iTunes album art lookup failed:', err.message);
    return null;
  }
}

/**
 * Resolves cover art URL for an overridden album via Last.fm album.getinfo with iTunes Search fallback.
 * @param {string|null} artist
 * @param {string|null} album
 * @param {string|null} [apiKey]
 * @returns {Promise<string|null>}
 */
async function resolveOverrideAlbumArt(artist, album, apiKey = null) {
  const safeAlbum = cleanStr(album);
  const safeArtist = cleanStr(artist);
  if (!safeAlbum) return null;
  const cacheKey = artCacheKey(safeArtist, safeAlbum);
  if (albumArtCache.has(cacheKey)) return albumArtCache.get(cacheKey);

  const resolvedApiKey = cleanStr(apiKey) || cleanStr(process.env.LASTFM_API_KEY);
  const coverUrl =
    (await lookupLastFmAlbumArt(safeArtist, safeAlbum, resolvedApiKey)) ||
    (await lookupItunesAlbumArt(safeArtist, safeAlbum));

  setBoundedArtCache(cacheKey, coverUrl);
  return coverUrl;
}

/**
 * Resolves the final artist, honoring explicit overrides then MusicBrainz for Korean artist names.
 * @param {Object} track
 * @param {string|null} explicitArtist
 * @param {Object|null} mbMetadata
 * @returns {string}
 */
function resolveArtist(track, explicitArtist, mbMetadata) {
  if (explicitArtist) return explicitArtist;
  if (hasKorean(track.localizedArtist)) {
    return cleanStr(mbMetadata?.artist) || track.localizedArtist;
  }
  return track.localizedArtist;
}

/**
 * Finds a non-Korean English title candidate via the US Spotify catalog when the local one is Korean.
 * @param {string} candidate
 * @param {Object} track
 * @returns {Promise<string>}
 */
async function resolveUsCatalogTitle(candidate, track) {
  if (!hasKorean(candidate) || !(track.trackId || track.isrc)) return candidate;
  const usTitle = await getGlobalTrackTitle(track.trackId, track.isrc);
  return usTitle && !hasKorean(usTitle) ? usTitle : candidate;
}

/**
 * Resolves the final title, honoring explicit overrides then auto-purging Korean titles
 * and stripping remaster tags.
 * @param {Object} track
 * @param {string|null} explicitTitle
 * @param {Object|null} mbMetadata
 * @returns {Promise<string>}
 */
async function resolveTitle(track, explicitTitle, mbMetadata) {
  if (explicitTitle) return explicitTitle;
  if (!hasKorean(track.localizedTitle)) {
    return stripRemasterTags(track.localizedTitle);
  }

  const extracted = extractEnglishFromBilingual(track.localizedTitle);
  if (!hasKorean(extracted) && extracted !== track.localizedTitle) {
    return stripRemasterTags(formatToHyphenStyle(extracted));
  }

  let candidate = cleanStr(mbMetadata?.title) || track.localizedTitle;
  candidate = await resolveUsCatalogTitle(candidate, track);
  if (hasKorean(candidate)) candidate = extractEnglishFromBilingual(candidate);
  return stripRemasterTags(formatToHyphenStyle(candidate));
}

/**
 * Resolves the final album, honoring explicit overrides then auto-purging Korean album names.
 * @param {Object} track
 * @param {string|null} explicitAlbum
 * @param {Object|null} mbMetadata
 * @returns {string}
 */
function resolveAlbum(track, explicitAlbum, mbMetadata) {
  if (explicitAlbum) return explicitAlbum;

  let album = cleanStr(track.album) || '';
  if (!hasKorean(album)) return album;

  const extracted = extractEnglishFromBilingual(album);
  if (!hasKorean(extracted) && extracted !== album) {
    album = extracted;
  } else if (mbMetadata?.album && !hasKorean(mbMetadata.album)) {
    album = mbMetadata.album;
  }
  return formatToHyphenStyle(album);
}

/**
 * Fetches MusicBrainz metadata by ISRC only when a Korean field lacks an explicit override.
 * @param {Object} track
 * @param {{ title: string|null, artist: string|null, album: string|null }} explicit
 * @returns {Promise<Object|null>}
 */
async function loadMusicBrainzFallback(track, explicit) {
  if (!track?.isrc) return null;
  const needsLookup =
    (!explicit.title && hasKorean(track.localizedTitle)) ||
    (!explicit.artist && hasKorean(track.localizedArtist)) ||
    (!explicit.album && hasKorean(track.album));
  if (!needsLookup) return null;

  try {
    return await lookupMetadataByIsrc(track.isrc);
  } catch (mbErr) {
    console.warn('[WARN] MusicBrainz lookup failed:', mbErr.message);
    return null;
  }
}

/**
 * Normalizes a Spotify track's title, artist, album, and cover art using per-user custom rules,
 * bilingual regex extraction, MusicBrainz ISRC lookup, and US Spotify catalog fallback.
 * @param {Object} track - Raw Spotify playback track payload
 * @param {Object} [creds] - Per-user credentials object (contains user_id)
 * @param {string|number|null} [userId] - Explicit user ID override
 * @returns {Promise<{
 *   finalTitle: string,
 *   finalArtist: string,
 *   finalAlbum: string,
 *   finalAlbumArtist: string,
 *   finalAlbumArt: string|null,
 *   mbMetadata: Object|null,
 *   overridden: boolean
 * }>}
 */
export async function resolveNormalizedTrack(track, creds = {}, userId = null) {
  const resolvedUserId = userId ?? creds?.user_id;
  const matchedRule = findMatchingOverride(
    track.localizedTitle,
    track.localizedArtist,
    resolvedUserId
  );
  const explicit = {
    title: cleanStr(matchedRule?.targetTitle),
    artist: cleanStr(matchedRule?.targetArtist),
    album: cleanStr(matchedRule?.targetAlbum),
  };
  const finalAlbumArtist = cleanStr(matchedRule?.targetAlbumArtist) || '';

  const mbMetadata = await loadMusicBrainzFallback(track, explicit);

  const finalArtist = resolveArtist(track, explicit.artist, mbMetadata);
  const finalTitle = await resolveTitle(track, explicit.title, mbMetadata);
  const finalAlbum = resolveAlbum(track, explicit.album, mbMetadata);

  let finalAlbumArt = cleanStr(track.albumArt);
  if (explicit.album) {
    const overriddenCover = await resolveOverrideAlbumArt(
      finalAlbumArtist || finalArtist,
      finalAlbum,
      creds.lastfm_api_key
    );
    if (overriddenCover) finalAlbumArt = overriddenCover;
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

/**
 * Reverse-maps normalized Last.fm metadata back to original Spotify titles/artists via user custom rules.
 * @param {string} normTitle
 * @param {string} normArtist
 * @param {string} normAlbum
 * @param {string|number|null} [userId]
 * @returns {{ originalTitle: string, originalArtist: string }|null}
 */
export function inferOriginalFromOverrides(normTitle, normArtist, normAlbum, userId = null) {
  const tKey = (cleanStr(normTitle) || '').toLowerCase();
  const aKey = (cleanStr(normArtist) || '').toLowerCase();
  const alKey = (cleanStr(normAlbum) || '').toLowerCase();

  const matched = getAllOverrides(userId).find((rule) => {
    const targetTitle = (cleanStr(rule.targetTitle) || '').toLowerCase();
    const targetArtist = (cleanStr(rule.targetArtist) || '').toLowerCase();
    const targetAlbum = (cleanStr(rule.targetAlbum) || '').toLowerCase();

    if (!targetTitle && !targetArtist && !targetAlbum) return false;
    if (targetTitle && targetTitle !== tKey) return false;
    if (targetArtist && targetArtist !== aKey) return false;
    if (targetAlbum && targetAlbum !== alKey) return false;
    return true;
  });

  if (!matched) return null;

  return {
    originalTitle: cleanStr(matched.matchTitle) || normTitle,
    originalArtist: cleanStr(matched.matchArtist) || normArtist,
  };
}