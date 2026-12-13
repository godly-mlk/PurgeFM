import { Router } from 'express';
import { getSpotifyAuthUrl, exchangeCodeForTokens } from '../services/spotify.js';
import { getLastFmAuthUrl, getLastFmSession } from '../services/lastfm.js';

export function createOAuthRouter({ credentialsService, requireAuth }) {
  const router = Router();

  // Load user credentials once per handler so BYOK client keys and tokens stay scoped to req.user.
  const getUserCreds = async (userId) => ((await credentialsService.getByUserId(userId)) || {});

  const handleOAuthCallback = (res, onSuccess, failMessage) => async (work) => {
    try {
      await work();
      onSuccess();
    } catch (error) {
      console.error(`[ERROR] ${failMessage}:`, error.message);
      res.status(500).send(failMessage);
    }
  };

  router.get('/login', requireAuth, async (req, res) => {
    const creds = await getUserCreds(req.user.id);
    res.redirect(getSpotifyAuthUrl(creds));
  });

  router.get('/callback', requireAuth, async (req, res) => {
    const code = req.query.code || null;
    if (!code) return res.status(400).send('Authorization code is missing.');

    await handleOAuthCallback(
      res,
      () => res.send('Spotify authentication completed.'),
      'Spotify token exchange failed'
    )(async () => {
      const creds = await getUserCreds(req.user.id);
      const tokens = await exchangeCodeForTokens(
        code,
        { ...creds, user_id: req.user.id },
        credentialsService
      );
      await credentialsService.saveSpotifyTokens(req.user.id, tokens);
      console.log(`[INFO] Spotify OAuth tokens saved for user ${req.user.id}.`);
    });
  });

  router.get('/lastfm/login', requireAuth, async (req, res) => {
    const creds = await getUserCreds(req.user.id);
    const host = req.get('host');
    const protocol = req.headers['x-forwarded-proto'] || req.protocol;
    // Include req.baseUrl so mounting under any prefix keeps the Last.fm callback path aligned.
    const callbackUrl = `${protocol}://${host}${req.baseUrl}/lastfm/callback`;
    res.redirect(getLastFmAuthUrl(callbackUrl, creds));
  });

  router.get('/lastfm/callback', requireAuth, async (req, res) => {
    const token = req.query.token;
    if (!token) return res.status(400).send('Last.fm token is missing.');

    let sessionName = '';
    await handleOAuthCallback(
      res,
      () => res.send(`Last.fm auth success! User: ${sessionName}`),
      'Last.fm session failed'
    )(async () => {
      const creds = await getUserCreds(req.user.id);
      const session = await getLastFmSession(token, creds);
      sessionName = session.name;
      await credentialsService.saveLastFmSession(req.user.id, session);
      console.log(`[INFO] Last.fm session saved for user ${req.user.id} (${session.name}).`);
    });
  });

  return router;
}

export default createOAuthRouter;