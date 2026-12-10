// Basic 인증 헤더 생성 헬퍼 함수 (중복 제거!)
function getBasicAuthHeader() {
  return Buffer.from(
    `${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`
  ).toString('base64');
}

// 1. OAuth 로그인 페이지 URL 생성
export function getSpotifyAuthUrl() {
  const scope = 'user-read-currently-playing user-read-playback-state';
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.SPOTIFY_CLIENT_ID,
    scope,
    redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
  });

  return `https://accounts.spotify.com/authorize?${params.toString()}`;
}

// 2. Authorization Code -> Access / Refresh Token 교환
export async function exchangeCodeForTokens(code) {
  const tokenResponse = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${getBasicAuthHeader()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
    }),
  });

  if (!tokenResponse.ok) {
    const errText = await tokenResponse.text();
    throw new Error(`Spotify Token Exchange Error (${tokenResponse.status}): ${errText}`);
  }

  return tokenResponse.json();
}

// 3. Refresh Token을 사용하여 신규 Access Token 갱신
export async function refreshAccessToken() {
  const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${getBasicAuthHeader()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: process.env.SPOTIFY_REFRESH_TOKEN,
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new Error(`Spotify Refresh Token Error (${tokenRes.status}): ${errText}`);
  }

  const { access_token } = await tokenRes.json();
  return access_token;
}

// 4. 현재 재생 중인 트랙 및 ISRC 메타데이터 조회
export async function getCurrentlyPlaying() {
  const accessToken = await refreshAccessToken();

  const playerRes = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
    },
  });

  // 재생 중인 곡이 없거나(204) 비공개 세션인 경우
  if (playerRes.status === 204) {
    return {
      isPlaying: false,
      status: 204,
      message: 'No active playback (or Private Session is ON).',
    };
  }

  // 토큰 문제나 권한 에러(401, 403 등)가 난 경우 상태 코드와 에러 내용 보존해서 던지기
  if (!playerRes.ok) {
    const errText = await playerRes.text();
    console.error('[ERROR] Spotify API response:', playerRes.status, errText);
    const err = new Error(errText);
    err.status = playerRes.status;
    throw err;
  }

  const song = await playerRes.json();

  // 광고 재생 중이거나 item이 비어있는 예외 케이스 방어
  if (!song.item) {
    return {
      isPlaying: song.is_playing ?? false,
      message: 'Unsupported playback item (e.g., advertisement or podcast).',
    };
  }

  return {
    isPlaying: song.is_playing,
    trackId: song.item.id,                                         // US 마켓 영문 제목 조회용 트랙 ID
    localizedTitle: song.item.name,                                // 로컬라이징된 트랙명
    localizedArtist: song.item.artists[0]?.name || '',             // 메인(첫 번째) 아티스트명
    allArtists: song.item.artists.map(a => a.name),                // 전체 아티스트 목록 (참고용)
    album: song.item.album.name,
    isrc: song.item.external_ids?.isrc || null,                    // 원제 조회를 위한 ISRC 식별자
    durationMs: song.item.duration_ms,
    progressMs: song.progress_ms,
  };
}

// 5. 앱 전용(Client Credentials) 토큰으로 순수 미국 마켓(market=US) 영문 트랙명 조회
export async function getGlobalTrackTitle(trackId, isrc) {
  const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${getBasicAuthHeader()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }),
  });

  if (!tokenRes.ok) return null;
  const { access_token: appToken } = await tokenRes.json();

  // 1순위: ISRC로 US 마켓 직접 검색 (한국/미국 트랙 ID가 분리된 K-Pop 앨범 대응!)
  if (isrc) {
    const searchUrl = `https://api.spotify.com/v1/search?q=isrc:${encodeURIComponent(isrc)}&type=track&market=US&limit=5`;
    const searchRes = await fetch(searchUrl, {
      headers: { 'Authorization': `Bearer ${appToken}` },
    });

    if (searchRes.ok) {
      const searchData = await searchRes.json();
      const tracks = searchData.tracks?.items || [];
      const englishTrack = tracks.find((t) => t.name && !/[가-힣]/.test(t.name));
      if (englishTrack) return englishTrack.name;
    }
  }

  // 2순위: trackId로 US 마켓 조회
  if (trackId) {
    const res = await fetch(`https://api.spotify.com/v1/tracks/${trackId}?market=US`, {
      headers: { 'Authorization': `Bearer ${appToken}` },
    });
    if (res.ok) {
      const data = await res.json();
      return data.name || null;
    }
  }

  return null;
}