const REQUEST_TIMEOUT_MS = 8000;
const isrcCache = new Map();
const inFlightLookups = new Map();
const USER_AGENT = 'PurgeFM/1.0.0 ( https://github.com/milkydevFS/PurgeFM )';

// Converts only version or remix parenthetical suffixes into " - <tag>" while preserving features and subtitles.
export function formatToHyphenStyle(title) {
  if (!title) return title;

  // Insert a space before inline feature/with parentheses when missing.
  let normalized = title.replace(/([^\s])\((feat\.|ft\.|with\b)/gi, '$1 ($2');

  // Convert trailing version/edition tags to hyphen style and keep subtitles/features in parentheses.
  normalized = normalized.replace(
    /\s*\(([^()]+)\)\s*$/g,
    (fullMatch, inner) => {
      const trimmed = inner.trim();
      const isVersionTag = /\b(?:remix|mix|edit|version|ver\.?|inst\.?|instrumental|acoustic|live|remaster(?:ed)?|radio|extended|sped\s*up|slowed|reverb|demo|original)\b/i.test(trimmed);

      if (isVersionTag) {
        return ` - ${trimmed}`;
      }
      return ` (${trimmed})`;
    }
  );

  return normalized.trim();
}

export async function lookupMetadataByIsrc(isrc) {
  if (!isrc) return null;
  if (isrcCache.has(isrc)) return isrcCache.get(isrc);

  // Deduplicate concurrent lookups for the same ISRC.
  if (inFlightLookups.has(isrc)) {
    return inFlightLookups.get(isrc);
  }

  const lookupPromise = (async () => {
    const url = `https://musicbrainz.org/ws/2/isrc/${encodeURIComponent(isrc)}?fmt=json&inc=artist-credits+aliases`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (response.status === 404) {
      isrcCache.set(isrc, null);
      return null;
    }

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`MusicBrainz API Error (${response.status}): ${errText}`);
    }

    const data = await response.json();
    const recordings = data.recordings || [];
    if (recordings.length === 0) {
      isrcCache.set(isrc, null);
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

    const metadata = {
      title: formatToHyphenStyle(rawTitle),
      artist: originalArtist,
      mbid: primaryRecording.id,
    };

    isrcCache.set(isrc, metadata);
    return metadata;
  })();

  inFlightLookups.set(isrc, lookupPromise);
  try {
    return await lookupPromise;
  } finally {
    inFlightLookups.delete(isrc);
  }
}

// Extracts an English title from bilingual patterns such as "도깨비불 (Illusion)" or "한글 제목 English Title".
export function extractEnglishFromBilingual(title) {
  if (!title) return title;

  const lastKoreanIdx = title.search(/[가-힣](?=[^가-힣]*$)/);
  if (lastKoreanIdx !== -1) {
    let tail = title.slice(lastKoreanIdx + 1);
    tail = tail.replace(/^[^A-Za-z0-9(]*\)\s*/, '').trim();

    if (tail && !/[가-힣]/.test(tail) && /[A-Za-z]/.test(tail)) {
      if (!(tail.startsWith('(') && tail.endsWith(')'))) {
        return tail;
      }
    }
  }

  const parenMatch = title.match(/^([^()]*[가-힣]+[^()]*)\s+\(([A-Za-z0-9\s'’".,!?&\-:/]+)\)$/);
  if (parenMatch) {
    const inner = parenMatch[2].trim();
    const isTag = /^(?:feat|ft|prod|remix|mix|edit|version|ver|inst|instrumental|live|acoustic|remaster|remastered)\b/i.test(inner);
    if (!isTag) {
      return inner;
    }
  }

  return title;
}