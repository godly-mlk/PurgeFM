import { Router } from 'express';
import crypto from 'node:crypto';

const COOKIE_NAME = 'purgefm_session';

function parseCookies(cookieHeader = '') {
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((acc, pair) => {
      const idx = pair.indexOf('=');
      if (idx === -1) return acc;
      const key = pair.slice(0, idx).trim();
      const val = decodeURIComponent(pair.slice(idx + 1).trim());
      acc[key] = val;
      return acc;
    }, {});
}

function signToken(payload, secret) {
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx === -1) return null;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return payload;
}

export function attachAuthUser(usersService, sessionSecret = process.env.SESSION_SECRET || 'dev-secret') {
  return async (req, _res, next) => {
    try {
      req.user = null;
      const cookies = parseCookies(req.headers.cookie || '');
      const userId = verifyToken(cookies[COOKIE_NAME], sessionSecret);
      if (userId && typeof usersService?.getById === 'function') {
        req.user = (await usersService.getById(userId)) || null;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  next();
}

export function createAuthRouter({
  usersService,
  credentialsService,
  sessionSecret = process.env.SESSION_SECRET || 'dev-secret',
}) {
  const router = Router();

  router.get('/me', (req, res) => {
    if (!req.user) {
      return res.status(401).json({ user: null });
    }
    return res.json({ user: req.user });
  });

  router.post('/login', async (req, res) => {
    try {
      const { username, password } = req.body || {};
      const user = await usersService.authenticate(username, password);
      if (!user) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      res.cookie(COOKIE_NAME, signToken(String(user.id), sessionSecret), {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      });
      return res.json({ user });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(COOKIE_NAME, { path: '/' });
    return res.json({ ok: true });
  });

  router.get('/credentials', requireAuth, async (req, res) => {
    const creds = (await credentialsService?.getByUserId(req.user.id)) || {};
    return res.json({
      hasSpotifyClientId: Boolean(creds.spotifyClientId || creds.spotify_client_id),
      hasSpotifyClientSecret: Boolean(creds.spotifyClientSecret || creds.spotify_client_secret),
      hasLastfmApiKey: Boolean(creds.lastfmApiKey || creds.lastfm_api_key),
      hasLastfmSharedSecret: Boolean(creds.lastfmSharedSecret || creds.lastfm_shared_secret),
      spotifyConnected: Boolean(creds.spotifyRefreshToken || creds.spotify_refresh_token),
      lastfmConnected: Boolean(creds.lastfmSessionKey || creds.lastfm_session_key),
    });
  });

  router.put('/credentials', requireAuth, async (req, res) => {
    try {
      await credentialsService.upsertByUserId(req.user.id, req.body || {});
      return res.json({ ok: true });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  return router;
}

export default createAuthRouter;