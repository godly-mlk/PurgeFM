import {
  store,
  GUY_FAWKES_SVG,
  buildLastFmTrackUrl,
  buildLastFmArtistUrl,
  formatDuration,
  escapeHtml,
} from './state.js';

let heroTrackSignature = null;
let heroServerFetchedAtMs = 0;
let heroBaseProgressMs = 0;
let heroClientAnchorMs = 0;
let heroLastRenderedProgressMs = 0;

function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function renderHeroFallbackCover() {
  return `
    <div class="hero-cover-placeholder d-inline-flex align-items-center justify-content-center" aria-hidden="true">
      <span
        class="d-inline-flex align-items-center justify-content-center"
        style="width: 44px; height: 44px; border-radius: 999px; background: rgba(56, 189, 248, 0.09); border: 1px solid rgba(148, 197, 233, 0.18);"
      >${GUY_FAWKES_SVG}</span>
    </div>
  `;
}

function syncHeroProgressAnchor(nowPlaying) {
  const signature = `${nowPlaying.originalArtist || ''}::${nowPlaying.originalTitle || ''}::${nowPlaying.durationMs || 0}`;
  const serverFetchedAt = Number(nowPlaying.fetchedAtMs || 0);
  const incomingProgress = Math.max(0, Number(nowPlaying.progressMs || 0));

  if (signature !== heroTrackSignature) {
    heroTrackSignature = signature;
    heroServerFetchedAtMs = serverFetchedAt;
    heroBaseProgressMs = incomingProgress;
    heroClientAnchorMs = serverFetchedAt > 0 ? serverFetchedAt : Date.now();
    heroLastRenderedProgressMs = incomingProgress;
    return;
  }

  if (serverFetchedAt > 0 && serverFetchedAt !== heroServerFetchedAtMs) {
    heroServerFetchedAtMs = serverFetchedAt;
    heroBaseProgressMs = incomingProgress;
    heroClientAnchorMs = serverFetchedAt;

    const trueCurrentMs = incomingProgress + Math.max(0, Date.now() - serverFetchedAt);
    if (Math.abs(trueCurrentMs - heroLastRenderedProgressMs) > 1500) {
      heroLastRenderedProgressMs = trueCurrentMs;
    }
  }
}

export function tickHeroProgress() {
  const nowPlaying = store.latestData?.nowPlaying;
  const progressWrapEl = document.getElementById('hero-progress-wrap');
  const elapsedEl = document.getElementById('hero-time-elapsed');
  const durationEl = document.getElementById('hero-time-duration');
  const fillEl = document.getElementById('hero-progress-fill');
  const threshEl = document.getElementById('hero-threshold-status');

  if (
    !nowPlaying ||
    !nowPlaying.isPlaying ||
    !nowPlaying.durationMs ||
    !progressWrapEl ||
    !elapsedEl ||
    !durationEl ||
    !fillEl ||
    !threshEl
  ) {
    return;
  }

  const durationMs = Number(nowPlaying.durationMs || 0);
  const elapsedSinceAnchorMs =
    heroClientAnchorMs > 0 ? Math.max(0, Date.now() - heroClientAnchorMs) : 0;
  const estimatedMs = Math.min(durationMs, heroBaseProgressMs + elapsedSinceAnchorMs);

  let displayProgressMs;
  if (Math.abs(estimatedMs - heroLastRenderedProgressMs) > 1500) {
    displayProgressMs = estimatedMs;
  } else {
    displayProgressMs = Math.min(durationMs, Math.max(heroLastRenderedProgressMs, estimatedMs));
  }
  heroLastRenderedProgressMs = displayProgressMs;

  const pct = Math.min(100, Math.round((displayProgressMs / durationMs) * 100));
  const thresholdMs = Math.min(durationMs * 0.5, 240000);
  const isReady = displayProgressMs >= thresholdMs;

  progressWrapEl.classList.remove('d-none');
  elapsedEl.textContent = formatDuration(displayProgressMs);
  durationEl.textContent = formatDuration(durationMs);
  fillEl.style.width = `${pct}%`;

  threshEl.textContent = isReady
    ? '✓ READY · SCROBBLES WHEN TRACK ENDS OR IS SKIPPED'
    : `${pct}% · SCROBBLES AT 50%`;
  threshEl.classList.toggle('armed', isReady);
}

