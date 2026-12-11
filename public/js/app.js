let currentView = 'all';
let latestData = null;
let overridesData = [];
let playlistsData = [];
let playlistFilterText = '';
let selectedPlaylistId = null;
let selectedPlaylistDetail = null;
let overrideModalInstance = null;
let byokModalInstance = null;
let playlistPageOffset = 0;

// Playback progress anchor to prevent backward jumps between 5s dashboard polls and 10s Spotify polls.
let heroTrackSignature = null;
let heroServerFetchedAtMs = 0;
let heroBaseProgressMs = 0;
let heroClientAnchorMs = 0;
let heroLastRenderedProgressMs = 0;

const PLAYLIST_PAGE_SIZE = 50;

// Inline Guy Fawkes mask SVG for empty states and missing album artwork.
const GUY_FAWKES_SVG = `
  <svg class="anon-mask-svg" viewBox="0 0 64 64" width="18" height="18" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path
      d="M32 6C20.5 6 13 13.8 13 24.5C13 31.2 15.2 36.8 16.5 41.2C17.8 45.6 22.4 55 32 58C41.6 55 46.2 45.6 47.5 41.2C48.8 36.8 51 31.2 51 24.5C51 13.8 43.5 6 32 6Z"
      fill="currentColor"
      fill-opacity="0.16"
      stroke="currentColor"
      stroke-width="2.6"
      stroke-linejoin="round"
    />
    <path d="M18.5 23.5C21.5 20.5 26.2 20.5 29.2 23" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
    <path d="M45.5 23.5C42.5 20.5 37.8 20.5 34.8 23" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
    <path d="M19.5 26.5C22.2 25 26.2 25.2 28.8 27.2C26.2 28.8 22.2 28.6 19.5 26.5Z" fill="currentColor" />
    <path d="M44.5 26.5C41.8 25 37.8 25.2 35.2 27.2C37.8 28.8 41.8 28.6 44.5 26.5Z" fill="currentColor" />
    <path d="M32 23.5V34.5M29.2 35.5C30.3 36.4 33.7 36.4 34.8 35.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M32 38.5C28.5 37.2 23.5 37.6 19.5 40.5C23.5 40.8 28.2 40.3 32 39.2C35.8 40.3 40.5 40.8 44.5 40.5C40.5 37.6 35.5 37.2 32 38.5Z" fill="currentColor" />
    <path d="M23.5 44.5C27.8 47.5 36.2 47.5 40.5 44.5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" />
    <path d="M28.5 49.5C30.6 51.2 33.4 51.2 35.5 49.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
  </svg>
`;

function encodeLastFm(str) {
  return encodeURIComponent(str.trim()).replace(/%20/g, '+');
}

function buildLastFmTrackUrl(artist, track) {
  if (!artist || !track) return '#';
  return `https://www.last.fm/music/${encodeLastFm(artist)}/_/${encodeLastFm(track)}`;
}

function buildLastFmArtistUrl(artist) {
  if (!artist) return '#';
  return `https://www.last.fm/music/${encodeLastFm(artist)}`;
}

