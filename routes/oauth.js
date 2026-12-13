import { Router } from 'express';
import { getSpotifyAuthUrl, exchangeCodeForTokens } from '../services/spotify.js';
import { getLastFmAuthUrl, getLastFmSession } from '../services/lastfm.js';

export function createOAuthRouter({ credentialsService, requireAuth }) {
  const router = Router();

  router.get('/login', requireAuth, async (req, res) => {
    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      // Pass user credentials so BYOK client_id is used when configured.
      res.redirect(getSpotifyAuthUrl(creds));
    } catch (error) {
      console.error('[ERROR] Failed to build Spotify auth URL:', error.message);
      res.status(500).send('Failed to start Spotify authentication.');
    }
  });

  router.get('/callback', requireAuth, async (req, res) => {
    const code = req.query.code || null;
    if (!code) {
      return res.status(400).send('Authorization code is missing.');
    }

    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      const tokens = await exchangeCodeForTokens(
        code,
        { ...creds, user_id: req.user.id },
        credentialsService
      );
      // Save tokens explicitly as a fallback in case exchangeCodeForTokens did not persist them.
      await credentialsService.saveSpotifyTokens(req.user.id, tokens);
      console.log(`[INFO] Spotify OAuth tokens saved for user ${req.user.id}.`);
      res.send('Spotify authentication completed.');
    } catch (error) {
      console.error('[ERROR] Token exchange failed:', error.message);
      res.status(500).send('Internal Server Error.');
    }
  });

  router.get('/lastfm/login', requireAuth, async (req, res) => {
    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      const host = req.get('host');
      const protocol = req.headers['x-forwarded-proto'] || req.protocol;
      // Include req.baseUrl so mounting under any router prefix keeps the callback path aligned.
      const callbackUrl = `${protocol}://${host}${req.baseUrl}/lastfm/callback`;
      res.redirect(getLastFmAuthUrl(callbackUrl, creds));
    } catch (error) {
      console.error('[ERROR] Failed to build Last.fm auth URL:', error.message);
      res.status(500).send('Failed to start Last.fm authentication.');
    }
  });

  router.get('/lastfm/callback', requireAuth, async (req, res) => {
    const token = req.query.token;
    if (!token) {
      return res.status(400).send('Last.fm token is missing.');
    }

    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      const session = await getLastFmSession(token, creds);
      // Persist session credentials per user rather than mutating global process state.
      await credentialsService.saveLastFmSession(req.user.id, session);
      console.log(`[INFO] Last.fm session saved for user ${req.user.id} (${session.name}).`);
      res.send(`Last.fm auth success! User: ${session.name}`);
    } catch (error) {
      console.error('[ERROR] Last.fm session failed:', error.message);
      // Keep internal error details in server logs rather than exposing them in client responses.
      res.status(500).send('Last.fm session failed.');
    }
  });

  return router;
}

export default createOAuthRouter;