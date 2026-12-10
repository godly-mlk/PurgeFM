import express from 'express'; // Express 웹 프레임워크
import dotenv from 'dotenv'; // .env 환경 변수 로더
import {
  getSpotifyAuthUrl,
  exchangeCodeForTokens,
  getCurrentlyPlaying,
  getGlobalTrackTitle,
} from './services/spotify.js';
import {
  lookupMetadataByIsrc,
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './services/musicbrainz.js';
import {
  getLastFmAuthUrl,
  getLastFmSession,
  scrobbleTrack,
} from './services/lastfm.js';
import { startScrobblePoller } from './services/poller.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// 제목 정규화 헬퍼
async function resolveNormalizedTrack(spotifyTrack) {
  let mbMetadata = null;
  try {
    mbMetadata = await lookupMetadataByIsrc(spotifyTrack.isrc);
  } catch (mbError) {
    console.warn('[WARN] MusicBrainz lookup failed, falling back to Spotify metadata:', mbError.message);
  }

  let finalTitle = mbMetadata?.title || spotifyTrack.localizedTitle;
  const finalArtist = mbMetadata?.artist || spotifyTrack.localizedArtist;

  // 1. 한글이 남아있으면 Spotify US 마켓에서 공식 영문 제목 조회
  if (/[가-힣]/.test(finalTitle) && (spotifyTrack.trackId || spotifyTrack.isrc)) {
    const usTitle = await getGlobalTrackTitle(spotifyTrack.trackId, spotifyTrack.isrc);
    if (usTitle && !/[가-힣]/.test(usTitle)) {
      finalTitle = formatToHyphenStyle(usTitle);
    }
  }

  // 2. 그래도 "도깨비불 (Illusion)" 처럼 한글 (영문) 형태라면 괄호 안 영문 타이틀 추출
  if (/[가-힣]/.test(finalTitle)) {
    finalTitle = formatToHyphenStyle(extractEnglishFromBilingual(finalTitle));
  }

  return { finalTitle, finalArtist, mbMetadata };
}

// UptimeRobot 헬스체크(핑)용 기본 라우트
app.get('/', (req, res) => {
  res.status(200).send('PurgeFM Cloud Server is alive and scrobbling.');
});

app.get('/login', (req, res) => {
  res.redirect(getSpotifyAuthUrl());
});

app.get('/callback', async (req, res) => {
  const code = req.query.code || null;
  if (!code) {
    return res.status(400).send('Authorization code is missing.');
  }

  try {
    const tokenData = await exchangeCodeForTokens(code);
    console.log('[INFO] Spotify OAuth tokens issued successfully:', tokenData);
    res.send('Spotify authentication completed successfully.');
  } catch (error) {
    console.error('[ERROR] Failed to exchange authorization code for tokens:', error);
    res.status(500).send('Internal Server Error.');
  }
});

app.get('/now-playing', async (req, res) => {
  try {
    const spotifyTrack = await getCurrentlyPlaying();
    if (!spotifyTrack.isPlaying || !spotifyTrack.isrc) {
      return res.json(spotifyTrack);
    }

    const { finalTitle, finalArtist, mbMetadata } = await resolveNormalizedTrack(spotifyTrack);
    res.json({
      ...spotifyTrack,
      finalTitle,
      finalArtist,
      musicbrainz: mbMetadata,
    });
  } catch (error) {
    console.error('[ERROR] Failed to fetch currently playing track:', error);
    const status = error.status || 500;
    res.status(status).json({ status, error: error.message || 'Failed to retrieve playback information.' });
  }
});

app.get('/lastfm/login', (req, res) => {
  const host = req.get('host');
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const callbackUrl = `${protocol}://${host}/lastfm/callback`;
  res.redirect(getLastFmAuthUrl(callbackUrl));
});

app.get('/lastfm/callback', async (req, res) => {
  const token = req.query.token;
  if (!token) {
    return res.status(400).send('Last.fm token is missing.');
  }

  try {
    const session = await getLastFmSession(token);
    console.log(`User: ${session.name} / LASTFM_SESSION_KEY=${session.key}`);
    res.send(`Last.fm auth success! User: ${session.name}`);
  } catch (error) {
    console.error('[ERROR] Failed to get Last.fm session:', error);
    res.status(500).send(`Last.fm session error: ${error.message}`);
  }
});

app.get('/scrobble-test', async (req, res) => {
  try {
    const spotifyTrack = await getCurrentlyPlaying();
    if (!spotifyTrack.isPlaying) {
      return res.json({ message: '현재 재생 중인 곡이 없어서 스크로블하지 않았습니다.' });
    }

    const { finalTitle, finalArtist } = await resolveNormalizedTrack(spotifyTrack);
    const scrobbleResult = await scrobbleTrack({
      artist: finalArtist,
      track: finalTitle,
      album: spotifyTrack.album,
      timestampSec: Math.floor((Date.now() - spotifyTrack.progressMs) / 1000),
      durationSec: Math.floor(spotifyTrack.durationMs / 1000),
    });

    res.json({
      message: 'Scrobble sent successfully!',
      scrobbled: { artist: finalArtist, track: finalTitle, album: spotifyTrack.album },
      lastfmResponse: scrobbleResult,
    });
  } catch (error) {
    console.error('[ERROR] Scrobble test failed:', error);
    res.status(500).json({ error: error.message });
  }
});

// 클라우드 서버용 HTTP 수신 대기 (Render가 외부 HTTPS를 자동 처리함)
app.listen(PORT, '0.0.0.0', () => {
  console.log(`[INFO] PurgeFM Server listening on port ${PORT}`);
  startScrobblePoller(10000);
});