function formatDuration(ms) {
  if (!ms || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = String(totalSec % 60).padStart(2, '0');
  return `${min}:${sec}`;
}

function timeAgo(isoString) {
  if (!isoString) return 'Recently';
  const parsedMs = new Date(isoString).getTime();
  if (Number.isNaN(parsedMs)) return 'Recently';

  const diffSec = Math.max(0, Math.floor((Date.now() - parsedMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  return `${Math.floor(diffHour / 24)}d ago`;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setView(mode) {
  currentView = mode;

  if (mode !== 'playlist') {
    selectedPlaylistId = null;
    selectedPlaylistDetail = null;
    playlistPageOffset = 0;
    renderPlaylistsSidebar();
  }

  document.getElementById('tab-all').classList.toggle('active', mode === 'all');
  document.getElementById('tab-purged').classList.toggle('active', mode === 'purged');
  document.getElementById('tab-overrides').classList.toggle('active', mode === 'overrides');

  const isOverrides = mode === 'overrides';
  document.getElementById('tracks-panel').classList.toggle('d-none', isOverrides);
  document.getElementById('overrides-panel').classList.toggle('d-none', !isOverrides);

  const backBtn = document.getElementById('btn-back-recent');
  const subText = document.getElementById('feed-subtext');

  if (mode === 'playlist') {
    backBtn.classList.remove('d-none');
    subText.classList.add('d-none');
  } else {
    backBtn.classList.add('d-none');
    subText.classList.remove('d-none');
  }

  if (!isOverrides && mode !== 'playlist') {
    document.getElementById('feed-heading').textContent =
      mode === 'purged' ? 'Purged Tracks Only' : 'Recent Scrobbles';
    if (latestData) renderDashboard(latestData);
  } else if (isOverrides) {
    renderOverridesList();
  }
}

function openOverrideModal(prefill = {}) {
  document.getElementById('rule-id').value = prefill.id || '';
  document.getElementById('overrideModalTitle').textContent = prefill.id
    ? 'Edit Custom Rule'
    : 'New Custom Rule';
  document.getElementById('rule-match-title').value = prefill.matchTitle || '';
  document.getElementById('rule-match-artist').value = prefill.matchArtist || '';
  document.getElementById('rule-target-title').value = prefill.targetTitle || '';
  document.getElementById('rule-target-artist').value = prefill.targetArtist || '';
  document.getElementById('rule-target-album').value = prefill.targetAlbum || '';
  if (overrideModalInstance) {
    overrideModalInstance.show();
  }
}

// Syncs the local progress timer only when the server actually fetched a newer Spotify poll.
// Syncs the local progress timer using the server's actual Spotify fetch timestamp.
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

  // Re-anchor whenever the backend poller completes a fresh Spotify API check.
  if (serverFetchedAt > 0 && serverFetchedAt !== heroServerFetchedAtMs) {
    heroServerFetchedAtMs = serverFetchedAt;
    heroBaseProgressMs = incomingProgress;
    heroClientAnchorMs = serverFetchedAt;

    // Snap immediately if drift exceeds 1.5s (covers both ahead drift and backward seeks).
    const trueCurrentMs = incomingProgress + Math.max(0, Date.now() - serverFetchedAt);
    if (Math.abs(trueCurrentMs - heroLastRenderedProgressMs) > 1500) {
      heroLastRenderedProgressMs = trueCurrentMs;
    }
  }
}

// Updates the real-time progress bar and elapsed timer every second without backward jumps.
function tickHeroProgress() {
  const nowPlaying = latestData?.nowPlaying;
  const progressWrapEl = document.getElementById('hero-progress-wrap');
  if (!nowPlaying || !nowPlaying.isPlaying || !nowPlaying.durationMs) {
    return;
  }

  const durationMs = Number(nowPlaying.durationMs || 0);
  const elapsedSinceAnchorMs =
    heroClientAnchorMs > 0 ? Math.max(0, Date.now() - heroClientAnchorMs) : 0;
  const estimatedMs = Math.min(durationMs, heroBaseProgressMs + elapsedSinceAnchorMs);

  // Smooth 1s forward tick, snapping immediately if drift > 1.5s.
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
  document.getElementById('hero-time-elapsed').textContent = formatDuration(displayProgressMs);
  document.getElementById('hero-time-duration').textContent = formatDuration(durationMs);
  document.getElementById('hero-progress-fill').style.width = `${pct}%`;

  const threshEl = document.getElementById('hero-threshold-status');
  threshEl.textContent = isReady
    ? '✓ READY · SCROBBLES WHEN TRACK ENDS OR IS SKIPPED'
    : `${pct}% · SCROBBLES AT 50%`;
  threshEl.classList.toggle('armed', isReady);
}

// Updates the top Now Playing card with active Spotify track and 50% scrobble progress bar.
function renderHeroDeck(nowPlaying) {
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

  if (!nowPlaying || !nowPlaying.isPlaying) {
    heroTrackSignature = null;
    heroServerFetchedAtMs = 0;
    heroBaseProgressMs = 0;
    heroClientAnchorMs = 0;
    heroLastRenderedProgressMs = 0;

    deckEl.classList.remove('is-live');
    ambientEl.classList.remove('has-art');
    ambientEl.style.backgroundImage = '';
    coverWrapEl.innerHTML = `<div class="hero-cover-placeholder" aria-hidden="true">${GUY_FAWKES_SVG}</div>`;
    statePillEl.className = 'deck-pill idle';
    statePillEl.textContent = 'NOT PLAYING';
    purgedPillEl.classList.add('d-none');
    titleEl.textContent = 'Nothing playing on Spotify right now';
    artistLineEl.textContent =
      'Play a song on Spotify to automatically purge its title and scrobble to Last.fm';
    originalLineEl.classList.add('d-none');
    progressWrapEl.classList.add('d-none');
    overrideBtnEl.classList.add('d-none');
    return;
  }

  deckEl.classList.add('is-live');

  if (nowPlaying.albumArt) {
    ambientEl.style.backgroundImage = `url("${escapeHtml(nowPlaying.albumArt)}")`;
    ambientEl.classList.add('has-art');
    coverWrapEl.innerHTML = `<img src="${escapeHtml(nowPlaying.albumArt)}" class="hero-cover-img" alt="" />`;
  } else {
    ambientEl.classList.remove('has-art');
    ambientEl.style.backgroundImage = '';
    coverWrapEl.innerHTML = `<div class="hero-cover-placeholder" aria-hidden="true">${GUY_FAWKES_SVG}</div>`;
  }

  statePillEl.className = 'deck-pill live';
  statePillEl.innerHTML =
    '<span class="eq-bars"><span></span><span></span><span></span><span></span></span> NOW PLAYING';

  const titleChanged =
    nowPlaying.originalTitle && nowPlaying.originalTitle !== nowPlaying.normalizedTitle;
  const artistChanged =
    nowPlaying.originalArtist && nowPlaying.originalArtist !== nowPlaying.normalizedArtist;
  const isPurged = titleChanged || artistChanged;

  purgedPillEl.classList.toggle('d-none', !isPurged);

  const title = nowPlaying.normalizedTitle || nowPlaying.originalTitle || 'Unknown Track';
  const artist = nowPlaying.normalizedArtist || nowPlaying.originalArtist || 'Unknown Artist';
  const album = nowPlaying.normalizedAlbum || nowPlaying.album || '';

  titleEl.innerHTML = `<a href="${buildLastFmTrackUrl(artist, title)}" target="_blank" rel="noopener noreferrer" class="track-link">${escapeHtml(title)}</a>`;
  artistLineEl.innerHTML = `<a href="${buildLastFmArtistUrl(artist)}" target="_blank" rel="noopener noreferrer" class="track-link">${escapeHtml(artist)}</a>${
    album ? ` <span style="color: var(--text-muted);">· ${escapeHtml(album)}</span>` : ''
  }`;

  if (isPurged) {
    const srcLabel = titleChanged ? nowPlaying.originalTitle : nowPlaying.originalArtist;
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
  overrideBtnEl.onclick = () =>
    openOverrideModal({
      matchTitle: nowPlaying.originalTitle || title,
      matchArtist: nowPlaying.originalArtist || artist,
      targetTitle: title,
      targetArtist: artist,
      targetAlbum: album,
    });
}

function renderTrackRow({
  albumArt,
  title,
  artist,
  album,
  originalTitle,
  originalArtist,
  timeLabel,
  historyIndex = null,
}) {
  const titleChanged = originalTitle && originalTitle !== title;
  const artistChanged = originalArtist && originalArtist !== artist;
  const wasNormalized = titleChanged || artistChanged;
  const badgeSource = titleChanged ? originalTitle : originalArtist;

  const srcTitle = originalTitle || title;
  const srcArtist = originalArtist || artist;
  const albumHtml = album
    ? ' <span style="color: var(--text-muted);">· ' + escapeHtml(album) + '</span>'
    : '';
  const purgedChipHtml = wasNormalized
    ? '<span class="purged-chip">PURGED</span>'
    : '';
  const wasLineHtml = wasNormalized
    ? '<div class="track-was-line text-truncate" title="Original: ' +
      escapeHtml(badgeSource) +
      '">Original: ' +
      escapeHtml(badgeSource) +
      '</div>'
    : '';

  const editBtnHtml =
    '<button type="button" class="btn btn-sm row-action-btn row-action-edit js-quick-override" ' +
    'data-match-title="' + escapeHtml(srcTitle) + '" ' +
    'data-match-artist="' + escapeHtml(srcArtist) + '" ' +
    'data-target-title="' + escapeHtml(title) + '" ' +
    'data-target-artist="' + escapeHtml(artist) + '" ' +
    'data-target-album="' + escapeHtml(album || '') + '" ' +
    'title="Edit or create custom rule for this track">Edit</button>';
  const deleteScrobbleBtnHtml =
    historyIndex !== null
      ? '<button type="button" class="btn btn-sm row-action-btn row-action-delete js-delete-scrobble" ' +
        'data-index="' + historyIndex + '" ' +
        'title="Delete scrobble">Del</button>'
      : '';

  const coverHtml = albumArt
    ? `<img src="${escapeHtml(albumArt)}" class="cover-thumb" alt="" />`
    : `<div class="cover-thumb d-inline-flex align-items-center justify-content-center opacity-50" aria-hidden="true">${GUY_FAWKES_SVG}</div>`;

  return `
    <div class="track-row">
      ${coverHtml}

      <div class="flex-grow-1 overflow-hidden">
        <div class="d-flex align-items-center gap-2">
          <a
            href="${buildLastFmTrackUrl(artist, title)}"
            target="_blank"
            rel="noopener noreferrer"
            class="track-title track-link text-truncate"
            title="Open track on Last.fm"
          >${escapeHtml(title)}</a>
          ${purgedChipHtml}
        </div>
        <div class="track-artist text-truncate">
          <a
            href="${buildLastFmArtistUrl(artist)}"
            target="_blank"
            rel="noopener noreferrer"
            class="track-link"
            title="Open artist on Last.fm"
          >${escapeHtml(artist)}</a>${albumHtml}
        </div>
        ${wasLineHtml}
      </div>

      <div class="d-flex align-items-center gap-2 flex-shrink-0">
        ${editBtnHtml}
        ${deleteScrobbleBtnHtml}
        <div class="scrobble-meta">
          <span class="time-label">${timeLabel}</span>
        </div>
      </div>
    </div>
  `;
}

function renderDashboard(data) {
  const feedEl = document.getElementById('track-feed');
  const totalEl = document.getElementById('scrobble-total');
  const purgedEl = document.getElementById('purged-total');

  renderHeroDeck(data.nowPlaying);

  const history = Array.isArray(data.history) ? data.history : [];
  totalEl.textContent = history.length;

  const historyPurged = history.filter(
    (item) => item.originalTitle !== item.normalizedTitle
  ).length;
  purgedEl.textContent = historyPurged;

  if (currentView === 'playlist' || currentView === 'overrides') return;

  const rows = [];
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i];
    const itemPurged = item.originalTitle !== item.normalizedTitle;
    if (currentView === 'all' || itemPurged) {
      rows.push(
        renderTrackRow({
          albumArt: item.albumArt,
          title: item.normalizedTitle,
          artist: item.artist,
          album: item.album,
          originalTitle: item.originalTitle,
          timeLabel: timeAgo(item.scrobbledAt),
          historyIndex: i,
        })
      );
    }
  }

  if (rows.length === 0) {
    feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);"><div class="mb-2 d-inline-flex align-items-center justify-content-center opacity-50">${GUY_FAWKES_SVG}</div><div>No scrobbles yet. Tracks appear here automatically once you listen past 50% and finish or skip.</div></div>`;
  } else {
    feedEl.innerHTML = rows.join('');
  }
}

function renderPlaylistsSidebar() {
  const listEl = document.getElementById('playlist-list');
  const q = playlistFilterText.trim().toLowerCase();
  const filtered = q
    ? playlistsData.filter(
        (pl) =>
          (pl.name || '').toLowerCase().includes(q) ||
          (pl.owner || '').toLowerCase().includes(q)
      )
    : playlistsData;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="p-4 text-center small" style="color: var(--text-muted);">No matching playlists.</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((pl) => {
      const ownerHtml = pl.owner ? ' · ' + escapeHtml(pl.owner) : '';
      return `
      <button
        type="button"
        class="playlist-item ${pl.id === selectedPlaylistId ? 'active' : ''}"
        data-playlist-id="${pl.id}"
      >
        <img src="${pl.image || ''}" class="playlist-cover ${pl.image ? '' : 'opacity-25'}" alt="" />
        <div class="overflow-hidden flex-grow-1">
          <div class="playlist-name text-truncate">${escapeHtml(pl.name)}</div>
          <div class="playlist-sub text-truncate">${pl.trackCount} tracks${ownerHtml}</div>
        </div>
      </button>
    `;
    })
    .join('');
}

function renderSelectedPlaylist() {
  if (!selectedPlaylistDetail) return;
  const feedEl = document.getElementById('track-feed');
  const total = selectedPlaylistDetail.totalTracks || selectedPlaylistDetail.tracks.length;
  const currentPage = Math.floor(playlistPageOffset / PLAYLIST_PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PLAYLIST_PAGE_SIZE));

  document.getElementById('feed-heading').textContent =
    `${selectedPlaylistDetail.name} (${total} · Page ${currentPage}/${totalPages})`;

  if (selectedPlaylistDetail.tracks.length === 0) {
    feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">This playlist has no tracks.</div>`;
    return;
  }

  const rowsHtml = selectedPlaylistDetail.tracks
    .map((t) =>
      renderTrackRow({
        albumArt: t.albumArt,
        title: t.normalizedTitle,
        artist: t.normalizedArtist,
        album: t.normalizedAlbum || t.album,
        originalTitle: t.localizedTitle,
        originalArtist: t.localizedArtist,
        timeLabel: formatDuration(t.durationMs),
      })
    )
    .join('');

  const hasPrev = playlistPageOffset > 0;
  const hasNext = playlistPageOffset + PLAYLIST_PAGE_SIZE < total;

  const paginationHtml = totalPages > 1 ? `
    <div class="d-flex justify-content-between align-items-center px-3 py-3 border-top border-secondary border-opacity-25">
      <button
        type="button"
        class="btn btn-sm btn-deck-ghost js-pl-page"
        data-offset="${Math.max(0, playlistPageOffset - PLAYLIST_PAGE_SIZE)}"
        ${hasPrev ? '' : 'disabled'}
      >← Prev</button>

      <span class="mono-subtext">
        ${playlistPageOffset + 1}–${Math.min(playlistPageOffset + selectedPlaylistDetail.tracks.length, total)} / ${total}
      </span>

      <button
        type="button"
        class="btn btn-sm btn-deck-ghost js-pl-page"
        data-offset="${playlistPageOffset + PLAYLIST_PAGE_SIZE}"
        ${hasNext ? '' : 'disabled'}
      >Next →</button>
    </div>
  ` : '';

  feedEl.innerHTML = rowsHtml + paginationHtml;
}

async function selectPlaylist(playlistId, offset = 0) {
  selectedPlaylistId = playlistId;
  playlistPageOffset = offset;
  setView('playlist');
  renderPlaylistsSidebar();

  const feedEl = document.getElementById('track-feed');
  document.getElementById('feed-heading').textContent = 'Loading playlist...';
  feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">Fetching tracks from Spotify...</div>`;

  try {
    const res = await fetch(
      `/api/playlists/${encodeURIComponent(playlistId)}/tracks?limit=${PLAYLIST_PAGE_SIZE}&offset=${offset}`
    );
    if (!res.ok) throw new Error('Failed to load playlist tracks');
    selectedPlaylistDetail = await res.json();
    renderSelectedPlaylist();
    feedEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    feedEl.innerHTML = `<div class="p-5 text-center small text-danger">Failed to load playlist tracks: ${escapeHtml(err.message)}</div>`;
  }
}

function renderOverridesList() {
  const listEl = document.getElementById('overrides-list');
  if (overridesData.length === 0) {
    listEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">No custom rules yet. Click <b>+ New Rule</b> or click <b>Edit</b> on any track to add one.</div>`;
    return;
  }

  listEl.innerHTML = overridesData
    .map((rule) => {
      const albumBadgeHtml = rule.targetAlbum
        ? '<span class="purged-chip">ALBUM: ' + escapeHtml(rule.targetAlbum) + '</span>'
        : '';
      return `
    <div class="track-row justify-content-between">
      <div class="overflow-hidden">
        <div class="d-flex align-items-center gap-2 flex-wrap">
          <span class="small text-secondary">${escapeHtml(rule.matchArtist || '*')} - ${escapeHtml(rule.matchTitle || '*')}</span>
          <span style="color: var(--pink-accent);">→</span>
          <span class="fw-bold text-white">${escapeHtml(rule.targetArtist || '(keep)')} - ${escapeHtml(rule.targetTitle || '(keep)')}</span>
          ${albumBadgeHtml}
        </div>
      </div>
      <div class="d-flex align-items-center gap-2 flex-shrink-0">
        <button class="btn btn-sm row-action-btn row-action-edit js-edit-rule" style="opacity: 1;" data-id="${rule.id}">Edit</button>
        <button class="btn btn-sm row-action-btn row-action-delete js-delete-rule" style="opacity: 1;" data-id="${rule.id}">Del</button>
      </div>
    </div>
  `;
    })
    .join('');
}

async function saveOverrideRule() {
  const id = document.getElementById('rule-id').value;
  const payload = {
    matchTitle: document.getElementById('rule-match-title').value,
    matchArtist: document.getElementById('rule-match-artist').value,
    targetTitle: document.getElementById('rule-target-title').value,
    targetArtist: document.getElementById('rule-target-artist').value,
    targetAlbum: document.getElementById('rule-target-album').value,
  };

  const url = id ? `/api/overrides/${id}` : '/api/overrides';
  const method = id ? 'PUT' : 'POST';

  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.json();
    alert(err.error || 'Failed to save custom rule.');
    return;
  }

  if (overrideModalInstance) {
    overrideModalInstance.hide();
  }
  await fetchOverrides();
  if (currentView === 'playlist' && selectedPlaylistId) {
    await selectPlaylist(selectedPlaylistId, playlistPageOffset);
  }
}

