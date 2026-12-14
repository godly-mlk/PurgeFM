import { Router } from 'express';
import { getCurrentlyPlaying } from '../services/spotify.js';
import { scrobbleTrack } from '../services/lastfm.js';
import {
  getDashboardState,
  resolveNormalizedTrack,
  syncScrobblesWithLastFm,
  deleteScrobbleByIndex,
} from '../services/poller.js';
import { requireAuth } from './auth.js';

async function loadUserContext(req, credentialsService) {
  const userId = req.user.id;
  if (!credentialsService) {
    return { userId, creds: { user_id: userId } };
  }
  const creds = (await credentialsService.getByUserId(userId)) || {};
  return { userId, creds: { ...creds, user_id: userId } };
}

export function createDashboardRouter({ credentialsService } = {}) {
  const router = Router();

  router.get('/api/dashboard', async (req, res) => {
    try {
      if (!req.user?.id) {
        return res.json({
          serverStatus: 'running',
          authenticated: false,
          pollIntervalSec: 10,
          lastfmUsername: null,
          nowPlaying: { isPlaying: false },
          history: [],
        });
      }

      const { userId, creds } = await loadUserContext(req, credentialsService);
      const lastfmUsername = creds.lastfmUsername || creds.lastfm_username || null;
      const state = getDashboardState(userId, lastfmUsername);
      res.json({
        ...state,
        authenticated: true,
      });
    } catch (err) {
      console.error('[ERROR] Failed to load dashboard state:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/scrobbles/sync', requireAuth, async (req, res) => {
    try {
      const { userId, creds } = await loadUserContext(req, credentialsService);
      const result = await syncScrobblesWithLastFm(userId, creds);
      res.json(result);
    } catch (err) {
      console.error('[ERROR] Failed to sync scrobbles with Last.fm:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/api/scrobbles/:index', requireAuth, async (req, res) => {
    try {
      const idx = Number(req.params.index);
      if (!Number.isInteger(idx) || idx < 0) {
        return res.status(400).json({ error: 'Invalid scrobble index.' });
      }
      const { userId } = await loadUserContext(req, credentialsService);
      const result = await deleteScrobbleByIndex(idx, userId);
      if (!result.deleted) {
        return res.status(404).json({ error: 'Scrobble not found.' });
      }
      res.json({ success: true, total: result.total });
    } catch (err) {
      console.error('[ERROR] Failed to delete scrobble:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/now-playing', requireAuth, async (req, res) => {
    try {
      const { creds } = await loadUserContext(req, credentialsService);
      const spotifyTrack = await getCurrentlyPlaying(creds, credentialsService);
      if (!spotifyTrack.isPlaying) {
        return res.json(spotifyTrack);
      }

      const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist, mbMetadata } =
        await resolveNormalizedTrack(spotifyTrack, creds);
      res.json({
        ...spotifyTrack,
        finalTitle,
        finalArtist,
        finalAlbum,
        finalAlbumArtist,
        musicbrainz: mbMetadata,
      });
    } catch (error) {
      console.error('[ERROR] Failed to fetch playback:', error.message);
      const status = error.status || 500;
      res.status(status).json({ status, error: error.message || 'Failed to retrieve playback.' });
    }
  });

  router.get('/scrobble-test', requireAuth, async (req, res) => {
    try {
      const { creds } = await loadUserContext(req, credentialsService);
      const spotifyTrack = await getCurrentlyPlaying(creds, credentialsService);
      if (!spotifyTrack.isPlaying) {
        return res.json({ message: 'No track currently playing.' });
      }

      const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist } =
        await resolveNormalizedTrack(spotifyTrack, creds);
      const progressMs = Math.max(0, Number(spotifyTrack.progressMs || 0));
      const durationMs = Math.max(0, Number(spotifyTrack.durationMs || 0));

      const scrobbleResult = await scrobbleTrack(
        {
          artist: finalArtist,
          track: finalTitle,
          album: finalAlbum,
          albumArtist: finalAlbumArtist,
          timestampSec: Math.floor((Date.now() - progressMs) / 1000),
          durationSec: Math.floor(durationMs / 1000),
        },
        creds
      );

      res.json({
        message: 'Scrobble sent.',
        scrobbled: {
          artist: finalArtist,
          track: finalTitle,
          album: finalAlbum,
          albumArtist: finalAlbumArtist,
        },
        lastfmResponse: scrobbleResult,
      });
    } catch (error) {
      console.error('[ERROR] Scrobble test failed:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  return router;
}

export default createDashboardRouter;