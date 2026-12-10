import { getCurrentlyPlaying, getGlobalTrackTitle } from './spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './musicbrainz.js';
import { updateNowPlaying, scrobbleTrack } from './lastfm.js';

let currentTrackKey = null;
let startedAtSec = null;
let hasScrobbledCurrent = false;

async function pollPlayback() {
  try {
    const track = await getCurrentlyPlaying();

    if (!track.isPlaying || !track.localizedTitle) {
      currentTrackKey = null;
      hasScrobbledCurrent = false;
      return;
    }

    const hasKoreanTitle = /[가-힣]/.test(track.localizedTitle);
    const hasKoreanArtist = /[가-힣]/.test(track.localizedArtist);

    // 한글이 포함된 경우에만 MusicBrainz 메타데이터 조회 (이미 영문이면 Spotify 원제 보존)
    let mbMetadata = null;
    if (hasKoreanTitle || hasKoreanArtist) {
      try {
        mbMetadata = await lookupMetadataByIsrc(track.isrc);
      } catch (mbErr) {
        console.warn('[WARN] MusicBrainz lookup failed:', mbErr.message);
      }
    }

    let finalTitle = hasKoreanTitle ? (mbMetadata?.title || track.localizedTitle) : track.localizedTitle;
    const finalArtist = hasKoreanArtist ? (mbMetadata?.artist || track.localizedArtist) : track.localizedArtist;

    // 1. 여전히 한글이 남아있으면 Spotify US 마켓에서 공식 영문 제목 조회
    if (/[가-힣]/.test(finalTitle) && (track.trackId || track.isrc)) {
      const usTitle = await getGlobalTrackTitle(track.trackId, track.isrc);
      if (usTitle && !/[가-힣]/.test(usTitle)) {
        finalTitle = usTitle;
      }
    }

    // 2. 그래도 "도깨비불 (Illusion)" 처럼 한글 (영문) 형태라면 괄호 안 영문 타이틀 추출
    if (/[가-힣]/.test(finalTitle)) {
      finalTitle = extractEnglishFromBilingual(finalTitle);
    }

    // 공백 및 리믹스/버전 태그 하이픈 정리만 적용
    finalTitle = formatToHyphenStyle(finalTitle);

    const trackKey = `${finalArtist} - ${finalTitle} (${track.isrc || 'no-isrc'})`;

    finalTitle = formatToHyphenStyle(finalTitle);

    const trackKey = `${finalArtist} - ${finalTitle} (${track.isrc || 'no-isrc'})`;
    const isNewTrack = trackKey !== currentTrackKey;
    const isReplayed = !isNewTrack && hasScrobbledCurrent && track.progressMs < 15000;

    if (isNewTrack || isReplayed) {
      currentTrackKey = trackKey;
      startedAtSec = Math.floor((Date.now() - track.progressMs) / 1000);
      hasScrobbledCurrent = false;

      await updateNowPlaying({
        artist: finalArtist,
        track: finalTitle,
        album: track.album,
        durationSec: Math.floor(track.durationMs / 1000),
      });

      console.log(`[NOW PLAYING] ${finalArtist} - ${finalTitle}`);
    }

    // Last.fm scrobble threshold: track >= 30s and played >= 50% (or 4 mins max)
    const durationSec = track.durationMs / 1000;
    const progressSec = track.progressMs / 1000;
    const scrobbleThreshold = Math.min(durationSec * 0.5, 240);

    if (!hasScrobbledCurrent && durationSec >= 30 && progressSec >= scrobbleThreshold) {
      await scrobbleTrack({
        artist: finalArtist,
        track: finalTitle,
        album: track.album,
        timestampSec: startedAtSec,
        durationSec: Math.floor(durationSec),
      });

      hasScrobbledCurrent = true;
      console.log(`[SCROBBLED] ${finalArtist} - ${finalTitle}`);
    }
  } catch (error) {
    console.error('[ERROR] Poller cycle failed:', error.message);
  }
}

export function startScrobblePoller(intervalMs = 10000) {
  console.log(`[INFO] PurgeFM Auto-Scrobbler started (${intervalMs / 1000}s interval)`);
  pollPlayback();
  return setInterval(pollPlayback, intervalMs);
}
