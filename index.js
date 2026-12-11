/**
 * ============================================================================
 * [PurgeFM - SaaS & Stabilization TODO Roadmap]
 * ============================================================================
 *
 * [Phase 1: Core Bugfix & Custom Overrides]
 * - TODO(1): Fix bilingual title regex parsing bug (e.g., preserve English
 *            parentheses like "3RACHA (Bang Chan, Changbin, Han)" after Korean).
 * - TODO(2): Implement CRUD API & dashboard UI for custom artist/track/album overrides.
 *
 * [Phase 2: Persistent Database (PostgreSQL / Neon)]
 * - TODO(3): Migrate from ephemeral in-memory/file storage to PostgreSQL.
 * - TODO(4): Set up multi-tenant tables: `users`, `scrobbles`, `overrides`.
 *
 * [Phase 3: Multi-User BYOK Auth & Security]
 * - TODO(5): Remove hardcoded `.env` user tokens; build BYOK onboarding UI
 *            (User inputs own Spotify Client ID/Secret + Last.fm OAuth connect).
 * - TODO(6): Encrypt stored user secrets/tokens using AES-256-GCM.
 * - TODO(7): Add session/JWT auth middleware + OAuth `state` CSRF validation.
 *
 * [Phase 4: Multi-User Poller & Launch]
 * - TODO(8): Refactor background poller to iterate active DB users safely
 *            (`Promise.allSettled` + rate-limit handling).
 * - TODO(9): Prepare public repo (`README.md` with Hosted vs Self-Host guide
 *            & `.env.example`).
 * ============================================================================
 */

