let currentView = 'all';
let latestData = null;
let overridesData = [];
let playlistsData = [];
let selectedPlaylistId = null;
let selectedPlaylistDetail = null;
let overrideModalInstance = null;
let playlistPageOffset = 0;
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
  if (!ms) return '';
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
      mode === 'purged' ? 'Purged Tracks Only' : 'Recent Tracks';
    if (latestData) renderDashboard(latestData);
  } else if (isOverrides) {
    renderOverridesList();
  }
}

function openOverrideModal(prefill = {}) {
  document.getElementById('rule-id').value = prefill.id || '';
  document.getElementById('overrideModalTitle').textContent = prefill.id
    ? 'Edit Override Rule'
    : 'New Custom Override Rule';
  document.getElementById('rule-match-title').value = prefill.matchTitle || '';
  document.getElementById('rule-match-artist').value = prefill.matchArtist || '';
  document.getElementById('rule-target-title').value = prefill.targetTitle || '';
  document.getElementById('rule-target-artist').value = prefill.targetArtist || '';
  document.getElementById('rule-target-album').value = prefill.targetAlbum || '';
  if (overrideModalInstance) {
    overrideModalInstance.show();
  }
}

function renderTrackRow({
  albumArt,
  title,
  artist,
  album,
  originalTitle,
  originalArtist,
  isNowPlaying,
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
  const purgedTagHtml = wasNormalized
    ? '<span class="purged-tag text-truncate" title="Original: ' +
      escapeHtml(badgeSource) +
      '">✦ ' +
      escapeHtml(badgeSource) +
      '</span>'
    : '';
  const editBtnHtml =
    '<button type="button" class="btn btn-sm py-0 px-2 rounded-pill js-quick-override" ' +
    'data-match-title="' + escapeHtml(srcTitle) + '" ' +
    'data-match-artist="' + escapeHtml(srcArtist) + '" ' +
    'data-target-title="' + escapeHtml(title) + '" ' +
    'data-target-artist="' + escapeHtml(artist) + '" ' +
    'data-target-album="' + escapeHtml(album || '') + '" ' +
    'style="font-size: 0.72rem; background-color: var(--pink-soft); color: var(--pink-accent); border: 1px solid rgba(244, 114, 182, 0.35);" ' +
    'title="Edit or create custom override rule for this track">Edit</button>';
  const deleteScrobbleBtnHtml =
    !isNowPlaying && historyIndex !== null
      ? '<button type="button" class="btn btn-sm py-0 px-2 rounded-pill js-delete-scrobble" ' +
        'data-index="' + historyIndex + '" ' +
        'style="font-size: 0.72rem; background-color: rgba(239, 68, 68, 0.12); color: #f87171; border: 1px solid rgba(239, 68, 68, 0.3);" ' +
        'title="Delete scrobble">Delete</button>'
      : '';
  const metaHtml = isNowPlaying
    ? '<span class="now-playing-text"><span class="eq-bars"><span></span><span></span><span></span><span></span></span>Scrobbling now</span>'
    : '<span class="time-label">' + timeLabel + '</span>';

  const coverHtml = albumArt
    ? `<img src="${escapeHtml(albumArt)}" class="cover-thumb" alt="" />`
    : `<div class="cover-thumb d-inline-flex align-items-center justify-content-center opacity-50" aria-hidden="true">${GUY_FAWKES_SVG}</div>`;

  return `
    <div class="track-row ${isNowPlaying ? 'is-now-playing' : ''}">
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
          ${purgedTagHtml}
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
      </div>

      <div class="d-flex align-items-center gap-2">
        ${editBtnHtml}
        ${deleteScrobbleBtnHtml}

        <div class="scrobble-meta">
          ${metaHtml}
        </div>
      </div>
    </div>
  `;
}

function renderDashboard(data) {
  const feedEl = document.getElementById('track-feed');
  const totalEl = document.getElementById('scrobble-total');
  const purgedEl = document.getElementById('purged-total');

  const history = Array.isArray(data.history) ? data.history : [];
  totalEl.textContent = history.length;

  const historyPurged = history.filter(
    (item) => item.originalTitle !== item.normalizedTitle
  ).length;
  const nowPlayingPurged =
    data.nowPlaying &&
    data.nowPlaying.isPlaying &&
    (data.nowPlaying.originalTitle !== data.nowPlaying.normalizedTitle ||
      data.nowPlaying.originalArtist !== data.nowPlaying.normalizedArtist)
      ? 1
      : 0;

  purgedEl.textContent = historyPurged + nowPlayingPurged;

  if (currentView === 'playlist' || currentView === 'overrides') return;

  const rows = [];

  if (data.nowPlaying && data.nowPlaying.isPlaying) {
    const npPurged =
      data.nowPlaying.originalTitle !== data.nowPlaying.normalizedTitle ||
      data.nowPlaying.originalArtist !== data.nowPlaying.normalizedArtist;

    if (currentView === 'all' || npPurged) {
      rows.push(
        renderTrackRow({
          albumArt: data.nowPlaying.albumArt,
          title: data.nowPlaying.normalizedTitle,
          artist: data.nowPlaying.normalizedArtist,
          album: data.nowPlaying.normalizedAlbum || data.nowPlaying.album,
          originalTitle: data.nowPlaying.originalTitle,
          originalArtist: data.nowPlaying.originalArtist,
          isNowPlaying: true,
        })
      );
    }
  }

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
          isNowPlaying: false,
          timeLabel: timeAgo(item.scrobbledAt),
          historyIndex: i,
        })
      );
    }
  }

  if (rows.length === 0) {
    feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);"><div class="mb-2 d-inline-flex align-items-center justify-content-center opacity-50">${GUY_FAWKES_SVG}</div><div>No tracks to display. Play a song on Spotify to start scrobbling!</div></div>`;
  } else {
    feedEl.innerHTML = rows.join('');
  }
}

