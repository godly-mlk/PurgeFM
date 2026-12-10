import https from 'https'; // HTTPS 서버 구동을 위한 Node.js 내장 모듈
import express from 'express'; // Express 웹 프레임워크
import dotenv from 'dotenv'; // .env 환경 변수 로더
import selfsigned from 'selfsigned'; // 로컬 개발용 자체 서명 SSL 인증서 생성기

dotenv.config(); // 프로젝트 루트의 .env 파일을 로드하여 process.env 객체에 환경 변수 등록

const app = express();
const PORT = process.env.PORT || 3000; // .env에 지정된 포트 사용 (기본값: 3000)

app.use(express.json()); // JSON 형식의 요청 본문(Request Body) 파싱 미들웨어

// 라우팅 정의

app.get('/', (req, res) => {
  res.send('PurgeFM API Server is running.');
});

app.get('/login', (req, res) => {
  // 요청할 OAuth 권한 범위 (현재 재생 중인 트랙 및 재생 상태 조회)
  const scope = 'user-read-currently-playing user-read-playback-state';
  
  // Spotify 인증 엔드포인트용 쿼리 파라미터 직렬화
  const params = new URLSearchParams({
    response_type: 'code',                           // Authorization Code Grant 방식 지정
    client_id: process.env.SPOTIFY_CLIENT_ID,        // 애플리케이션 Client ID
    scope: scope,                                    // 요청 권한 범위
    redirect_uri: process.env.SPOTIFY_REDIRECT_URI,  // 인증 완료 후 리다이렉트될 콜백 URI
  });

  // Spotify 공식 OAuth 인증 페이지로 리다이렉트
  res.redirect(`https://accounts.spotify.com/authorize?${params.toString()}`);
});

// OAuth 인증 완료 후 Authorization Code를 수신하는 콜백 라우트
app.get('/callback', async (req, res) => {
  const code = req.query.code || null;

  if (!code) {
    return res.status(400).send('Authorization code is missing. Please retry authentication.');
  }

  try {
    // HTTP Basic 인증 헤더 생성 (Client ID와 Secret을 콜론으로 결합 후 Base64 인코딩)
    const authHeader = Buffer.from(
      `${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`
    ).toString('base64');

    // Authorization Code를 Access Token 및 Refresh Token으로 교환 요청
    const tokenResponse = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
      }),
    });

    const tokenData = await tokenResponse.json();

    console.log('[INFO] Spotify OAuth tokens issued successfully:', tokenData);
    res.send('Spotify authentication completed successfully.');
  } catch (error) {
    console.error('[ERROR] Failed to exchange authorization code for tokens:', error);
    res.status(500).send('Internal Server Error: Failed to issue authentication tokens.');
  }
});

// 현재 재생 중인 트랙 메타데이터 및 ISRC 조회 라우트
app.get('/now-playing', async (req, res) => {
  try {
    // Refresh Token을 사용하여 신규 Access Token 갱신
    const authHeader = Buffer.from(
      `${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`
    ).toString('base64');

    const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: process.env.SPOTIFY_REFRESH_TOKEN,
      }),
    });
    const { access_token } = await tokenRes.json();

    // 발급받은 Access Token으로 Spotify 현재 재생 트랙 엔드포인트 호출
    const playerRes = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
      headers: {
        'Authorization': `Bearer ${access_token}`,
      },
    });

    // 활성 재생 세션이 없거나 오류가 발생한 경우 (HTTP 204 No Content 등)
    // 1) 진짜 재생 중인 곡이 없거나(204) 비공개 세션인 경우
    if (playerRes.status === 204) {
      return res.json({ isPlaying: false, status: 204, message: 'No active playback (or Private Session is ON).' });
    }

    // 2) 토큰 문제나 권한 에러(401, 403 등)가 난 경우 실제 에러 내용 출력!
    if (!playerRes.ok) {
      const errText = await playerRes.text();
      console.error('[ERROR] Spotify API response:', playerRes.status, errText);
      return res.status(playerRes.status).json({ status: playerRes.status, error: errText });
    }

    const song = await playerRes.json();

    // 로컬라이징된 트랙 메타데이터 및 국제 표준 녹음 코드(ISRC) 추출
    const result = {
      isPlaying: song.is_playing,
      localizedTitle: song.item.name,                                // 로컬라이징된 트랙명
      localizedArtist: song.item.artists.map(a => a.name).join(', '), // 아티스트명 목록
      album: song.item.album.name,
      isrc: song.item.external_ids?.isrc || null,                    // 원제 조회를 위한 ISRC 식별자
      durationMs: song.item.duration_ms,
      progressMs: song.progress_ms,
    };

    res.json(result);
  } catch (error) {
    console.error('[ERROR] Failed to fetch currently playing track:', error);
    res.status(500).json({ error: 'Failed to retrieve playback information.' });
  }
});

// 브라우저 보안 표준(2048-bit RSA, SHA-256)을 충족하는 로컬 개발용 SSL 인증서 생성
const attrs = [{ name: 'commonName', value: '127.0.0.1' }];
const pems = await selfsigned.generate(attrs, {
  days: 365,
  keySize: 2048,
  algorithm: 'sha256',
});

// HTTPS 서버 인스턴스 생성 및 수신 대기
https.createServer({ key: pems.private, cert: pems.cert }, app).listen(PORT, '127.0.0.1', () => {
  console.log(`[INFO] PurgeFM HTTPS server listening on https://127.0.0.1:${PORT}`);
});