import express from 'express';
import dotenv from 'dotenv';
import { initDatabase } from './db/index.js';
import {
  getSpotifyAuthUrl,
  exchangeCodeForTokens,
  getCurrentlyPlaying,
  getUserPlaylists,
  getPlaylistTracks,
} from './services/spotify.js';
import {
  getLastFmAuthUrl,
  getLastFmSession,
  scrobbleTrack,
} from './services/lastfm.js';
import {
  startScrobblePoller,
  getDashboardState,
  resolveNormalizedTrack,
  syncScrobblesWithLastFm,
  deleteScrobbleByIndex,
} from './services/poller.js';
import {
  initOverridesStore,
  findMatchingOverride,
  getAllOverrides,
  createOverride,
  updateOverride,
  deleteOverride,
} from './services/overrides.js';
import {
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from './services/musicbrainz.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static('public'));
app.use(express.json());

// Generates a lightweight normalized preview for playlist tracks without extra external lookups.
function previewNormalizePlaylistTrack(track) {
  const override = findMatchingOverride(track.localizedTitle, track.localizedArtist);

  const extractedTitle = extractEnglishFromBilingual(track.localizedTitle) || track.localizedTitle;
  const extractedArtist = extractEnglishFromBilingual(track.localizedArtist) || track.localizedArtist;
  const extractedAlbum = track.album
    ? extractEnglishFromBilingual(track.album) || track.album
    : '';

  return {
    title: override?.targetTitle || formatToHyphenStyle(extractedTitle),
    artist: override?.targetArtist || extractedArtist,
    album: override?.targetAlbum || (extractedAlbum ? formatToHyphenStyle(extractedAlbum) : ''),
  };
}

app.get('/api/dashboard', (req, res) => {
  res.json(getDashboardState());
});

app.post('/api/scrobbles/sync', async (req, res) => {
  try {
    const result = await syncScrobblesWithLastFm();
    res.json(result);
  } catch (err) {
    console.error('[ERROR] Failed to sync scrobbles with Last.fm:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/scrobbles/:index', async (req, res) => {
  try {
    const result = await deleteScrobbleByIndex(req.params.index);
    if (!result.deleted) {
      return res.status(404).json({ error: 'Scrobble not found.' });
    }
    res.json({ success: true, total: result.total });
  } catch (err) {
    console.error('[ERROR] Failed to delete scrobble:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/overrides', (req, res) => {
  res.json(getAllOverrides());
});

app.post('/api/overrides', async (req, res) => {
  try {
    const { matchTitle, matchArtist, targetTitle, targetArtist, targetAlbum } = req.body;
    if ((!matchTitle && !matchArtist) || (!targetTitle && !targetArtist && !targetAlbum)) {
      return res.status(400).json({
        error: 'Match criteria and at least one target field (title, artist, or album) are required.',
      });
    }
    const created = await createOverride({
      matchTitle,
      matchArtist,
      targetTitle,
      targetArtist,
      targetAlbum,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error('[ERROR] Failed to create override:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/overrides/:id', async (req, res) => {
  try {
    const updated = await updateOverride(req.params.id, req.body);
    if (!updated) {
      return res.status(404).json({ error: 'Override rule not found.' });
    }
    res.json(updated);
  } catch (err) {
    console.error('[ERROR] Failed to update override:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/overrides/:id', async (req, res) => {
  try {
    const deleted = await deleteOverride(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Override rule not found.' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[ERROR] Failed to delete override:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/playlists', async (req, res) => {
  try {
    const playlists = await getUserPlaylists();
    res.json(playlists);
  } catch (error) {
    console.error('[ERROR] Failed to fetch playlists:', error.message);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/playlists/:id/tracks', async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

    const detail = await getPlaylistTracks(req.params.id, limit, offset);
    const normalizedTracks = detail.tracks.map((t) => {
      const normalized = previewNormalizePlaylistTrack(t);
      return {
        ...t,
        normalizedTitle: normalized.title,
        normalizedArtist: normalized.artist,
        normalizedAlbum: normalized.album,
      };
    });

    res.json({
      ...detail,
      tracks: normalizedTracks,
    });
  } catch (err) {
    console.error('[ERROR] Failed to fetch playlist tracks:', err.message);
    res.status(500).json({ error: err.message });
  }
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
    await exchangeCodeForTokens(code);
    console.log('[INFO] Spotify OAuth tokens exchanged successfully.');
    res.send('Spotify authentication completed.');
  } catch (error) {
    console.error('[ERROR] Token exchange failed:', error.message);
    res.status(500).send('Internal Server Error.');
  }
});

app.get('/now-playing', async (req, res) => {
  try {
    const spotifyTrack = await getCurrentlyPlaying();
    if (!spotifyTrack.isPlaying || !spotifyTrack.isrc) {
      return res.json(spotifyTrack);
    }

    const { finalTitle, finalArtist, finalAlbum, mbMetadata } =
      await resolveNormalizedTrack(spotifyTrack);
    res.json({
      ...spotifyTrack,
      finalTitle,
      finalArtist,
      finalAlbum,
      musicbrainz: mbMetadata,
    });
  } catch (error) {
    console.error('[ERROR] Failed to fetch playback:', error.message);
    const status = error.status || 500;
    res.status(status).json({ status, error: error.message || 'Failed to retrieve playback.' });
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
    console.log(`[INFO] Last.fm session authenticated for user: ${session.name}`);
    res.send(`Last.fm auth success! User: ${session.name}`);
  } catch (error) {
    console.error('[ERROR] Last.fm session failed:', error.message);
    res.status(500).send(`Last.fm session error: ${error.message}`);
  }
});

app.get('/scrobble-test', async (req, res) => {
  try {
    const spotifyTrack = await getCurrentlyPlaying();
    if (!spotifyTrack.isPlaying) {
      return res.json({ message: 'No track currently playing.' });
    }

    const { finalTitle, finalArtist, finalAlbum } = await resolveNormalizedTrack(spotifyTrack);
    const scrobbleResult = await scrobbleTrack({
      artist: finalArtist,
      track: finalTitle,
      album: finalAlbum,
      timestampSec: Math.floor((Date.now() - spotifyTrack.progressMs) / 1000),
      durationSec: Math.floor(spotifyTrack.durationMs / 1000),
    });

    res.json({
      message: 'Scrobble sent.',
      scrobbled: { artist: finalArtist, track: finalTitle, album: finalAlbum },
      lastfmResponse: scrobbleResult,
    });
  } catch (error) {
    console.error('[ERROR] Scrobble test failed:', error.message);
    res.status(500).json({ error: error.message });
  }
});

async function bootstrap() {
  const dbConnected = await initDatabase();
  await initOverridesStore(dbConnected);

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[INFO] PurgeFM listening on port ${PORT}`);
    startScrobblePoller(10000);
  });

  const shutdown = (signal) => {
    console.log(`[INFO] Received ${signal}. Shutting down PurgeFM cleanly...`);
    server.close(() => {
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap();