import { getCurrentlyPlaying, getGlobalTrackTitle } from './spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './musicbrainz.js';
import { updateNowPlaying, scrobbleTrack, getRecentScrobbles } from './lastfm.js';
import { findMatchingOverride } from './overrides.js';

let currentTrackKey = null;
let startedAtSec = null;
let hasScrobbledCurrent = false;

let latestNowPlaying = { isPlaying: false };
const scrobbleHistory = [];
const MAX_HISTORY = 30;

export function getDashboardState() {
  return {
    serverStatus: 'running',
    pollIntervalSec: 10,
    nowPlaying: latestNowPlaying,
    history: scrobbleHistory,
  };
}

export async function resolveNormalizedTrack(track) {
  const matchedRule = findMatchingOverride(track.localizedTitle, track.localizedArtist);
  if (matchedRule) {
    return {
      finalTitle: matchedRule.targetTitle || track.localizedTitle,
      finalArtist: matchedRule.targetArtist || track.localizedArtist,
      mbMetadata: null,
      overridden: true,
    };
  }
  const hasKoreanTitle = /[가-힣]/.test(track.localizedTitle);
  const hasKoreanArtist = /[가-힣]/.test(track.localizedArtist);

  let mbMetadata = null;
  if (hasKoreanTitle || hasKoreanArtist) {
    try {
      mbMetadata = await lookupMetadataByIsrc(track.isrc);
    } catch (mbErr) {
      console.warn('[WARN] MusicBrainz lookup failed:', mbErr.message);
    }
  }

  const extractedEnglish = extractEnglishFromBilingual(track.localizedTitle);
  let finalTitle = track.localizedTitle;
  const finalArtist = hasKoreanArtist ? (mbMetadata?.artist || track.localizedArtist) : track.localizedArtist;

  if (hasKoreanTitle) {
    if (!/[가-힣]/.test(extractedEnglish) && extractedEnglish !== track.localizedTitle) {
      finalTitle = extractedEnglish;
    } else {
      let candidate = mbMetadata?.title || track.localizedTitle;

      if (/[가-힣]/.test(candidate) && (track.trackId || track.isrc)) {
        const usTitle = await getGlobalTrackTitle(track.trackId, track.isrc);
        if (usTitle && !/[가-힣]/.test(usTitle)) {
          candidate = usTitle;
        }
      }

      if (/[가-힣]/.test(candidate)) {
        candidate = extractEnglishFromBilingual(candidate);
      }

      finalTitle = candidate;
    }

    finalTitle = formatToHyphenStyle(finalTitle);
  }

  return { finalTitle, finalArtist, mbMetadata };
}

async function pollPlayback() {
  try {
    const track = await getCurrentlyPlaying();

    if (!track.isPlaying || !track.localizedTitle) {
      currentTrackKey = null;
      hasScrobbledCurrent = false;
      latestNowPlaying = { isPlaying: false };
      return;
    }

    const { finalTitle, finalArtist } = await resolveNormalizedTrack(track);

    latestNowPlaying = {
      isPlaying: true,
      albumArt: track.albumArt,
      originalTitle: track.localizedTitle,
      originalArtist: track.localizedArtist,
      normalizedTitle: finalTitle,
      normalizedArtist: finalArtist,
      album: track.album,
      progressMs: track.progressMs,
      durationMs: track.durationMs,
    };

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

      scrobbleHistory.unshift({
        originalTitle: track.localizedTitle,
        normalizedTitle: finalTitle,
        artist: finalArtist,
        album: track.album,
        albumArt: track.albumArt,
        scrobbledAt: new Date().toISOString(),
      });
      if (scrobbleHistory.length > MAX_HISTORY) {
        scrobbleHistory.pop();
      }

      console.log(`[SCROBBLED] ${finalArtist} - ${finalTitle}`);
    }
  } catch (error) {
    console.error('[ERROR] Poller cycle failed:', error.message);
  }
}

export async function startScrobblePoller(intervalMs = 10000) {
  console.log(`[INFO] PurgeFM Auto-Scrobbler started (${intervalMs / 1000}s interval)`);

  try {
    const initialTracks = await getRecentScrobbles(20);
    if (initialTracks.length > 0) {
      scrobbleHistory.push(...initialTracks.slice(0, MAX_HISTORY));
      console.log(`[INFO] Loaded ${scrobbleHistory.length} recent scrobbles from Last.fm`);
    }
  } catch (err) {
    console.warn('[WARN] Failed to load initial Last.fm history:', err.message);
  }

  pollPlayback();
  return setInterval(pollPlayback, intervalMs);
}