function renderPlaylistsSidebar() {
  const listEl = document.getElementById('playlist-list');
  if (playlistsData.length === 0) {
    listEl.innerHTML = `<div class="p-4 text-center small" style="color: var(--text-muted);">No playlists found.</div>`;
    return;
  }

  listEl.innerHTML = playlistsData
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
    `${selectedPlaylistDetail.name} (${total} tracks · Page ${currentPage}/${totalPages})`;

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
        isNowPlaying: false,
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
        class="btn btn-sm btn-outline-secondary js-pl-page"
        data-offset="${Math.max(0, playlistPageOffset - PLAYLIST_PAGE_SIZE)}"
        ${hasPrev ? '' : 'disabled'}
      >← Prev</button>

      <span class="small" style="color: var(--text-muted);">
        Showing ${playlistPageOffset + 1}–${Math.min(playlistPageOffset + selectedPlaylistDetail.tracks.length, total)} of ${total}
      </span>

      <button
        type="button"
        class="btn btn-sm btn-outline-secondary js-pl-page"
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
    listEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">No custom rules yet. Click <b>+ New Rule</b> or hover over any track and click <b>Edit</b> to add one!</div>`;
    return;
  }

  listEl.innerHTML = overridesData
    .map((rule) => {
      const albumBadgeHtml = rule.targetAlbum
        ? '<span class="purged-tag">Album: ' + escapeHtml(rule.targetAlbum) + '</span>'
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
        <button class="btn btn-sm btn-outline-secondary py-0 px-2 js-edit-rule" data-id="${rule.id}" style="font-size: 0.75rem;">Edit</button>
        <button class="btn btn-sm btn-outline-danger py-0 px-2 js-delete-rule" data-id="${rule.id}" style="font-size: 0.75rem;">Delete</button>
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
    alert(err.error || 'Failed to save override rule.');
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
  if (!confirm('Delete this override rule?')) return;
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
    listEl.innerHTML = `<div class="p-4 text-center small text-danger">Failed to load playlists. Try re-authenticating Spotify (/login).</div>`;
  }
}

async function updateFeed() {
  try {
    const res = await fetch('/api/dashboard');
    if (!res.ok) throw new Error('API Error');
    latestData = await res.json();

    document.getElementById('status-dot').className = 'pulse-dot';
    document.getElementById('status-text').textContent = 'Live · 10s';

    renderDashboard(latestData);
  } catch (err) {
    document.getElementById('status-dot').className = 'pulse-dot offline';
    document.getElementById('status-text').textContent = 'Offline';
  }
}

function initApp() {
  const modalEl = document.getElementById('overrideModal');
  if (modalEl && window.bootstrap) {
    overrideModalInstance = new bootstrap.Modal(modalEl);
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
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}