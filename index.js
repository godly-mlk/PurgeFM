import 'dotenv/config';
import express from 'express';
import { db, initDatabase, closeDatabase } from './db/index.js';
import { initOverridesStore } from './services/overrides.js';
import { startScrobblePoller } from './services/poller.js';
import { createUsersService } from './services/users.js';
import { createCredentialsService } from './services/credentials.js';
import { attachAuthUser, requireAuth, createAuthRouter } from './routes/auth.js';
import { createOAuthRouter } from './routes/oauth.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createLibraryRouter } from './routes/library.js';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const SHUTDOWN_TIMEOUT_MS = 10000;

app.set('trust proxy', 1);

const usersService = createUsersService(db);
const credentialsService = createCredentialsService(db);

app.use(express.static('public'));
app.use(express.json());
// Populate req.user early so downstream auth checks and BYOK routes share one user context.
app.use(attachAuthUser(usersService));

app.use('/api/auth', createAuthRouter({ usersService, credentialsService }));
app.use('/oauth', createOAuthRouter({ credentialsService, requireAuth }));
app.use(createDashboardRouter({ credentialsService }));
app.use(createLibraryRouter({ credentialsService }));

app.use((err, _req, res, _next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON payload.' });
  }
  console.error('[ERROR] Unhandled Express error:', err?.message || err);
  const status = err?.status || err?.statusCode || 500;
  return res.status(status).json({ error: err?.message || 'Internal Server Error' });
});

async function bootstrap() {
  const dbConnected = await initDatabase();
  await initOverridesStore(dbConnected);

  let pollerTimer = null;
  let isShuttingDown = false;

  const server = app.listen(PORT, '0.0.0.0', async () => {
    console.log(`[INFO] PurgeFM listening on port ${PORT}`);
    // Pass credentialsService so each user's poll cycle resolves its own BYOK keys and tokens.
    pollerTimer = await startScrobblePoller(10000, { credentialsService });
  });

  const shutdown = (signal) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[INFO] Received ${signal}. Shutting down PurgeFM cleanly...`);

    if (pollerTimer) {
      clearInterval(pollerTimer);
      pollerTimer = null;
    }

    const forceExitTimer = setTimeout(() => {
      console.warn('[WARN] Shutdown timed out; forcing exit.');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref?.();

    server.close(async () => {
      clearTimeout(forceExitTimer);
      await closeDatabase();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('[FATAL] Failed to bootstrap PurgeFM:', err?.message || err);
  process.exit(1);
});