async function deleteOverrideRule(id) {
  if (!confirm('Delete this custom rule?')) return;
  const res = await fetch(`/api/overrides/${id}`, { method: 'DELETE' });
  if (res.ok) {
    await fetchOverrides();
  }
}

async function fetchOverrides() {
  try {
    const res = await fetch('/api/overrides');
    if (!res.ok) return;
    overridesData = await res.json();
    document.getElementById('override-count-badge').textContent = overridesData.length;
    document.getElementById('rules-total').textContent = overridesData.length;
    if (currentView === 'overrides') {
      renderOverridesList();
    }
  } catch (err) {
    console.warn('Failed to fetch overrides:', err);
  }
}

async function fetchPlaylists() {
  const listEl = document.getElementById('playlist-list');
  try {
    const res = await fetch('/api/playlists');
    if (!res.ok) throw new Error('Failed to load playlists');
    playlistsData = await res.json();
    document.getElementById('playlists-total').textContent = playlistsData.length;
    renderPlaylistsSidebar();
  } catch (err) {
    listEl.innerHTML = `<div class="p-4 text-center small text-danger">Failed to load playlists. Try reconnecting Spotify (/login).</div>`;
  }
}

async function updateFeed() {
  try {
    const res = await fetch('/api/dashboard');
    if (!res.ok) throw new Error('API Error');
    latestData = await res.json();

    document.getElementById('status-dot').className = 'pulse-dot';
    document.getElementById('status-text').textContent = 'LIVE · 10S';

    renderDashboard(latestData);
  } catch (err) {
    document.getElementById('status-dot').className = 'pulse-dot offline';
    document.getElementById('status-text').textContent = 'OFFLINE';
  }
}

