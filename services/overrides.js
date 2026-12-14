import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { query, isDbEnabled } from '../db/index.js';
import { cleanStr } from './credentials.js';

const DATA_DIR = path.resolve('data');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');
const DEFAULT_USER_ID = 'default';

let overridesCache = [];

// Rule fields are stored as non-null strings, so empty strings replace nulls.
function normalizeText(value) {
  return cleanStr(value) ?? cleanStr(String(value ?? '')) ?? '';
}

function canonicalizeKey(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[–—−-]/g, '-')
    .replace(/\s+/g, ' ');
}

function mapRowToRule(row) {
  return {
    id: row.id,
    matchTitle: row.match_title || '',
    matchArtist: row.match_artist || '',
    targetTitle: row.target_title || '',
    targetArtist: row.target_artist || '',
    targetAlbum: row.target_album || '',
    targetAlbumArtist: row.target_album_artist || '',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}

function loadLocalFallback() {
  try {
    if (!fs.existsSync(OVERRIDES_FILE)) return [];
    const raw = fs.readFileSync(OVERRIDES_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function initOverridesStore(dbConnected = undefined) {
  const useDb = typeof dbConnected === 'boolean' ? dbConnected && isDbEnabled() : isDbEnabled();

  if (!useDb) {
    overridesCache = loadLocalFallback();
    return overridesCache;
  }

  try {
    const { rows } = await query(
      `SELECT id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at
       FROM overrides
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [DEFAULT_USER_ID]
    );

    if (rows.length === 0) {
      // Seed PostgreSQL once from legacy local JSON if the table is empty.
      const legacyRules = loadLocalFallback();
      for (const rule of legacyRules) {
        const id = rule.id || crypto.randomUUID();
        await query(
          `INSERT INTO overrides (id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [
            id,
            DEFAULT_USER_ID,
            normalizeText(rule.matchTitle),
            normalizeText(rule.matchArtist),
            normalizeText(rule.targetTitle),
            normalizeText(rule.targetArtist),
            normalizeText(rule.targetAlbum),
            normalizeText(rule.targetAlbumArtist),
            rule.createdAt || new Date().toISOString(),
          ]
        );
      }

      const reloaded = await query(
        `SELECT id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at
         FROM overrides
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [DEFAULT_USER_ID]
      );
      overridesCache = reloaded.rows.map(mapRowToRule);
    } else {
      overridesCache = rows.map(mapRowToRule);
    }

    console.log(`[INFO] Loaded ${overridesCache.length} override rules from PostgreSQL.`);
  } catch (err) {
    console.error('[ERROR] Failed to load overrides from PostgreSQL:', err.message);
    overridesCache = loadLocalFallback();
  }

  return overridesCache;
}

export function getAllOverrides() {
  return overridesCache;
}

export async function createOverride({
  matchTitle = '',
  matchArtist = '',
  targetTitle = '',
  targetArtist = '',
  targetAlbum = '',
  targetAlbumArtist = '',
}) {
  const newRule = {
    id: crypto.randomUUID(),
    matchTitle: normalizeText(matchTitle),
    matchArtist: normalizeText(matchArtist),
    targetTitle: normalizeText(targetTitle),
    targetArtist: normalizeText(targetArtist),
    targetAlbum: normalizeText(targetAlbum),
    targetAlbumArtist: normalizeText(targetAlbumArtist),
    createdAt: new Date().toISOString(),
  };

  if (isDbEnabled()) {
    const { rows } = await query(
      `INSERT INTO overrides (id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at`,
      [
        newRule.id,
        DEFAULT_USER_ID,
        newRule.matchTitle,
        newRule.matchArtist,
        newRule.targetTitle,
        newRule.targetArtist,
        newRule.targetAlbum,
        newRule.targetAlbumArtist,
        newRule.createdAt,
      ]
    );
    const saved = mapRowToRule(rows[0]);
    overridesCache.unshift(saved);
    return saved;
  }

  overridesCache.unshift(newRule);
  return newRule;
}

export async function updateOverride(
  id,
  { matchTitle, matchArtist, targetTitle, targetArtist, targetAlbum, targetAlbumArtist }
) {
  const idx = overridesCache.findIndex((item) => item.id === id);
  if (idx === -1) return null;

  const current = overridesCache[idx];
  const next = {
    ...current,
    matchTitle: matchTitle !== undefined ? normalizeText(matchTitle) : current.matchTitle,
    matchArtist: matchArtist !== undefined ? normalizeText(matchArtist) : current.matchArtist,
    targetTitle: targetTitle !== undefined ? normalizeText(targetTitle) : current.targetTitle,
    targetArtist: targetArtist !== undefined ? normalizeText(targetArtist) : current.targetArtist,
    targetAlbum: targetAlbum !== undefined ? normalizeText(targetAlbum) : current.targetAlbum,
    targetAlbumArtist:
      targetAlbumArtist !== undefined
        ? normalizeText(targetAlbumArtist)
        : current.targetAlbumArtist || '',
    updatedAt: new Date().toISOString(),
  };

  if (isDbEnabled()) {
    const { rows } = await query(
      `UPDATE overrides
       SET match_title = $1,
           match_artist = $2,
           target_title = $3,
           target_artist = $4,
           target_album = $5,
           target_album_artist = $6,
           updated_at = $7
       WHERE id = $8 AND user_id = $9
       RETURNING id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at`,
      [
        next.matchTitle,
        next.matchArtist,
        next.targetTitle,
        next.targetArtist,
        next.targetAlbum,
        next.targetAlbumArtist,
        next.updatedAt,
        id,
        DEFAULT_USER_ID,
      ]
    );
    if (rows.length === 0) return null;
    const updated = mapRowToRule(rows[0]);
    overridesCache[idx] = updated;
    return updated;
  }

  overridesCache[idx] = next;
  return next;
}

export async function deleteOverride(id) {
  const initialLen = overridesCache.length;
  overridesCache = overridesCache.filter((item) => item.id !== id);
  if (overridesCache.length === initialLen) return false;

  if (isDbEnabled()) {
    await query(`DELETE FROM overrides WHERE id = $1 AND user_id = $2`, [id, DEFAULT_USER_ID]);
  }
  return true;
}

/**
 * Finds the best matching custom override rule for a track.
 * Prioritizes exact (title + artist) rules over artist-only or title-only wildcard rules.
 * @param {string} originalTitle
 * @param {string} originalArtist
 * @returns {Object|null}
 */
export function findMatchingOverride(originalTitle, originalArtist) {
  const rules = getAllOverrides();
  const normTitle = canonicalizeKey(originalTitle);
  const normArtist = canonicalizeKey(originalArtist);

  if (!normTitle && !normArtist) return null;

  // 1. Specific match: both matchTitle and matchArtist are defined and match
  const exactTrackRule = rules.find((rule) => {
    const ruleTitle = canonicalizeKey(rule.matchTitle);
    const ruleArtist = canonicalizeKey(rule.matchArtist);
    return Boolean(ruleTitle && ruleArtist) && ruleTitle === normTitle && ruleArtist === normArtist;
  });
  if (exactTrackRule) return exactTrackRule;

  // 2. Wildcard match: artist-only or title-only rule
  return (
    rules.find((rule) => {
      const ruleTitle = canonicalizeKey(rule.matchTitle);
      const ruleArtist = canonicalizeKey(rule.matchArtist);
      const titleMatches = !ruleTitle || ruleTitle === normTitle;
      const artistMatches = !ruleArtist || ruleArtist === normArtist;
      return Boolean(ruleTitle || ruleArtist) && titleMatches && artistMatches;
    }) || null
  );
}