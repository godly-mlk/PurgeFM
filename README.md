# PurgeFM

**Metadata normalizer and auto-scrobbler bridging Spotify playback to Last.fm.**

PurgeFM monitors your live Spotify playback, strips localized bilingual clutter and messy remaster/version suffixes using MusicBrainz ISRC metadata and custom user-scoped rules, and automatically scrobbles clean tracks to Last.fm at the 50% playback mark.

---

## Features

- **Real-Time Playback & 50% Auto-Scrobble:** Polls active Spotify playback and scrobbles once a track passes the 50% threshold (or 4 minutes, following Last.fm scrobbling rules).
- **Intelligent Metadata Normalization:**
  - Extracts canonical English titles from bilingual strings (e.g., `도깨비불 (Illusion)` → `Illusion`).
  - Queries MusicBrainz by ISRC and falls back to the US Spotify catalog when localized metadata appears.
  - Standardizes version/remix tags cleanly while preserving featuring credits.
- **Per-User Custom Override Rules:** Create track-specific or artist-wide rules to override title, artist, album, and album artist—isolated per user account.
- **Multi-User & BYOK (Bring Your Own Key):** Supports both shared server credentials and per-user encrypted Spotify / Last.fm API keys.
- **Obsidian Glassmorphism Dashboard:** Live playback telemetry, ambient album art glow, scrobble history filtering, and Spotify playlist preview.

---

## Tech Stack

- **Backend:** Node.js (ESM), Express 5
- **Database:** PostgreSQL (`pg`) — tested on [Neon](https://neon.tech)
- **Frontend:** Vanilla JS (ES Modules), Bootstrap 5, Custom Glassmorphism CSS
- **APIs:** Spotify Web API, Last.fm API, MusicBrainz API, iTunes Search API

---

## Important API Policy Requirements (2026)

Because of platform API restrictions, PurgeFM is designed for **self-hosting** (personal or small group use):

1. **Spotify Developer App (Feb 2026 Policy):**
   - Creating a Spotify Developer app requires an active **Spotify Premium** subscription.
   - Apps in Development Mode allow up to **5 registered users** under **User Management** in the Spotify Developer Dashboard (you must manually add each user's Spotify account email).
   - Add `<YOUR_APP_URL>/oauth/callback` to your Spotify App's **Redirect URIs**.
2. **Last.fm API:**
   - Creating a Last.fm API account requires a **Last.fm Pro** subscription, though a single API key can authorize multiple free Last.fm users via OAuth.
   - Set your callback URL to `<YOUR_APP_URL>/oauth/lastfm/callback`.
   - **Disable native Spotify scrobbling** in your Last.fm account settings (`Settings → Applications`) to prevent duplicate scrobbles.

---

## API Setup Scenarios (Which Mode Should You Use?)

Choose the configuration that fits how you plan to run PurgeFM:

### Scenario A: Solo Personal Use (Easiest)
- **Server `.env`:** Fill in your own `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `LASTFM_API_KEY`, and `LASTFM_SHARED_SECRET`.
- **Spotify Dashboard:** Your account email is already registered as the app owner. Set Redirect URI to `<YOUR_APP_URL>/oauth/callback`.
- **In-App:** Sign up, open **API Keys**, leave the personal key fields blank (to use server defaults), and click **Connect Spotify** & **Connect Last.fm**.

### Scenario B: Small Group / Friends (Up to 5 Users on One Spotify App)
- **Server `.env`:** Use the app owner's Spotify & Last.fm credentials as the server default.
- **Spotify Dashboard (Mandatory):** Open **Users and Access (User Management)** in your Spotify Developer Dashboard and manually add each friend's **Spotify account email** (up to 5 users total in Development Mode). Without this step, Spotify will return a `403 Forbidden` error when they log in.
- **Last.fm:** Only the server owner needs a Last.fm Pro API key in `.env`. Friends with free Last.fm accounts can authorize directly via **Connect Last.fm** without creating their own Last.fm API key.
- **In-App:** Friends simply sign up, leave the **API Keys** inputs empty, and authorize both OAuth buttons.

### Scenario C: Bring Your Own Key (BYOK — Independent Quota)
- **When to use:** When the server owner's 5-user Spotify quota is full, or a user wants complete isolation using their own Spotify Developer App (requires their own Spotify Premium account).
- **Spotify Dashboard (User's own app):** Create an app in the Spotify Developer Dashboard and register `<HOSTED_PURGEFM_URL>/oauth/callback` as the Redirect URI.
- **In-App:** Open **API Keys**, paste your personal `Spotify Client ID` & `Client Secret` (and optionally your own Last.fm keys), click **Save Keys**, and then click **Connect Spotify**.
- **Reverting to Server Default:** Open **API Keys**, clear the personal key fields, and click **Save Keys** to fall back to the server's default `.env` credentials.

---

## Quick Start (Local)

### 1. Clone & Install

```bash
git clone https://github.com/milkydevFS/PurgeFM.git
cd PurgeFM
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```bash
cp .env.example .env
```

Generate strong random 32-byte hex strings for `SESSION_SECRET` and `ENCRYPTION_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Key environment variables to configure:
- `DATABASE_URL`: PostgreSQL connection string (recommended for persistent multi-user accounts, credentials, overrides, and scrobble history).
- `SESSION_SECRET` & `ENCRYPTION_KEY`: Secret keys used to sign session cookies and encrypt stored secrets at rest (`aes-256-gcm`).
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI`
- `LASTFM_API_KEY`, `LASTFM_SHARED_SECRET`, `LASTFM_CALLBACK_URL`

### 3. Run the Server

```bash
# Development (with nodemon)
npm run dev

# Production
npm start
```

When PostgreSQL is connected, the server automatically initializes the required tables (`users`, `credentials`, `overrides`, `scrobbles`) on startup.

---

## Deploying to Render + Neon

1. Create a free PostgreSQL database on **Neon** and copy the `DATABASE_URL`.
2. Create a new **Web Service** on **Render** connected to your `PurgeFM` repository:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
3. Add all variables from `.env.example` in Render's **Environment** tab, updating `APP_BASE_URL`, `SPOTIFY_REDIRECT_URI`, and `LASTFM_CALLBACK_URL` to your Render domain.
4. Register the same callback URLs in your Spotify Developer Dashboard and Last.fm API settings.

---

## Troubleshooting

- **`403 Forbidden` on Spotify Login or Playback:**
  - Verify your Spotify account email is listed under **User Management** in the Spotify Developer Dashboard (if using the server default app).
  - If you previously saved invalid BYOK credentials, clear them in **API Keys** and click **Save Keys** to reset back to server defaults.
- **Tracks Scrobbling Twice on Last.fm:**
  - Go to Last.fm **Settings → Applications** and disconnect Spotify's built-in scrobbler. PurgeFM handles scrobbling at the 50% mark.
- **Spotify `INVALID_CLIENT: Invalid redirect URI`:**
  - Ensure `SPOTIFY_REDIRECT_URI` in `.env` (and Render environment variables) matches the exact URL registered in your Spotify Developer Dashboard (`http://localhost:3000/oauth/callback` for local, `[https://your-app.onrender.com/oauth/callback](https://your-app.onrender.com/oauth/callback)` for production, with no trailing slash).

---

## License

ISC © [milkydevFS](https://github.com/milkydevFS)