// 같은 ISRC를 반복 조회하지 않도록 메모리 캐시 저장소 사용 (Rate Limit 보호)
const isrcCache = new Map();

// MusicBrainz 정책에 맞춘 필수 User-Agent 헤더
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

/**
 * ISRC 코드로 MusicBrainz에서 원어(글로벌 표준) 트랙명과 메인 아티스트명을 조회
 * @param {string | null} isrc
 * @returns {Promise<{ title: string, artist: string, mbid: string } | null>}
 */
export async function lookupMetadataByIsrc(isrc) {
  if (!isrc) return null;

  // 1. 이미 조회한 ISRC면 캐시에서 즉시 반환
  if (isrcCache.has(isrc)) {
    return isrcCache.get(isrc);
  }

  // artist-credits와 aliases(영문 별칭)를 함께 요청
  const url = `https://musicbrainz.org/ws/2/isrc/${encodeURIComponent(isrc)}?fmt=json&inc=artist-credits+aliases`;

  const response = await fetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      'Accept': 'application/json',
    },
  });

  // 해당 ISRC가 MusicBrainz DB에 아직 등록되지 않은 경우 (404)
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

  // 가장 첫 번째 레코딩에서 표준 타이틀 및 메인 아티스트 추출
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

// "도깨비불 (Illusion)" 처럼 한글 제목 뒤에 (영문 공식 제목)이 병기된 경우 영문만 추출
export function extractEnglishFromBilingual(title) {
  if (!title) return title;

  // 앞부분에 한글이 있고, 끝에 (영문) 괄호가 붙은 패턴 매칭
  const match = title.match(/^.*[가-힣]+.*\s+\(([A-Za-z0-9\s'’".,!?&\-:/]+)\)$/);
  if (match) {
    const inner = match[1].trim();
    // (Feat. ...), (Remix), (Inst.), (Ver.) 같은 부가 표기는 제외!
    const isTag = /^(?:feat|ft|prod|remix|mix|edit|version|ver|inst|instrumental|live|acoustic|remaster|remastered)\b/i.test(inner);
    if (!isTag) {
      return inner;
    }
  }

  return title;
}
