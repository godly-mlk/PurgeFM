function getBasicAuthHeader() {
  return Buffer.from(
    `${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`
  ).toString('base64');
}

export function getSpotifyAuthUrl() {
  const scope = [
    'user-read-currently-playing',
    'user-read-playback-state',
    'playlist-read-private',
    'playlist-read-collaborative',
  ].join(' ');

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.SPOTIFY_CLIENT_ID,
    scope,
    redirect_uri: process.env.SPOTIFY_REDIRECT_URI,
  });

  return `https://accounts.spotify.com/authorize?${params.toString()}`;
}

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

export async function getCurrentlyPlaying() {
  const accessToken = await refreshAccessToken();

  const playerRes = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
    },
  });

  if (playerRes.status === 204) {
    return {
      isPlaying: false,
      status: 204,
      message: 'No active playback (or Private Session is ON).',
    };
  }

  if (!playerRes.ok) {
    const errText = await playerRes.text();
    console.error('[ERROR] Spotify API response:', playerRes.status, errText);
    const err = new Error(errText);
    err.status = playerRes.status;
    throw err;
  }

  const song = await playerRes.json();

  // Guard against ads or podcasts where item is null
  if (!song.item) {
    return {
      isPlaying: song.is_playing ?? false,
      message: 'Unsupported playback item (e.g., advertisement or podcast).',
    };
  }

  return {
    isPlaying: song.is_playing,
    trackId: song.item.id,
    localizedTitle: song.item.name,
    localizedArtist: song.item.artists[0]?.name || '',
    allArtists: song.item.artists.map((a) => a.name),
    album: song.item.album.name,
    isrc: song.item.external_ids?.isrc || null,
    durationMs: song.item.duration_ms,
    progressMs: song.progress_ms,
    albumArt: song.item.album.images?.[0]?.url || null,
  };
}

// Query US market via Client Credentials to bypass regional Korean localization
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

  // Search by ISRC first to handle albums with region-split track IDs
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

export async function getUserPlaylists(limit = 50) {
  const accessToken = await refreshAccessToken();

  const res = await fetch(`https://api.spotify.com/v1/me/playlists?limit=${limit}`, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Spotify Playlists Error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  return (data.items || [])
    .filter(Boolean)
    .map((pl) => ({
      id: pl.id,
      name: pl.name,
      description: pl.description || '',
      image: pl.images?.[0]?.url || null,
      trackCount: pl.tracks?.total ?? pl.items?.total ?? 0,
      owner: pl.owner?.display_name || '',
      isPublic: pl.public,
      externalUrl: pl.external_urls?.spotify || null,
    }));
}

export async function getPlaylistTracks(playlistId, limit = 50, offset = 0) {
  const accessToken = await refreshAccessToken();

  // 1. 플레이리스트 전체 메타데이터 조회 (fields 파라미터 없이 안전하게 호출)
  const metaRes = await fetch(
    `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}`,
    {
      headers: {
        'Authorization': `Bearer ${accessToken}`,
      },
    }
  );

  if (!metaRes.ok) {
    const errText = await metaRes.text();
    throw new Error(`Spotify Playlist Meta Error (${metaRes.status}): ${errText}`);
  }

  const plData = await metaRes.json();
  const totalTracks = plData.tracks?.total ?? plData.items?.total ?? 0;

  // 2. 페이지 트랙 목록 조회 (/items 우선 -> /tracks -> 기본 응답 내부 배열 슬라이싱 폴백)
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  }).toString();

  let rawItems = null;
  let resolvedTotal = totalTracks;

  const itemsRes = await fetch(
    `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/items?${query}`,
    {
      headers: { 'Authorization': `Bearer ${accessToken}` },
    }
  );

  if (itemsRes.ok) {
    const itemsData = await itemsRes.json();
    rawItems = itemsData.items || [];
    if (typeof itemsData.total === 'number') resolvedTotal = itemsData.total;
  } else {
    const tracksRes = await fetch(
      `https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}/tracks?${query}`,
      {
        headers: { 'Authorization': `Bearer ${accessToken}` },
      }
    );

    if (tracksRes.ok) {
      const tracksData = await tracksRes.json();
      rawItems = tracksData.items || [];
      if (typeof tracksData.total === 'number') resolvedTotal = tracksData.total;
    } else {
      const container = plData.items || plData.tracks || {};
      const fullList = Array.isArray(container) ? container : (container.items || []);
      rawItems = fullList.slice(offset, offset + limit);
      if (!resolvedTotal) resolvedTotal = fullList.length;
    }
  }

  const tracks = (rawItems || [])
    .map((entry) => ({
      t: entry?.track || entry?.item || (entry?.type === 'track' ? entry : null),
      addedAt: entry?.added_at || null,
    }))
    .filter(({ t }) => t && (t.type === 'track' || t.name))
    .map(({ t, addedAt }) => ({
      trackId: t.id,
      localizedTitle: t.name,
      localizedArtist: t.artists?.[0]?.name || '',
      allArtists: (t.artists || []).map((a) => a.name),
      album: t.album?.name || '',
      isrc: t.external_ids?.isrc || null,
      durationMs: t.duration_ms,
      albumArt: t.album?.images?.[0]?.url || null,
      addedAt,
    }));

  return {
    id: plData.id,
    name: plData.name,
    description: plData.description || '',
    image: plData.images?.[0]?.url || null,
    owner: plData.owner?.display_name || '',
    totalTracks: resolvedTotal,
    limit,
    offset,
    tracks,
  };
}
const albumArtCache = new Map();

export async function searchAlbumArt(artist, album) {
  if (!album) return null;
  const cacheKey = `${(artist || '').toLowerCase()}::${album.toLowerCase()}`;
  if (albumArtCache.has(cacheKey)) {
    return albumArtCache.get(cacheKey);
  }

  try {
    const token = await getAccessToken(); // services/spotify.js 내부의 기존 액세스 토큰 함수명과 맞춰줘!
    const q = artist ? `album:${album} artist:${artist}` : `album:${album}`;
    const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(q)}&type=album&market=US&limit=1`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (res.ok) {
      const data = await res.json();
      const coverUrl = data?.albums?.items?.[0]?.images?.[0]?.url || null;
      if (coverUrl) {
        albumArtCache.set(cacheKey, coverUrl);
        return coverUrl;
      }
    }
  } catch (err) {
    console.warn('[WARN] Spotify album art lookup failed:', err.message);
  }

  return null;
}