export function renderHeroDeck(nowPlaying, onOpenOverrideModal) {
  const deckEl = document.getElementById('now-playing-deck');
  const ambientEl = document.getElementById('hero-ambient-bg');
  const coverWrapEl = document.getElementById('hero-cover-wrap');
  const statePillEl = document.getElementById('hero-state-pill');
  const purgedPillEl = document.getElementById('hero-purged-pill');
  const titleEl = document.getElementById('hero-title');
  const artistLineEl = document.getElementById('hero-artist-line');
  const originalLineEl = document.getElementById('hero-original-line');
  const progressWrapEl = document.getElementById('hero-progress-wrap');
  const overrideBtnEl = document.getElementById('btn-hero-override');

  if (
    !deckEl ||
    !ambientEl ||
    !coverWrapEl ||
    !statePillEl ||
    !purgedPillEl ||
    !titleEl ||
    !artistLineEl ||
    !originalLineEl ||
    !progressWrapEl ||
    !overrideBtnEl
  ) {
    return;
  }

  if (!nowPlaying || !nowPlaying.isPlaying) {
    heroTrackSignature = null;
    heroServerFetchedAtMs = 0;
    heroBaseProgressMs = 0;
    heroClientAnchorMs = 0;
    heroLastRenderedProgressMs = 0;

    deckEl.classList.remove('is-live');
    ambientEl.classList.remove('has-art');
    ambientEl.style.backgroundImage = '';
    coverWrapEl.innerHTML = renderHeroFallbackCover();
    statePillEl.className = 'deck-pill idle';
    statePillEl.textContent = 'NOT PLAYING';
    purgedPillEl.classList.add('d-none');
    titleEl.textContent = 'Nothing playing on Spotify right now';
    // Prompt unauthenticated visitors to sign in before expecting account-scoped playback.
    artistLineEl.textContent =
      store.currentUser === null
        ? 'Sign in or configure your API keys to track Spotify playback and scrobble to Last.fm'
        : 'Play a song on Spotify to automatically purge its title and scrobble to Last.fm';
    originalLineEl.classList.add('d-none');
    progressWrapEl.classList.add('d-none');
    overrideBtnEl.classList.add('d-none');
    return;
  }

  deckEl.classList.add('is-live');

  const safeArtUrl = isSafeHttpUrl(nowPlaying.albumArt) ? nowPlaying.albumArt.trim() : '';

  if (safeArtUrl) {
    // Quote URLs via JSON.stringify so characters inside external artwork URLs do not break CSS syntax.
    ambientEl.style.backgroundImage = `url(${JSON.stringify(safeArtUrl)})`;
    ambientEl.classList.add('has-art');
    coverWrapEl.innerHTML = `<img src="${escapeHtml(safeArtUrl)}" class="hero-cover-img" alt="" />`;
  } else {
    ambientEl.classList.remove('has-art');
    ambientEl.style.backgroundImage = '';
    coverWrapEl.innerHTML = renderHeroFallbackCover();
  }

  statePillEl.className = 'deck-pill live';
  statePillEl.innerHTML =
    '<span class="eq-bars"><span></span><span></span><span></span><span></span></span> NOW PLAYING';

  const titleChanged =
    Boolean(nowPlaying.originalTitle) && nowPlaying.originalTitle !== nowPlaying.normalizedTitle;
  const artistChanged =
    Boolean(nowPlaying.originalArtist) && nowPlaying.originalArtist !== nowPlaying.normalizedArtist;
  const albumChanged =
    Boolean(nowPlaying.originalAlbum) &&
    Boolean(nowPlaying.normalizedAlbum) &&
    nowPlaying.originalAlbum !== nowPlaying.normalizedAlbum;

  // Strictly follow backend custom-rule purge flag when present
  const isPurged =
    typeof nowPlaying.isPurged === 'boolean'
      ? nowPlaying.isPurged
      : Boolean(nowPlaying.overridden && (titleChanged || artistChanged || albumChanged));

  purgedPillEl.classList.toggle('d-none', !isPurged);

  const title = nowPlaying.normalizedTitle || nowPlaying.originalTitle || 'Unknown Track';
  const artist = nowPlaying.normalizedArtist || nowPlaying.originalArtist || 'Unknown Artist';
  const album = nowPlaying.normalizedAlbum || nowPlaying.album || '';
  const albumArtist = nowPlaying.albumArtist || '';

  titleEl.innerHTML = `<a href="${buildLastFmTrackUrl(artist, title)}" target="_blank" rel="noopener noreferrer" class="track-link">${escapeHtml(title)}</a>`;
  artistLineEl.innerHTML = `<a href="${buildLastFmArtistUrl(artist)}" target="_blank" rel="noopener noreferrer" class="track-link">${escapeHtml(artist)}</a>${
    album ? ` <span style="color: var(--text-muted);">· ${escapeHtml(album)}</span>` : ''
  }`;

  if (isPurged) {
    const srcLabel = titleChanged
      ? nowPlaying.originalTitle
      : artistChanged
        ? nowPlaying.originalArtist
        : nowPlaying.originalAlbum;
    originalLineEl.textContent = `Original: ${srcLabel}`;
    originalLineEl.classList.remove('d-none');
  } else {
    originalLineEl.classList.add('d-none');
  }

  if (Number(nowPlaying.durationMs || 0) > 0) {
    syncHeroProgressAnchor(nowPlaying);
    tickHeroProgress();
  } else {
    progressWrapEl.classList.add('d-none');
  }

  overrideBtnEl.classList.remove('d-none');
  overrideBtnEl.onclick = () => {
    if (typeof onOpenOverrideModal === 'function') {
      onOpenOverrideModal({
        matchTitle: nowPlaying.originalTitle || title,
        matchArtist: nowPlaying.originalArtist || artist,
        targetTitle: title,
        targetArtist: artist,
        targetAlbum: album,
        targetAlbumArtist: albumArtist,
      });
    }
  };
}