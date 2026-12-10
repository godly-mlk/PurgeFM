import { getCurrentlyPlaying, getGlobalTrackTitle } from './spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './musicbrainz.js';
import { updateNowPlaying, scrobbleTrack } from './lastfm.js';

// 현재 추적 중인 트랙 상태 저장용 메모리 변수
let currentTrackKey = null;
let startedAtSec = null;
let hasScrobbledCurrent = false;

/**
 * 1회 폴링 사이클 실행 함수
 */
async function pollPlayback() {
  try {
    const track = await getCurrentlyPlaying();

    // 재생 중이 아니거나 곡 정보가 없으면 상태 초기화 후 대기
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

    // 1. 새로운 곡으로 바뀌었거나, 루프 재생으로 곡이 처음부터 다시 시작된 경우
    const isNewTrack = trackKey !== currentTrackKey;
    const isReplayed = !isNewTrack && hasScrobbledCurrent && track.progressMs < 15000;

    if (isNewTrack || isReplayed) {
      currentTrackKey = trackKey;
      startedAtSec = Math.floor((Date.now() - track.progressMs) / 1000);
      hasScrobbledCurrent = false;

      // Last.fm "Scrobbling now" 상태 전송!
      await updateNowPlaying({
        artist: finalArtist,
        track: finalTitle,
        album: track.album,
        durationSec: Math.floor(track.durationMs / 1000),
      });

      console.log(`[NOW PLAYING] ${finalArtist} - ${finalTitle}`);
    }

    // 2. Last.fm 공식 스크로블 조건 체크 (30초 이상 트랙 && 50% 또는 4분 이상 재생 && 아직 미전송)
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

/**
 * 백그라운드 자동 스크로블러 시작
 * @param {number} intervalMs - 폴링 주기 (기본값: 10초)
 */
export function startScrobblePoller(intervalMs = 10000) {
  console.log(`[INFO] PurgeFM Auto-Scrobbler started (polling every ${intervalMs / 1000}s)`);
  pollPlayback(); // 서버 켜지자마자 즉시 1회 체크
  return setInterval(pollPlayback, intervalMs);
}
