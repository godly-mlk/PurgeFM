import { Router } from 'express';
import { getUserPlaylists, getPlaylistTracks } from '../services/spotify.js';
import {
  findMatchingOverride,
  getAllOverrides,
  createOverride,
  updateOverride,
  deleteOverride,
} from '../services/overrides.js';
import {
  formatToHyphenStyle,
  extractEnglishFromBilingual,
} from '../services/musicbrainz.js';

import { cleanStr } from '../services/credentials.js';

const DEFAULT_USER_ID = 'default';

async function loadUserCredentials(req, credentialsService) {
  const userId = req.user?.id ?? DEFAULT_USER_ID;
  if (!credentialsService || userId === DEFAULT_USER_ID) {
    return { user_id: userId };
  }
  const creds = (await credentialsService.getByUserId(userId)) || {};
  return { ...creds, user_id: userId };
}

// Generate a lightweight normalized preview for playlist tracks without extra external lookups.
function previewNormalizePlaylistTrack(track) {
  const override = findMatchingOverride(track.localizedTitle, track.localizedArtist);

  const extractedTitle = extractEnglishFromBilingual(track.localizedTitle) || track.localizedTitle;
  const extractedArtist =
    extractEnglishFromBilingual(track.localizedArtist) || track.localizedArtist;
  const extractedAlbum = track.album
    ? extractEnglishFromBilingual(track.album) || track.album
    : '';

  return {
    title: cleanStr(override?.targetTitle) || formatToHyphenStyle(extractedTitle),
    artist: cleanStr(override?.targetArtist) || extractedArtist,
    album:
      cleanStr(override?.targetAlbum) || (extractedAlbum ? formatToHyphenStyle(extractedAlbum) : ''),
  };
}

export function createLibraryRouter({ credentialsService } = {}) {
  const router = Router();

  router.get('/api/overrides', (req, res) => {
    res.json(getAllOverrides());
  });

  router.post('/api/overrides', async (req, res) => {
    try {
      const {
        matchTitle,
        matchArtist,
        targetTitle,
        targetArtist,
        targetAlbum,
        targetAlbumArtist,
      } = req.body;
      if (
        (!matchTitle && !matchArtist) ||
        (!targetTitle && !targetArtist && !targetAlbum && !targetAlbumArtist)
      ) {
        return res.status(400).json({
          error:
            'Match criteria and at least one target field (title, artist, album, or album artist) are required.',
        });
      }
      const created = await createOverride({
        matchTitle,
        matchArtist,
        targetTitle,
        targetArtist,
        targetAlbum,
        targetAlbumArtist,
      });
      res.status(201).json(created);
    } catch (err) {
      console.error('[ERROR] Failed to create override:', err.message);
      res.status(500).json({ error: err.message });
    }
  });

  router.put('/api/overrides/:id', async (req, res) => {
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

  router.delete('/api/overrides/:id', async (req, res) => {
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

  router.get('/api/playlists', async (req, res) => {
    try {
      const creds = await loadUserCredentials(req, credentialsService);
      // Scope playlist retrieval to the authenticated user's Spotify token instead of global env state.
      const playlists = await getUserPlaylists(50, creds, credentialsService);
      res.json(playlists);
    } catch (error) {
      console.error('[ERROR] Failed to fetch playlists:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  router.get('/api/playlists/:id/tracks', async (req, res) => {
    try {
      const creds = await loadUserCredentials(req, credentialsService);
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
      const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);

      // Pass user credentials so track lookups refresh and read from that user's token.
      const detail = await getPlaylistTracks(req.params.id, limit, offset, creds, credentialsService);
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

  return router;
}

export default createLibraryRouter;