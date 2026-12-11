import {
  store,
  PLAYLIST_PAGE_SIZE,
  buildLastFmLibraryTrackUrl,
  escapeHtml,
} from './state.js';
import { tickHeroProgress } from './hero.js';
import {
  setView,
  openOverrideModal,
  renderDashboard,
  renderPlaylistsSidebar,
  renderSelectedPlaylist,
  renderOverridesList,
} from './views.js';

async function selectPlaylist(playlistId, offset = 0) {
  store.selectedPlaylistId = playlistId;
  store.playlistPageOffset = offset;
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
    store.selectedPlaylistDetail = await res.json();
    renderSelectedPlaylist();
    feedEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    feedEl.innerHTML = `<div class="p-5 text-center small text-danger">Failed to load playlist tracks: ${escapeHtml(err.message)}</div>`;
  }
}

async function saveOverrideRule() {
  const id = document.getElementById('rule-id').value;
  const payload = {
    matchTitle: document.getElementById('rule-match-title').value,
    matchArtist: document.getElementById('rule-match-artist').value,
    targetTitle: document.getElementById('rule-target-title').value,
    targetArtist: document.getElementById('rule-target-artist').value,
    targetAlbum: document.getElementById('rule-target-album').value,
    targetAlbumArtist: document.getElementById('rule-target-album-artist').value,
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

  if (store.overrideModalInstance) {
    store.overrideModalInstance.hide();
  }
  await fetchOverrides();
  if (store.currentView === 'playlist' && store.selectedPlaylistId) {
    await selectPlaylist(store.selectedPlaylistId, store.playlistPageOffset);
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
    store.overridesData = await res.json();
    document.getElementById('override-count-badge').textContent = store.overridesData.length;
    document.getElementById('rules-total').textContent = store.overridesData.length;
    if (store.currentView === 'overrides') {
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
    store.playlistsData = await res.json();
    document.getElementById('playlists-total').textContent = store.playlistsData.length;
    renderPlaylistsSidebar();
  } catch (err) {
    listEl.innerHTML = `<div class="p-4 text-center small text-danger">Failed to load playlists. Try reconnecting Spotify (/login).</div>`;
  }
}

async function updateFeed() {
  try {
    const res = await fetch('/api/dashboard');
    if (!res.ok) throw new Error('API Error');
    store.latestData = await res.json();

    document.getElementById('status-dot').className = 'pulse-dot';
    document.getElementById('status-text').textContent = 'LIVE · 10S';

    renderDashboard(store.latestData);
  } catch (err) {
    document.getElementById('status-dot').className = 'pulse-dot offline';
    document.getElementById('status-text').textContent = 'OFFLINE';
  }
}

function initApp() {
  const modalEl = document.getElementById('overrideModal');
  if (modalEl && window.bootstrap) {
    store.overrideModalInstance = new bootstrap.Modal(modalEl);
  }

  const byokEl = document.getElementById('byokModal');
  if (byokEl && window.bootstrap) {
    store.byokModalInstance = new bootstrap.Modal(byokEl);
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
  if (byokBtn && store.byokModalInstance) {
    byokBtn.addEventListener('click', () => store.byokModalInstance.show());
  }

  const playlistSearchEl = document.getElementById('playlist-search-input');
  if (playlistSearchEl) {
    playlistSearchEl.addEventListener('input', (e) => {
      store.playlistFilterText = e.target.value || '';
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
    if (pageBtn && !pageBtn.disabled && store.selectedPlaylistId) {
      const nextOffset = parseInt(pageBtn.dataset.offset, 10) || 0;
      selectPlaylist(store.selectedPlaylistId, nextOffset);
      return;
    }

    const delScrobbleBtn = e.target.closest('.js-delete-scrobble');
    if (delScrobbleBtn) {
      const targetIdx = Number(delScrobbleBtn.dataset.index);
      const targetEntry = Array.isArray(store.latestData?.history)
        ? store.latestData.history[targetIdx]
        : null;
      const username = store.latestData?.lastfmUsername || 'NSWER4';
      const lfmLibUrl = buildLastFmLibraryTrackUrl(
        username,
        targetEntry?.artist,
        targetEntry?.normalizedTitle
      );

      const confirmMsg = lfmLibUrl
        ? 'Remove this scrobble from PurgeFM and open its Last.fm library page to delete it there?'
        : 'Remove this scrobble from PurgeFM?';

      if (!confirm(confirmMsg)) return;

      // Open window synchronously inside click handler to bypass browser popup blockers.
      const popupTab = lfmLibUrl ? window.open('about:blank', '_blank') : null;

      fetch(`/api/scrobbles/${encodeURIComponent(targetIdx)}`, { method: 'DELETE' })
        .then((res) => {
          if (res.ok) {
            if (popupTab && lfmLibUrl) {
              popupTab.location.href = lfmLibUrl;
            }
            return updateFeed();
          }
          if (popupTab) popupTab.close();
          return null;
        })
        .catch(() => {
          if (popupTab) popupTab.close();
        });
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
      const rule = store.overridesData.find((r) => r.id === editBtn.dataset.id);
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