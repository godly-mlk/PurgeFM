import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const DATA_DIR = path.resolve('data');
const OVERRIDES_FILE = path.join(DATA_DIR, 'overrides.json');

let overridesCache = [];

function ensureStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(OVERRIDES_FILE)) {
    fs.writeFileSync(OVERRIDES_FILE, '[]', 'utf-8');
  }
}

export function loadOverrides() {
  try {
    ensureStorage();
    const raw = fs.readFileSync(OVERRIDES_FILE, 'utf-8');
    overridesCache = JSON.parse(raw);
  } catch (err) {
    console.warn('[WARN] Failed to load overrides, starting empty:', err.message);
    overridesCache = [];
  }
  return overridesCache;
}

function saveOverrides() {
  ensureStorage();
  fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(overridesCache, null, 2), 'utf-8');
}

export function getAllOverrides() {
  if (overridesCache.length === 0) {
    loadOverrides();
  }
  return overridesCache;
}

export function createOverride({ matchTitle = '', matchArtist = '', targetTitle = '', targetArtist = '' }) {
  const newRule = {
    id: crypto.randomUUID(),
    matchTitle: matchTitle.trim(),
    matchArtist: matchArtist.trim(),
    targetTitle: targetTitle.trim(),
    targetArtist: targetArtist.trim(),
    createdAt: new Date().toISOString(),
  };
  overridesCache.unshift(newRule);
  saveOverrides();
  return newRule;
}

export function updateOverride(id, { matchTitle, matchArtist, targetTitle, targetArtist }) {
  const idx = overridesCache.findIndex((item) => item.id === id);
  if (idx === -1) return null;

  overridesCache[idx] = {
    ...overridesCache[idx],
    matchTitle: matchTitle !== undefined ? matchTitle.trim() : overridesCache[idx].matchTitle,
    matchArtist: matchArtist !== undefined ? matchArtist.trim() : overridesCache[idx].matchArtist,
    targetTitle: targetTitle !== undefined ? targetTitle.trim() : overridesCache[idx].targetTitle,
    targetArtist: targetArtist !== undefined ? targetArtist.trim() : overridesCache[idx].targetArtist,
    updatedAt: new Date().toISOString(),
  };
  saveOverrides();
  return overridesCache[idx];
}

export function deleteOverride(id) {
  const initialLen = overridesCache.length;
  overridesCache = overridesCache.filter((item) => item.id !== id);
  if (overridesCache.length === initialLen) return false;
  saveOverrides();
  return true;
}

export function findMatchingOverride(originalTitle, originalArtist) {
  const rules = getAllOverrides();
  const normTitle = (originalTitle || '').trim().toLowerCase();
  const normArtist = (originalArtist || '').trim().toLowerCase();

  return rules.find((rule) => {
    const titleMatches = !rule.matchTitle || rule.matchTitle.toLowerCase() === normTitle;
    const artistMatches = !rule.matchArtist || rule.matchArtist.toLowerCase() === normArtist;
    return (rule.matchTitle || rule.matchArtist) && titleMatches && artistMatches;
  }) || null;
}

loadOverrides();