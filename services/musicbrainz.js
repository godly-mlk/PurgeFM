const isrcCache = new Map();
const USER_AGENT = 'PurgeFM/1.0.0 ( https://github.com/milkydevFS/PurgeFM )';

// 버전/리믹스 관련 괄호만 골라서 " - " 하이픈으로 변환 (feat. 및 부제 괄호는 유지!)
export function formatToHyphenStyle(title) {
  if (!title) return title;

  // 앞 공백만 자연스럽게 정리: "SMILEY(Feat. BIBI)" -> "SMILEY (Feat. BIBI)"
  let normalized = title.replace(/([^\s])\((feat\.|ft\.|with\b)/gi, '$1 ($2');

  // 오직 리믹스/버전/에디션 태그일 때만 " - 태그"로 변환하고, 피처링 및 부제(Subtitle) 괄호는 그대로 유지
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

  const url = `https://musicbrainz.org/ws/2/isrc/${encodeURIComponent(isrc)}?fmt=json&inc=artist-credits+aliases`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      'Accept': 'application/json',
    },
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

  // 공식 title에 한글이 없을 때는 공식 title을 우선 유지하고, 한글일 때만 영어 별칭(locale: 'en') 사용
  let rawTitle = primaryRecording.title;
  if (/[가-힣]/.test(rawTitle)) {
    const englishAlias = primaryRecording.aliases?.find(
      (alias) => alias.locale === 'en' && alias.name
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
}

// Extract English title from bilingual patterns like "도깨비불 (Illusion)"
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
