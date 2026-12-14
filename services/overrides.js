import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { query, isDbEnabled } from '../db/index.js';
import { cleanStr } from './credentials.js';

const DATA_DIR = path.resolve('data');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');
const DEFAULT_USER_ID = 'default';

// Map<string, Array<Object>> keyed by normalized userId
const overridesByUser = new Map();

function resolveUserId(userId) {
  if (userId === undefined || userId === null || String(userId).trim() === '') {
    return DEFAULT_USER_ID;
  }
  return String(userId).trim();
}

function getUserRulesList(userId) {
  const uid = resolveUserId(userId);
  if (!overridesByUser.has(uid)) {
    overridesByUser.set(uid, []);
  }
  return overridesByUser.get(uid);
}

// Rule fields are stored as non-null strings, so empty strings replace nulls.
function normalizeText(value) {
  return cleanStr(value) ?? cleanStr(String(value ?? '')) ?? '';
}

function canonicalizeKey(value) {
  return normalizeText(value)
    .replace(/\u3000/g, ' ')
    .replace(/－/g, '-')
    .toLowerCase()
    .replace(/[–—−-]/g, '-')
    .replace(/\s+/g, ' ');
}

function mapRowToRule(row) {
  return {
    id: row.id || crypto.randomUUID(),
    userId: resolveUserId(row.user_id ?? row.userId),
    matchTitle: normalizeText(row.match_title ?? row.matchTitle),
    matchArtist: normalizeText(row.match_artist ?? row.matchArtist),
    targetTitle: normalizeText(row.target_title ?? row.targetTitle),
    targetArtist: normalizeText(row.target_artist ?? row.targetArtist),
    targetAlbum: normalizeText(row.target_album ?? row.targetAlbum),
    targetAlbumArtist: normalizeText(row.target_album_artist ?? row.targetAlbumArtist),
    createdAt:
      row.created_at || row.createdAt
        ? new Date(row.created_at || row.createdAt).toISOString()
        : new Date().toISOString(),
    updatedAt:
      row.updated_at || row.updatedAt
        ? new Date(row.updated_at || row.updatedAt).toISOString()
        : undefined,
  };
}

function loadLocalFallback() {
  try {
    if (!fs.existsSync(OVERRIDES_FILE)) return [];
    const raw = fs.readFileSync(OVERRIDES_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(mapRowToRule) : [];
  } catch {
    return [];
  }
}

export async function initOverridesStore(dbConnected = undefined) {
  const useDb = typeof dbConnected === 'boolean' ? dbConnected && isDbEnabled() : isDbEnabled();
  overridesByUser.clear();

  if (!useDb) {
    const fallbackRules = loadLocalFallback();
    for (const rule of fallbackRules) {
      getUserRulesList(rule.userId).push(rule);
    }
    return fallbackRules;
  }

  try {
    const { rows } = await query(
      `SELECT id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at
       FROM overrides
       ORDER BY created_at DESC`
    );

    if (rows.length === 0) {
      // Seed PostgreSQL once from legacy local JSON if the entire table is empty.
      const legacyRules = loadLocalFallback();
      for (const rule of legacyRules) {
        await query(
          `INSERT INTO overrides (id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO NOTHING`,
          [
            rule.id,
            rule.userId,
            rule.matchTitle,
            rule.matchArtist,
            rule.targetTitle,
            rule.targetArtist,
            rule.targetAlbum,
            rule.targetAlbumArtist,
            rule.createdAt,
          ]
        );
      }

      const reloaded = await query(
        `SELECT id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at
         FROM overrides
         ORDER BY created_at DESC`
      );
      for (const row of reloaded.rows) {
        const mapped = mapRowToRule(row);
        getUserRulesList(mapped.userId).push(mapped);
      }
    } else {
      for (const row of rows) {
        const mapped = mapRowToRule(row);
        getUserRulesList(mapped.userId).push(mapped);
      }
    }

    const allLoaded = [];
    for (const list of overridesByUser.values()) {
      allLoaded.push(...list);
    }
    console.log(
      `[INFO] Loaded ${allLoaded.length} override rules across ${overridesByUser.size} user(s) from PostgreSQL.`
    );
    return allLoaded;
  } catch (err) {
    console.error('[ERROR] Failed to load overrides from PostgreSQL:', err.message);
    const fallbackRules = loadLocalFallback();
    for (const rule of fallbackRules) {
      getUserRulesList(rule.userId).push(rule);
    }
    return fallbackRules;
  }
}

export function getAllOverrides(userId = DEFAULT_USER_ID) {
  return [...getUserRulesList(userId)];
}

export async function createOverride(
  {
    matchTitle = '',
    matchArtist = '',
    targetTitle = '',
    targetArtist = '',
    targetAlbum = '',
    targetAlbumArtist = '',
  },
  userId = DEFAULT_USER_ID
) {
  const uid = resolveUserId(userId);
  const newRule = {
    id: crypto.randomUUID(),
    userId: uid,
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
       RETURNING id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at`,
      [
        newRule.id,
        uid,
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
    getUserRulesList(uid).unshift(saved);
    return saved;
  }

  getUserRulesList(uid).unshift(newRule);
  return newRule;
}

export async function updateOverride(
  id,
  { matchTitle, matchArtist, targetTitle, targetArtist, targetAlbum, targetAlbumArtist },
  userId = DEFAULT_USER_ID
) {
  const uid = resolveUserId(userId);
  const userRules = getUserRulesList(uid);
  const idx = userRules.findIndex((item) => item.id === id);
  if (idx === -1) return null;

  const current = userRules[idx];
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
       RETURNING id, user_id, match_title, match_artist, target_title, target_artist, target_album, target_album_artist, created_at, updated_at`,
      [
        next.matchTitle,
        next.matchArtist,
        next.targetTitle,
        next.targetArtist,
        next.targetAlbum,
        next.targetAlbumArtist,
        next.updatedAt,
        id,
        uid,
      ]
    );
    if (rows.length === 0) return null;
    const updated = mapRowToRule(rows[0]);
    userRules[idx] = updated;
    return updated;
  }

  userRules[idx] = next;
  return next;
}

export async function deleteOverride(id, userId = DEFAULT_USER_ID) {
  const uid = resolveUserId(userId);
  const userRules = getUserRulesList(uid);
  const idx = userRules.findIndex((item) => item.id === id);
  if (idx === -1) return false;

  userRules.splice(idx, 1);

  if (isDbEnabled()) {
    await query(`DELETE FROM overrides WHERE id = $1 AND user_id = $2`, [id, uid]);
  }
  return true;
}

/**
 * Finds the best matching custom override rule for a user's track.
 * Prioritizes exact (title + artist) rules over artist-only or title-only wildcard rules.
 * @param {string} originalTitle
 * @param {string} originalArtist
 * @param {string|number} [userId]
 * @returns {Object|null}
 */
export function findMatchingOverride(originalTitle, originalArtist, userId = DEFAULT_USER_ID) {
  const rules = getUserRulesList(userId);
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