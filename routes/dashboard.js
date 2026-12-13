import { Router } from 'express';
import { getCurrentlyPlaying } from '../services/spotify.js';
import { scrobbleTrack } from '../services/lastfm.js';
import {
  getDashboardState,
  resolveNormalizedTrack,
  syncScrobblesWithLastFm,
  deleteScrobbleByIndex,
} from '../services/poller.js';

const DEFAULT_USER_ID = 'default';

async function loadUserContext(req, credentialsService) {
  const userId = req.user?.id ?? DEFAULT_USER_ID;
  if (!credentialsService || userId === DEFAULT_USER_ID) {
    return { userId, creds: { user_id: userId } };
  }
  const creds = (await credentialsService.getByUserId(userId)) || {};
  return { userId, creds: { ...creds, user_id: userId } };
}

export function createDashboardRouter({ credentialsService } = {}) {
  const router = Router();

  router.get('/api/dashboard', async (req, res) => {
    try {
      const { userId, creds } = await loadUserContext(req, credentialsService);
      // Scope dashboard state to the active user so concurrent accounts do not see each other's playback.
      res.json(getDashboardState(userId, creds.lastfm_username));
    } catch (err) {
      console.error('[ERROR] Failed to load dashboard state:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/api/scrobbles/sync', async (req, res) => {
    try {
      const { userId, creds } = await loadUserContext(req, credentialsService);
      const result = await syncScrobblesWithLastFm(userId, creds);
      res.json(result);
    } catch (err) {
      console.error('[ERROR] Failed to sync scrobbles with Last.fm:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.delete('/api/scrobbles/:index', async (req, res) => {
    try {
      const { userId } = await loadUserContext(req, credentialsService);
      const result = await deleteScrobbleByIndex(req.params.index, userId);
      if (!result.deleted) {
        return res.status(404).json({ error: 'Scrobble not found.' });
      }
      res.json({ success: true, total: result.total });
    } catch (err) {
      console.error('[ERROR] Failed to delete scrobble:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/now-playing', async (req, res) => {
    try {
      const { creds } = await loadUserContext(req, credentialsService);
      const spotifyTrack = await getCurrentlyPlaying(creds, credentialsService);
      if (!spotifyTrack.isPlaying || !spotifyTrack.isrc) {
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

  router.get('/scrobble-test', async (req, res) => {
    try {
      const { creds } = await loadUserContext(req, credentialsService);
      const spotifyTrack = await getCurrentlyPlaying(creds, credentialsService);
      if (!spotifyTrack.isPlaying) {
        return res.json({ message: 'No track currently playing.' });
      }

      const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist } =
        await resolveNormalizedTrack(spotifyTrack, creds);
      // Send test scrobbles with the current user's Last.fm credentials instead of global env state.
      const scrobbleResult = await scrobbleTrack(
        {
          artist: finalArtist,
          track: finalTitle,
          album: finalAlbum,
          albumArtist: finalAlbumArtist,
          timestampSec: Math.floor((Date.now() - spotifyTrack.progressMs) / 1000),
          durationSec: Math.floor(spotifyTrack.durationMs / 1000),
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