console.log('🔥 NEW OVERRIDES LOADED, DB:', isDbEnabled())

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { query, isDbEnabled } from '../db/index.js';

const DATA_DIR = path.resolve('data');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');
const DEFAULT_USER_ID = 'default';

let overridesCache = [];

function mapRowToRule(row) {
  return {
    id: row.id,
    matchTitle: row.match_title || '',
    matchArtist: row.match_artist || '',
    targetTitle: row.target_title || '',
    targetArtist: row.target_artist || '',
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

export async function initOverridesStore() {
  if (!isDbEnabled()) {
    overridesCache = loadLocalFallback();
    return overridesCache;
  }

  try {
    const { rows } = await query(
      `SELECT id, match_title, match_artist, target_title, target_artist, created_at, updated_at
       FROM overrides
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [DEFAULT_USER_ID]
    );

    if (rows.length === 0) {
      const legacyRules = loadLocalFallback();
      for (const rule of legacyRules) {
        const id = rule.id || crypto.randomUUID();
        await query(
          `INSERT INTO overrides (id, user_id, match_title, match_artist, target_title, target_artist, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (id) DO NOTHING`,
          [
            id,
            DEFAULT_USER_ID,
            (rule.matchTitle || '').trim(),
            (rule.matchArtist || '').trim(),
            (rule.targetTitle || '').trim(),
            (rule.targetArtist || '').trim(),
            rule.createdAt || new Date().toISOString(),
          ]
        );
      }

      const reloaded = await query(
        `SELECT id, match_title, match_artist, target_title, target_artist, created_at, updated_at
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

export async function createOverride({ matchTitle = '', matchArtist = '', targetTitle = '', targetArtist = '' }) {
  const newRule = {
    id: crypto.randomUUID(),
    matchTitle: matchTitle.trim(),
    matchArtist: matchArtist.trim(),
    targetTitle: targetTitle.trim(),
    targetArtist: targetArtist.trim(),
    createdAt: new Date().toISOString(),
  };

  if (isDbEnabled()) {
    const { rows } = await query(
      `INSERT INTO overrides (id, user_id, match_title, match_artist, target_title, target_artist, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, match_title, match_artist, target_title, target_artist, created_at, updated_at`,
      [
        newRule.id,
        DEFAULT_USER_ID,
        newRule.matchTitle,
        newRule.matchArtist,
        newRule.targetTitle,
        newRule.targetArtist,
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

export async function updateOverride(id, { matchTitle, matchArtist, targetTitle, targetArtist }) {
  const idx = overridesCache.findIndex((item) => item.id === id);
  if (idx === -1) return null;

  const current = overridesCache[idx];
  const next = {
    ...current,
    matchTitle: matchTitle !== undefined ? matchTitle.trim() : current.matchTitle,
    matchArtist: matchArtist !== undefined ? matchArtist.trim() : current.matchArtist,
    targetTitle: targetTitle !== undefined ? targetTitle.trim() : current.targetTitle,
    targetArtist: targetArtist !== undefined ? targetArtist.trim() : current.targetArtist,
    updatedAt: new Date().toISOString(),
  };

  if (isDbEnabled()) {
    const { rows } = await query(
      `UPDATE overrides
       SET match_title = $1,
           match_artist = $2,
           target_title = $3,
           target_artist = $4,
           updated_at = $5
       WHERE id = $6 AND user_id = $7
       RETURNING id, match_title, match_artist, target_title, target_artist, created_at, updated_at`,
      [
        next.matchTitle,
        next.matchArtist,
        next.targetTitle,
        next.targetArtist,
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

export function findMatchingOverride(originalTitle, originalArtist) {
  const rules = getAllOverrides();
  const normTitle = (originalTitle || '').trim().toLowerCase();
  const normArtist = (originalArtist || '').trim().toLowerCase();

  return (
    rules.find((rule) => {
      const titleMatches = !rule.matchTitle || rule.matchTitle.toLowerCase() === normTitle;
      const artistMatches = !rule.matchArtist || rule.matchArtist.toLowerCase() === normArtist;
      return (rule.matchTitle || rule.matchArtist) && titleMatches && artistMatches;
    }) || null
  );
}

function mapRowToRule(row) {
  return {
    id: row.id,
    matchTitle: row.match_title || '',
    matchArtist: row.match_artist || '',
    targetTitle: row.target_title || '',
    targetArtist: row.target_artist || '',
    targetAlbum: row.target_album || '',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString(),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : undefined,
  };
}