# PurgeFM

[English](#purgefm) · [한국어](#한국어-purgefm)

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
  - **180-Day (6-Month) Reconnect Policy:** Spotify refresh tokens expire **180 days (6 months)** after initial authorization (refreshing access tokens does not extend this window). If scrobbling or Spotify sync stops working after six months, reconnect via **Connect Spotify** to authorize a fresh token.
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

### Scenario C: BYOK — Bring Your Own Key (Independent Quota)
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
- **Spotify Disconnects After 180 Days (6 Months):**
  - Spotify refresh tokens expire 180 days after authorization. Click **Connect Spotify** to re-authorize a fresh token.
- **Spotify `INVALID_CLIENT: Invalid redirect URI`:**
  - Ensure `SPOTIFY_REDIRECT_URI` in `.env` (and Render environment variables) matches the exact URL registered in your Spotify Developer Dashboard (`http://localhost:3000/oauth/callback` for local, `[https://your-app.onrender.com/oauth/callback](https://your-app.onrender.com/oauth/callback)` for production, with no trailing slash).

---

## License

ISC © [milkydevFS](https://github.com/milkydevFS)

---

## 한국어 PurgeFM

[English](#purgefm) · [한국어](#한국어-purgefm)

**Spotify 재생 상태를 Last.fm으로 연결하는 메타데이터 정규화 및 자동 스크로블러**

PurgeFM은 실시간 Spotify 재생 상태를 감지하고, MusicBrainz ISRC 메타데이터와 사용자별 커스텀 규칙을 활용해 이중언어 표기 잡음이나 지저분한 remaster/version 꼬리표를 정리한 뒤, 재생률 50% 시점에 깔끔한 곡 정보로 Last.fm에 자동 스크로블합니다.

> **참고:** Spotify 리프레시 토큰은 최초 승인 후 **180일(6개월)**이 지나면 만료되며, 액세스 토큰을 갱신해도 유효기간이 연장되지 않습니다. 6개월 이후 동기화나 스크로블이 멈추면 **Connect Spotify**를 눌러 다시 인증해 주세요.

---

### 주요 기능

- **실시간 재생 감지 및 50% 자동 스크로블:** 활성 Spotify 재생 상태를 폴링하고, Last.fm 스크로블 기준(재생 50% 또는 4분 경과)을 넘기면 자동으로 스크로블합니다.
- **지능형 메타데이터 정규화:**
  - 이중언어 제목에서 대표 영문 제목을 추출합니다 (예: `도깨비불 (Illusion)` → `Illusion`).
  - ISRC로 MusicBrainz를 조회하고, 현지화 표기가 나타나면 미국(US) Spotify 카탈로그로 폴백합니다.
  - 피처링 정보는 유지하면서 버전/리믹스 태그를 깔끔하게 정리합니다.
- **사용자별 커스텀 오버라이드 규칙:** 곡 단위 또는 아티스트 단위로 제목, 아티스트, 앨범, 앨범 아티스트를 덮어쓰는 규칙을 계정별로 분리해 관리합니다.
- **멀티유저 및 BYOK (Bring Your Own Key):** 서버 기본 인증 정보와 사용자별 암호화 저장 Spotify / Last.fm API 키를 모두 지원합니다.
- **옵시디언 글래스모피즘 대시보드:** 실시간 재생 텔레메트리, 앨범 아트 앰비언트 글로우, 스크로블 기록 필터링, Spotify 플레이리스트 미리보기를 제공합니다.

---

### 기술 스택

- **백엔드:** Node.js (ESM), Express 5
- **데이터베이스:** PostgreSQL (`pg`) — [Neon](https://neon.tech) 환경에서 테스트됨
- **프런트엔드:** Vanilla JS (ES Modules), Bootstrap 5, 커스텀 글래스모피즘 CSS
- **외부 API:** Spotify Web API, Last.fm API, MusicBrainz API, iTunes Search API

---

### 중요 API 정책 안내 (2026)

플랫폼 API 정책 제약으로 인해 PurgeFM은 **셀프호스팅**(개인 또는 소규모 그룹 사용) 형태로 설계되었습니다:

1. **Spotify 개발자 앱 (2026년 2월 정책):**
  - Spotify 개발자 앱 생성에는 활성 **Spotify Premium** 구독이 필요합니다.
  - 개발 모드(Development Mode) 앱은 Spotify 개발자 대시보드의 **User Management**에 최대 **5명**까지 등록할 수 있습니다 (사용자별 Spotify 계정 이메일을 직접 추가해야 합니다).
  - Spotify 앱의 **Redirect URIs**에 `<YOUR_APP_URL>/oauth/callback`을 등록하세요.
  - **180일(6개월) 재연결 정책:** Spotify 리프레시 토큰은 최초 승인 후 **180일(6개월)**이 지나면 만료되며, 액세스 토큰을 갱신해도 유효기간이 연장되지 않습니다. 6개월 뒤 연동이 끊기면 **Connect Spotify**로 다시 인증해 주세요.
2. **Last.fm API:**
  - Last.fm API 계정 생성에는 **Last.fm Pro** 구독이 필요하지만, API 키 한 개로 여러 명의 무료 Last.fm 사용자를 OAuth로 연동할 수 있습니다.
  - 콜백 URL을 `<YOUR_APP_URL>/oauth/lastfm/callback`으로 설정하세요.
  - 중복 스크로블을 막으려면 Last.fm 계정 설정(`Settings → Applications`)에서 **기본 Spotify 스크로블링을 끄세요**.

---

### API 설정 시나리오 (어떤 모드를 써야 할까?)

PurgeFM 운영 방식에 맞는 설정을 선택하세요:

#### 시나리오 A: 단독 개인 사용 (가장 간단)
- **서버 `.env`:** 본인의 `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `LASTFM_API_KEY`, `LASTFM_SHARED_SECRET`을 입력합니다.
- **Spotify 대시보드:** 앱 소유자 계정이 이미 등록되어 있습니다. Redirect URI를 `<YOUR_APP_URL>/oauth/callback`으로 설정합니다.
- **앱 내 설정:** 회원가입 후 **API Keys**에서 개인 키 입력란을 비워두고(서버 기본값 사용), **Connect Spotify**와 **Connect Last.fm**을 순서대로 누릅니다.

#### 시나리오 B: 소규모 그룹 / 지인 공유 (단일 Spotify 앱 기준 최대 5명)
- **서버 `.env`:** 앱 소유자의 Spotify 및 Last.fm 인증 정보를 서버 기본값으로 둡니다.
- **Spotify 대시보드 (필수):** Spotify 개발자 대시보드의 **Users and Access (User Management)**에서 함께 쓸 지인의 **Spotify 계정 이메일**을 수동으로 추가하세요 (개발 모드 총 5명 제한). 이 단계가 없으면 로그인 시 `403 Forbidden` 오류가 발생합니다.
- **Last.fm:** 서버 소유자만 `.env`에 Last.fm Pro API 키를 두면 됩니다. 무료 Last.fm 계정을 쓰는 지인은 별도 API 키 없이 **Connect Last.fm**으로 바로 인증할 수 있습니다.
- **앱 내 설정:** 지인은 회원가입 후 **API Keys** 칸을 비운 채 두 OAuth 연동을 진행합니다.

#### 시나리오 C: BYOK — Bring Your Own Key (독립 할당량 사용)
- **사용 시기:** 서버 소유자의 Spotify 5인 할당량이 가득 찼거나, 사용자가 본인 Spotify 개발자 앱(Spotify Premium 계정 필요)으로 완전히 분리해 쓰고 싶을 때 사용합니다.
- **Spotify 대시보드 (사용자 본인 앱):** Spotify 개발자 대시보드에서 앱을 만들고 `<HOSTED_PURGEFM_URL>/oauth/callback`을 Redirect URI로 등록합니다.
- **앱 내 설정:** **API Keys**에서 본인의 `Spotify Client ID` 및 `Client Secret`(선택적으로 본인 Last.fm 키)을 붙여넣고 **Save Keys**를 누른 뒤 **Connect Spotify**를 진행합니다.
- **서버 기본값으로 복귀:** **API Keys**에서 개인 키 입력란을 비우고 **Save Keys**를 누르면 서버 `.env` 기본값으로 돌아갑니다.

---

### 빠른 시작 (로컬 실행)

#### 1. 저장소 클론 및 패키지 설치

```bash
git clone https://github.com/milkydevFS/PurgeFM.git
cd PurgeFM
npm install
```

#### 2. 환경 변수 설정

`.env.example`을 복사해 `.env` 파일을 만들고 인증 정보를 채워 넣으세요:

```bash
cp .env.example .env
```

`SESSION_SECRET`과 `ENCRYPTION_KEY`용 32바이트 랜덤 hex 문자열을 생성합니다:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

주요 환경 변수:
- `DATABASE_URL`: PostgreSQL 연결 문자열 (멀티유저 계정, 인증 정보, 오버라이드 규칙, 스크로블 기록 영속 저장에 권장)
- `SESSION_SECRET` 및 `ENCRYPTION_KEY`: 세션 쿠키 서명 및 저장된 비밀값 암호화(`aes-256-gcm`)용 키
- `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI`
- `LASTFM_API_KEY`, `LASTFM_SHARED_SECRET`, `LASTFM_CALLBACK_URL`

#### 3. 서버 실행

```bash
# 개발 모드 (nodemon)
npm run dev

# 프로덕션 모드
npm start
```

PostgreSQL이 연결되면 서버 시작 시 필요한 테이블(`users`, `credentials`, `overrides`, `scrobbles`)이 자동으로 초기화됩니다.

---

### Render + Neon 배포 방법

1. **Neon**에서 무료 PostgreSQL 데이터베이스를 만들고 `DATABASE_URL`을 복사합니다.
2. `PurgeFM` 저장소와 연결된 **Render** **Web Service**를 생성합니다:
  - **Build Command:** `npm install`
  - **Start Command:** `npm start`
3. Render의 **Environment** 탭에 `.env.example`의 변수들을 추가하고, `APP_BASE_URL`, `SPOTIFY_REDIRECT_URI`, `LASTFM_CALLBACK_URL`을 Render 도메인에 맞게 설정합니다.
4. Spotify 개발자 대시보드와 Last.fm API 설정에도 동일한 콜백 URL을 등록합니다.

---

### 문제 해결

- **Spotify 로그인 또는 재생 시 `403 Forbidden` 발생:**
  - 서버 기본 앱을 쓰는 경우 Spotify 개발자 대시보드 **User Management**에 해당 Spotify 계정 이메일이 등록되어 있는지 확인하세요.
  - 이전에 잘못된 BYOK 키를 저장했다면 **API Keys**에서 값을 지우고 **Save Keys**를 눌러 서버 기본값으로 되돌리세요.
- **Last.fm에 곡이 두 번씩 스크로블됨:**
  - Last.fm **Settings → Applications**에서 Spotify 기본 스크로블러 연결을 해제하세요. PurgeFM이 50% 시점에 스크로블을 처리합니다.
- **180일(6개월) 후 Spotify 연동이 끊김:**
  - Spotify 리프레시 토큰 유효기간(180일) 만료에 따른 정상 동작입니다. **Connect Spotify**를 눌러 새 토큰으로 재인증해 주세요.
- **Spotify `INVALID_CLIENT: Invalid redirect URI` 오류:**
  - `.env`(및 Render 환경 변수)의 `SPOTIFY_REDIRECT_URI`가 Spotify 개발자 대시보드에 등록된 주소와 토씨 하나까지 일치하는지 확인하세요 (로컬: `http://localhost:3000/oauth/callback`, 배포: `[https://your-app.onrender.com/oauth/callback](https://your-app.onrender.com/oauth/callback)`, 끝부분 슬래시 없음).

---

### 라이선스

ISC © [milkydevFS](https://github.com/milkydevFS)