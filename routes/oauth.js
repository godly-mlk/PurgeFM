import { Router } from 'express';
import crypto from 'node:crypto';
import { getSpotifyAuthUrl, exchangeCodeForTokens } from '../services/spotify.js';
import { getLastFmAuthUrl, getLastFmSession } from '../services/lastfm.js';

const OAUTH_STATE_COOKIE = 'purgefm_oauth_state';

function getFirstHeaderValue(value) {
  if (!value) return '';
  return String(value).split(',')[0].trim();
}

function parseStateCookie(cookieHeader = '') {
  const match = cookieHeader
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${OAUTH_STATE_COOKIE}=`));
  return match ? match.slice(OAUTH_STATE_COOKIE.length + 1) : '';
}

export function createOAuthRouter({ credentialsService, requireAuth }) {
  const router = Router();

  router.get('/login', requireAuth, async (req, res) => {
    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      const state = crypto.randomBytes(16).toString('hex');

      res.cookie(OAUTH_STATE_COOKIE, state, {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 10 * 60 * 1000, // 10 minutes
        path: '/',
      });

      res.redirect(getSpotifyAuthUrl(creds, state));
    } catch (error) {
      console.error('[ERROR] Failed to build Spotify auth URL:', error.message);
      res.redirect('/?oauth_error=spotify_config');
    }
  });

  router.get('/callback', requireAuth, async (req, res) => {
    if (req.query.error) {
      res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
      return res.redirect('/?oauth_error=spotify_denied');
    }

    const code = req.query.code || null;
    if (!code) {
      return res.status(400).send('Authorization code is missing.');
    }

    const returnedState = String(req.query.state || '');
    const expectedState = parseStateCookie(req.headers.cookie || '');
    res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });

    if (expectedState && returnedState !== expectedState) {
      console.warn(`[WARN] OAuth state mismatch for user ${req.user.id}.`);
      return res.status(400).send('Invalid OAuth state parameter.');
    }

    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      const tokens = await exchangeCodeForTokens(
        code,
        { ...creds, user_id: req.user.id },
        credentialsService
      );
      await credentialsService.saveSpotifyTokens(req.user.id, tokens);
      console.log(`[INFO] Spotify OAuth tokens saved for user ${req.user.id}.`);
      res.redirect('/?oauth=spotify');
    } catch (error) {
      console.error('[ERROR] Token exchange failed:', error.message);
      res.redirect('/?oauth_error=spotify_exchange');
    }
  });

  router.get('/lastfm/login', requireAuth, async (req, res) => {
    try {
      const creds = (await credentialsService.getByUserId(req.user.id)) || {};
      const host = getFirstHeaderValue(req.headers['x-forwarded-host']) || req.get('host');
      const protocol = getFirstHeaderValue(req.headers['x-forwarded-proto']) || req.protocol;
      const callbackUrl = `${protocol}://${host}${req.baseUrl}/lastfm/callback`;
      res.redirect(getLastFmAuthUrl(callbackUrl, creds));
    } catch (error) {
      console.error('[ERROR] Failed to build Last.fm auth URL:', error.message);
      res.redirect('/?oauth_error=lastfm_config');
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
      await credentialsService.saveLastFmSession(req.user.id, session);
      console.log(`[INFO] Last.fm session saved for user ${req.user.id} (${session.name}).`);
      res.redirect('/?oauth=lastfm');
    } catch (error) {
      console.error('[ERROR] Last.fm session failed:', error.message);
      res.redirect('/?oauth_error=lastfm_session');
    }
  });

  return router;
}

export default createOAuthRouter;