const REQUEST_TIMEOUT_MS = 8000;
const MAX_ISRC_CACHE_ENTRIES = 1000;
const isrcCache = new Map();
const inFlightLookups = new Map();
const USER_AGENT = 'PurgeFM/1.0.0 ( https://github.com/milkydevFS/PurgeFM )';

function setBoundedIsrcCache(key, value) {
  if (isrcCache.size >= MAX_ISRC_CACHE_ENTRIES) {
    const oldestKey = isrcCache.keys().next().value;
    if (oldestKey !== undefined) isrcCache.delete(oldestKey);
  }
  isrcCache.set(key, value);
}

// Normalizes full-width parentheses/spaces and converts trailing version tags into " - <tag>".
export function formatToHyphenStyle(title) {
  if (!title) return title;

  // Normalize full-width parentheses and ideographic spaces first.
  let normalized = String(title)
    .replace(/\u3000/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')');

  // Insert a space before inline feature/with parentheses when missing.
  normalized = normalized.replace(/([^\s])\((feat\.|ft\.|with\b)/gi, '$1 ($2');

  // Convert trailing version/edition tags to hyphen style and keep subtitles/features in parentheses.
  normalized = normalized.replace(
    /\s*\(([^()]+)\)\s*$/g,
    (_fullMatch, inner) => {
      const trimmed = inner.trim();
      const isVersionTag = /\b(?:remix|mix|edit|version|ver\.?|inst\.?|instrumental|acoustic|live|remaster(?:ed)?|radio|extended|sped\s*up|slowed|reverb|demo|original)\b/i.test(
        trimmed
      );

      if (isVersionTag) {
        return ` - ${trimmed}`;
      }
      return ` (${trimmed})`;
    }
  );

  return normalized.trim();
}

export async function lookupMetadataByIsrc(isrc) {
  const normalizedIsrc = typeof isrc === 'string' ? isrc.trim().toUpperCase() : '';
  if (!normalizedIsrc) return null;
  if (isrcCache.has(normalizedIsrc)) return isrcCache.get(normalizedIsrc);

  // Deduplicate concurrent lookups for the same ISRC.
  if (inFlightLookups.has(normalizedIsrc)) {
    return inFlightLookups.get(normalizedIsrc);
  }

  const lookupPromise = (async () => {
    const url = `https://musicbrainz.org/ws/2/isrc/${encodeURIComponent(
      normalizedIsrc
    )}?fmt=json&inc=artist-credits+aliases+releases`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 404) {
      setBoundedIsrcCache(normalizedIsrc, null);
      return null;
    }

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`MusicBrainz API Error (${response.status}): ${errText}`);
    }

    const data = await response.json();
    const recordings = data.recordings || [];
    if (recordings.length === 0) {
      setBoundedIsrcCache(normalizedIsrc, null);
      return null;
    }

    const primaryRecording = recordings[0];
    const primaryArtistCredit = primaryRecording['artist-credit']?.[0];
    const originalArtist =
      primaryArtistCredit?.name ||
      primaryArtistCredit?.artist?.name ||
      null;

    // Prefer the canonical title when non-Korean; fall back to an English alias when localized in Korean.
    let rawTitle = primaryRecording.title;
    if (/[가-힣]/.test(rawTitle)) {
      const englishAlias = primaryRecording.aliases?.find(
        (alias) => typeof alias.locale === 'string' && /^en(?:-|$)/i.test(alias.locale) && alias.name
      );
      if (englishAlias) {
        rawTitle = englishAlias.name;
      }
    }

    // Pick a non-Korean release title if available for album fallback.
    const releases = Array.isArray(primaryRecording.releases) ? primaryRecording.releases : [];
    const nonKoreanRelease = releases.find((r) => r?.title && !/[가-힣]/.test(r.title));
    const rawAlbum = nonKoreanRelease?.title || null;

    const metadata = {
      title: formatToHyphenStyle(rawTitle),
      artist: originalArtist,
      album: rawAlbum ? formatToHyphenStyle(rawAlbum) : null,
      mbid: primaryRecording.id,
    };

    setBoundedIsrcCache(normalizedIsrc, metadata);
    return metadata;
  })();

  inFlightLookups.set(normalizedIsrc, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    inFlightLookups.delete(normalizedIsrc);
  }
}

// Extracts an English title from bilingual patterns such as "도깨비불 (Illusion)" or "한글 제목 English Title".
export function extractEnglishFromBilingual(title) {
  if (!title) return title;

  const normalized = String(title)
    .replace(/\u3000/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')');

  const lastKoreanIdx = normalized.search(/[가-힣](?=[^가-힣]*$)/);
  if (lastKoreanIdx !== -1) {
    let tail = normalized.slice(lastKoreanIdx + 1);
    tail = tail.replace(/^[^A-Za-z0-9(]*\)\s*/, '').trim();

    if (tail && !/[가-힣]/.test(tail) && /[A-Za-z]/.test(tail)) {
      if (!(tail.startsWith('(') && tail.endsWith(')'))) {
        return tail;
      }
    }
  }

  const parenMatch = normalized.match(/^([^()]*[가-힣]+[^()]*)\s+\(([A-Za-z0-9\s'’".,!?&\-:/]+)\)$/);
  if (parenMatch) {
    const inner = parenMatch[2].trim();
    const isTag = /^(?:feat|ft|prod|remix|mix|edit|version|ver|inst|instrumental|live|acoustic|remaster|remastered)\b/i.test(
      inner
    );
    if (!isTag) {
      return inner;
    }
  }

  return normalized;
}