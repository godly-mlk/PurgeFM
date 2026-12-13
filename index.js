/**
 * ============================================================================
 * [PurgeFM - SaaS & Stabilization TODO Roadmap]
 * ============================================================================
 *
 * [Phase 1: Core Bugfix & Custom Overrides]
 * - TODO(1): Fix bilingual title regex parsing bug (e.g., preserve English
 *            parentheses like "3RACHA (Bang Chan, Changbin, Han)" after Korean).
 * - TODO(2): Implement CRUD API & dashboard UI for custom artist/track/album overrides.
 *
 * [Phase 2: Persistent Database (PostgreSQL / Neon)]
 * - TODO(3): Migrate from ephemeral in-memory/file storage to PostgreSQL.
 * - TODO(4): Set up multi-tenant tables: `users`, `scrobbles`, `overrides`.
 *
 * [Phase 3: Multi-User BYOK Auth & Security]
 * - TODO(5): Remove hardcoded `.env` user tokens; build BYOK onboarding UI
 *            (User inputs own Spotify Client ID/Secret + Last.fm OAuth connect).
 * - TODO(6): Encrypt stored user secrets/tokens using AES-256-GCM.
 * - TODO(7): Add session/JWT auth middleware + OAuth `state` CSRF validation.
 *
 * [Phase 4: Multi-User Poller & Launch]
 * - TODO(8): Refactor background poller to iterate active DB users safely
 *            (`Promise.allSettled` + rate-limit handling).
 * - TODO(9): Prepare public repo (`README.md` with Hosted vs Self-Host guide
 *            & `.env.example`).
 * ============================================================================
 */

import express from 'express';
import dotenv from 'dotenv';
import { db, initDatabase, closeDatabase } from './db/index.js';
import { initOverridesStore } from './services/overrides.js';
import { startScrobblePoller } from './services/poller.js';
import { createUsersService } from './services/users.js';
import { createCredentialsService } from './services/credentials.js';
import { attachAuthUser, requireAuth, createAuthRouter } from './routes/auth.js';
import { createOAuthRouter } from './routes/oauth.js';
import { createDashboardRouter } from './routes/dashboard.js';
import { createLibraryRouter } from './routes/library.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;

const usersService = createUsersService(db);
const credentialsService = createCredentialsService(db);

app.use(express.static('public'));
app.use(express.json());
// Populate req.user early so downstream auth checks and BYOK routes share one user context.
app.use(attachAuthUser(usersService));

app.use('/api/auth', createAuthRouter(usersService, credentialsService));
app.use('/oauth', createOAuthRouter({ credentialsService, requireAuth }));
app.use(createDashboardRouter({ credentialsService }));
app.use(createLibraryRouter({ credentialsService }));

async function bootstrap() {
  const dbConnected = await initDatabase();
  await initOverridesStore(dbConnected);

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[INFO] PurgeFM listening on port ${PORT}`);
    // Pass credentialsService so each user's poll cycle resolves its own BYOK keys and tokens.
    startScrobblePoller(10000, { credentialsService });
  });

  const shutdown = (signal) => {
    console.log(`[INFO] Received ${signal}. Shutting down PurgeFM cleanly...`);
    server.close(async () => {
      await closeDatabase();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap();