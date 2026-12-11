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

export async function getPlaylistTracks(playlistId, limit = 100) {
  const accessToken = await refreshAccessToken();

  const plRes = await fetch(`https://api.spotify.com/v1/playlists/${encodeURIComponent(playlistId)}`, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
    },
  });

  if (!plRes.ok) {
    const errText = await plRes.text();
    throw new Error(`Spotify Playlist Detail Error (${plRes.status}): ${errText}`);
  }

  const plData = await plRes.json();
  const rawContainer = plData.tracks || plData.items || {};
  const items = Array.isArray(rawContainer) ? rawContainer : (rawContainer.items || []);

  const tracks = items
    .map((entry) => ({
      t: entry?.track || entry?.item || (entry?.type === 'track' ? entry : null),
      addedAt: entry?.added_at || null,
    }))
    .filter(({ t }) => t && (t.type === 'track' || t.name))
    .slice(0, limit)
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
    totalTracks: plData.tracks?.total ?? plData.items?.total ?? tracks.length,
    tracks,
  };
}