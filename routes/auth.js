import { Router } from 'express';
import { getSpotifyAuthUrl, exchangeCodeForTokens } from '../services/spotify.js';
import { getLastFmAuthUrl, getLastFmSession } from '../services/lastfm.js';

const router = Router();

router.get('/login', (req, res) => {
  res.redirect(getSpotifyAuthUrl());
});

router.get('/callback', async (req, res) => {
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

router.get('/lastfm/login', (req, res) => {
  const host = req.get('host');
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const callbackUrl = `${protocol}://${host}/lastfm/callback`;
  res.redirect(getLastFmAuthUrl(callbackUrl));
});

router.get('/lastfm/callback', async (req, res) => {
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

export default router;