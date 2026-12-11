import { Router } from 'express';
import { getCurrentlyPlaying } from '../services/spotify.js';
import { scrobbleTrack } from '../services/lastfm.js';
import {
  getDashboardState,
  resolveNormalizedTrack,
  syncScrobblesWithLastFm,
  deleteScrobbleByIndex,
} from '../services/poller.js';

const router = Router();

router.get('/api/dashboard', (req, res) => {
  res.json(getDashboardState());
});

router.post('/api/scrobbles/sync', async (req, res) => {
  try {
    const result = await syncScrobblesWithLastFm();
    res.json(result);
  } catch (err) {
    console.error('[ERROR] Failed to sync scrobbles with Last.fm:', err.message);
    res.status(500).json({ error: err.message });
  }
});

router.delete('/api/scrobbles/:index', async (req, res) => {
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

router.get('/now-playing', async (req, res) => {
  try {
    const spotifyTrack = await getCurrentlyPlaying();
    if (!spotifyTrack.isPlaying || !spotifyTrack.isrc) {
      return res.json(spotifyTrack);
    }

    const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist, mbMetadata } =
      await resolveNormalizedTrack(spotifyTrack);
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
    const spotifyTrack = await getCurrentlyPlaying();
    if (!spotifyTrack.isPlaying) {
      return res.json({ message: 'No track currently playing.' });
    }

    const { finalTitle, finalArtist, finalAlbum, finalAlbumArtist } =
      await resolveNormalizedTrack(spotifyTrack);
    const scrobbleResult = await scrobbleTrack({
      artist: finalArtist,
      track: finalTitle,
      album: finalAlbum,
      albumArtist: finalAlbumArtist,
      timestampSec: Math.floor((Date.now() - spotifyTrack.progressMs) / 1000),
      durationSec: Math.floor(spotifyTrack.durationMs / 1000),
    });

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

export default router;