function initApp() {
  const modalEl = document.getElementById('overrideModal');
  if (modalEl && window.bootstrap) {
    overrideModalInstance = new bootstrap.Modal(modalEl);
  }

  const byokEl = document.getElementById('byokModal');
  if (byokEl && window.bootstrap) {
    byokModalInstance = new bootstrap.Modal(byokEl);
  }

  document.getElementById('tab-all').addEventListener('click', (e) => {
    e.preventDefault();
    setView('all');
  });
  document.getElementById('tab-purged').addEventListener('click', (e) => {
    e.preventDefault();
    setView('purged');
  });
  document.getElementById('tab-overrides').addEventListener('click', (e) => {
    e.preventDefault();
    setView('overrides');
  });

  document.getElementById('btn-back-recent').addEventListener('click', () => setView('all'));
  document.getElementById('btn-refresh-playlists').addEventListener('click', fetchPlaylists);
  document.getElementById('btn-new-rule').addEventListener('click', () => openOverrideModal());
  document.getElementById('btn-save-rule').addEventListener('click', saveOverrideRule);

  const byokBtn = document.getElementById('btn-byok-keys');
  if (byokBtn && byokModalInstance) {
    byokBtn.addEventListener('click', () => byokModalInstance.show());
  }

  const playlistSearchEl = document.getElementById('playlist-search-input');
  if (playlistSearchEl) {
    playlistSearchEl.addEventListener('input', (e) => {
      playlistFilterText = e.target.value || '';
      renderPlaylistsSidebar();
    });
  }

  const syncBtn = document.getElementById('btn-sync-scrobbles');
  if (syncBtn) {
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      syncBtn.textContent = 'Syncing...';
      try {
        await fetch('/api/scrobbles/sync', { method: 'POST' });
        await updateFeed();
      } finally {
        syncBtn.disabled = false;
        syncBtn.textContent = '↻ Sync';
      }
    });
  }

  document.getElementById('playlist-list').addEventListener('click', (e) => {
    const item = e.target.closest('.playlist-item');
    if (!item) return;
    selectPlaylist(item.dataset.playlistId, 0);
  });

  document.getElementById('track-feed').addEventListener('click', (e) => {
    const pageBtn = e.target.closest('.js-pl-page');
    if (pageBtn && !pageBtn.disabled && selectedPlaylistId) {
      const nextOffset = parseInt(pageBtn.dataset.offset, 10) || 0;
      selectPlaylist(selectedPlaylistId, nextOffset);
      return;
    }

    const delScrobbleBtn = e.target.closest('.js-delete-scrobble');
    if (delScrobbleBtn) {
      if (!confirm('Are you sure you want to delete this scrobble?')) return;
      const targetIdx = delScrobbleBtn.dataset.index;
      fetch(`/api/scrobbles/${encodeURIComponent(targetIdx)}`, { method: 'DELETE' })
        .then((res) => (res.ok ? updateFeed() : null));
      return;
    }

    const btn = e.target.closest('.js-quick-override');
    if (!btn) return;
    openOverrideModal({
      matchTitle: btn.dataset.matchTitle,
      matchArtist: btn.dataset.matchArtist,
      targetTitle: btn.dataset.targetTitle,
      targetArtist: btn.dataset.targetArtist,
      targetAlbum: btn.dataset.targetAlbum,
    });
  });

  document.getElementById('overrides-list').addEventListener('click', (e) => {
    const editBtn = e.target.closest('.js-edit-rule');
    if (editBtn) {
      const rule = overridesData.find((r) => r.id === editBtn.dataset.id);
      if (rule) openOverrideModal(rule);
      return;
    }

    const delBtn = e.target.closest('.js-delete-rule');
    if (delBtn) {
      deleteOverrideRule(delBtn.dataset.id);
    }
  });

  fetchOverrides();
  fetchPlaylists();
  updateFeed();
  setInterval(updateFeed, 5000);
  setInterval(tickHeroProgress, 1000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}