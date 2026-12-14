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

let currentUser = null;
let isUpdatingFeed = false;

function formatOAuthErrorMessage(code) {
  switch (code) {
    case 'spotify_denied':
      return 'Spotify authorization was cancelled.';
    case 'spotify_config':
      return 'Spotify Client ID/Secret is missing or invalid.';
    case 'spotify_exchange':
      return 'Failed to exchange Spotify authorization code.';
    case 'lastfm_config':
      return 'Last.fm API Key/Secret is missing or invalid.';
    case 'lastfm_session':
      return 'Failed to complete Last.fm session authentication.';
    default:
      return 'OAuth connection could not be completed.';
  }
}

function renderAuthControls(user) {
  currentUser = user || null;
  store.currentUser = currentUser;
  const guestLinks = document.getElementById('guest-auth-links');
  const badgeEl = document.getElementById('user-account-badge');
  const nameEl = document.getElementById('nav-user-display');

  if (!guestLinks || !badgeEl || !nameEl) return;

  if (currentUser) {
    guestLinks.classList.add('d-none');
    guestLinks.classList.remove('d-inline-flex');
    badgeEl.classList.remove('d-none');
    badgeEl.classList.add('d-flex');
    nameEl.textContent =
      currentUser.display_name || currentUser.displayName || currentUser.username || 'User';
  } else {
    guestLinks.classList.remove('d-none');
    guestLinks.classList.add('d-inline-flex');
    badgeEl.classList.add('d-none');
    badgeEl.classList.remove('d-flex');
    nameEl.textContent = '';
  }
}

async function fetchCurrentUser() {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) {
      renderAuthControls(null);
      return null;
    }
    const data = await res.json();
    renderAuthControls(data.user || null);
    return data.user || null;
  } catch {
    renderAuthControls(null);
    return null;
  }
}

function setByokFeedback(message, isError = false) {
  const alertEl = document.getElementById('byok-feedback');
  if (!alertEl) return;
  if (!message) {
    alertEl.classList.add('d-none');
    alertEl.textContent = '';
    return;
  }
  alertEl.className = `alert py-2 px-3 small ${isError ? 'alert-danger' : 'alert-success'}`;
  alertEl.textContent = message;
}

function updateByokConnectionStatus(creds) {
  const statusEl = document.getElementById('byok-connection-status');
  if (!statusEl) return;

  if (!currentUser) {
    statusEl.textContent = 'Sign in first to save and connect your personal credentials.';
    return;
  }

  const spotifyLabel = creds?.spotifyConnected ? 'Spotify: Connected' : 'Spotify: Not connected';
  const lastfmLabel = creds?.lastfmConnected
    ? `Last.fm: Connected (${creds.lastfmUsername || 'linked'})`
    : 'Last.fm: Not connected';
  statusEl.textContent = `${spotifyLabel} · ${lastfmLabel}`;
}

async function loadByokModalState() {
  setByokFeedback('');
  const clientIdEl = document.getElementById('byok-spotify-client-id');
  const clientSecretEl = document.getElementById('byok-spotify-client-secret');
  const lfmKeyEl = document.getElementById('byok-lastfm-api-key');
  const lfmSecretEl = document.getElementById('byok-lastfm-shared-secret');

  if (clientSecretEl) clientSecretEl.value = '';
  if (lfmSecretEl) lfmSecretEl.value = '';

  if (!currentUser) {
    updateByokConnectionStatus(null);
    return;
  }

  try {
    const res = await fetch('/api/auth/credentials', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Failed to load credentials.');
    const creds = await res.json();

    if (clientIdEl) clientIdEl.value = creds.spotifyClientId || '';
    if (lfmKeyEl) lfmKeyEl.value = creds.lastfmApiKey || '';
    if (clientSecretEl) {
      clientSecretEl.placeholder = creds.hasSpotifyClientSecret
        ? 'Saved (leave blank to keep)'
        : 'Spotify Developer Client Secret';
    }
    if (lfmSecretEl) {
      lfmSecretEl.placeholder = creds.hasLastfmSharedSecret
        ? 'Saved (leave blank to keep)'
        : 'Last.fm Shared Secret';
    }
    updateByokConnectionStatus(creds);
  } catch (err) {
    setByokFeedback(err.message || 'Could not load saved keys.', true);
  }
}

async function saveByokCredentials() {
  if (!currentUser) {
    window.location.href = '/login.html';
    return;
  }

  const saveBtn = document.getElementById('btn-save-byok');
  const spotifyClientId = document.getElementById('byok-spotify-client-id')?.value.trim() || '';
  const spotifyClientSecret =
    document.getElementById('byok-spotify-client-secret')?.value.trim() || '';
  const lastfmApiKey = document.getElementById('byok-lastfm-api-key')?.value.trim() || '';
  const lastfmSharedSecret =
    document.getElementById('byok-lastfm-shared-secret')?.value.trim() || '';

  const payload = {
    spotifyClientId,
    lastfmApiKey,
    // Omit secret fields when left blank so existing encrypted secrets remain untouched.
    ...(spotifyClientSecret ? { spotifyClientSecret } : {}),
    ...(lastfmSharedSecret ? { lastfmSharedSecret } : {}),
  };

  if (saveBtn) saveBtn.disabled = true;
  setByokFeedback('');

  try {
    const res = await fetch('/api/auth/credentials', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || 'Failed to save credentials.');
    }

    setByokFeedback('Personal API keys saved.');
    await loadByokModalState();
  } catch (err) {
    setByokFeedback(err.message || 'Failed to save credentials.', true);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function selectPlaylist(playlistId, offset = 0) {
  if (!currentUser) {
    window.location.href = '/login.html';
    return;
  }

  store.selectedPlaylistId = playlistId;
  store.playlistPageOffset = offset;
  setView('playlist');
  renderPlaylistsSidebar();

  const feedEl = document.getElementById('track-feed');
  document.getElementById('feed-heading').textContent = 'Loading playlist...';
  feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">Fetching tracks from Spotify...</div>`;

  try {
    const res = await fetch(
      `/api/playlists/${encodeURIComponent(playlistId)}/tracks?limit=${PLAYLIST_PAGE_SIZE}&offset=${offset}`,
      { credentials: 'same-origin' }
    );
    if (res.status === 401) {
      window.location.href = '/login.html';
      return;
    }
    if (!res.ok) throw new Error('Failed to load playlist tracks');
    store.selectedPlaylistDetail = await res.json();
    renderSelectedPlaylist();
    feedEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    feedEl.innerHTML = `<div class="p-5 text-center small text-danger">Failed to load playlist tracks: ${escapeHtml(err.message)}</div>`;
  }
}

async function saveOverrideRule() {
  if (!currentUser) {
    alert('Please sign in first to save custom override rules.');
    window.location.href = '/login.html';
    return;
  }

  const id = document.getElementById('rule-id').value;
  const payload = {
    matchTitle: document.getElementById('rule-match-title').value,
    matchArtist: document.getElementById('rule-match-artist').value,
    targetTitle: document.getElementById('rule-target-title').value,
    targetArtist: document.getElementById('rule-target-artist').value,
    targetAlbum: document.getElementById('rule-target-album').value,
    targetAlbumArtist: document.getElementById('rule-target-album-artist').value,
  };

  const url = id ? `/api/overrides/${encodeURIComponent(id)}` : '/api/overrides';
  const method = id ? 'PUT' : 'POST';

  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(payload),
  });

  if (res.status === 401) {
    window.location.href = '/login.html';
    return;
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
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
  if (!currentUser) return;
  if (!confirm('Delete this custom rule?')) return;
  const res = await fetch(`/api/overrides/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (res.status === 401) {
    window.location.href = '/login.html';
    return;
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    alert(err.error || 'Failed to delete custom rule.');
    return;
  }
  await fetchOverrides();
}

async function fetchOverrides() {
  if (!currentUser) {
    store.overridesData = [];
    document.getElementById('override-count-badge').textContent = '0';
    document.getElementById('rules-total').textContent = '0';
    if (store.currentView === 'overrides') {
      renderOverridesList();
    }
    return;
  }

  try {
    const res = await fetch('/api/overrides', { credentials: 'same-origin' });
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
  if (!currentUser) {
    store.playlistsData = [];
    document.getElementById('playlists-total').textContent = '0';
    renderPlaylistsSidebar();
    return;
  }

  try {
    const res = await fetch('/api/playlists', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('Failed to load playlists');
    store.playlistsData = await res.json();
    document.getElementById('playlists-total').textContent = store.playlistsData.length;
    renderPlaylistsSidebar();
  } catch (err) {
    listEl.innerHTML = `<div class="p-4 text-center small text-danger">Failed to load playlists. Try reconnecting Spotify (/oauth/login).</div>`;
  }
}

async function updateFeed() {
  if (isUpdatingFeed) return;
  isUpdatingFeed = true;
  try {
    const res = await fetch('/api/dashboard', { credentials: 'same-origin' });
    if (!res.ok) throw new Error('API Error');
    store.latestData = await res.json();

    document.getElementById('status-dot').className = 'pulse-dot';
    document.getElementById('status-text').textContent = 'LIVE · 5S';

    renderDashboard(store.latestData);
  } catch (err) {
    document.getElementById('status-dot').className = 'pulse-dot offline';
    document.getElementById('status-text').textContent = 'OFFLINE';
  } finally {
    isUpdatingFeed = false;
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
    byokEl.addEventListener('show.bs.modal', loadByokModalState);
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

  const saveByokBtn = document.getElementById('btn-save-byok');
  if (saveByokBtn) {
    saveByokBtn.addEventListener('click', saveByokCredentials);
  }

  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      window.location.href = '/login.html';
    });
  }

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
      if (!currentUser) {
        window.location.href = '/login.html';
        return;
      }
      syncBtn.disabled = true;
      syncBtn.textContent = 'Syncing...';
      try {
        const res = await fetch('/api/scrobbles/sync', {
          method: 'POST',
          credentials: 'same-origin',
        });
        if (res.status === 401) {
          window.location.href = '/login.html';
          return;
        }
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
    const histPageBtn = e.target.closest('.js-history-page');
    if (histPageBtn && !histPageBtn.disabled && store.latestData) {
      store.historyPageOffset = parseInt(histPageBtn.dataset.offset, 10) || 0;
      renderDashboard(store.latestData);
      document.getElementById('track-feed')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const pageBtn = e.target.closest('.js-pl-page');
    if (pageBtn && !pageBtn.disabled && store.selectedPlaylistId) {
      const nextOffset = parseInt(pageBtn.dataset.offset, 10) || 0;
      selectPlaylist(store.selectedPlaylistId, nextOffset);
      return;
    }

    const delScrobbleBtn = e.target.closest('.js-delete-scrobble');
    if (delScrobbleBtn) {
      if (!currentUser) {
        window.location.href = '/login.html';
        return;
      }
      if (delScrobbleBtn.dataset.deleting === '1') return;

      const targetIdx = Number(delScrobbleBtn.dataset.index);
      const targetEntry = Array.isArray(store.latestData?.history)
        ? store.latestData.history[targetIdx]
        : null;
      if (!Number.isInteger(targetIdx) || targetIdx < 0 || !targetEntry) return;

      delScrobbleBtn.dataset.deleting = '1';

      const username = store.latestData?.lastfmUsername || null;
      const lfmLibUrl = username
        ? buildLastFmLibraryTrackUrl(username, targetEntry.artist, targetEntry.normalizedTitle)
        : null;

      if (lfmLibUrl) {
        window.open(lfmLibUrl, '_blank', 'noopener,noreferrer');
      }

      fetch(`/api/scrobbles/${encodeURIComponent(targetIdx)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      })
        .then((res) => {
          if (res.status === 401) {
            window.location.href = '/login.html';
            return null;
          }
          return res.ok ? updateFeed() : null;
        })
        .finally(() => {
          delScrobbleBtn.dataset.deleting = '0';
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
      targetAlbumArtist: btn.dataset.targetAlbumArtist,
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

  const urlParams = new URLSearchParams(window.location.search);
  const oauthProvider = urlParams.get('oauth');
  const oauthError = urlParams.get('oauth_error');
  const isWelcome = urlParams.get('welcome') === '1';

  fetchCurrentUser().then(async (user) => {
    await Promise.all([fetchOverrides(), fetchPlaylists()]);
    await updateFeed();

    if (oauthProvider || oauthError || (isWelcome && user)) {
      window.history.replaceState({}, '', '/');
      if (store.byokModalInstance) {
        store.byokModalInstance.show();
      }
      if (oauthError) {
        setByokFeedback(formatOAuthErrorMessage(oauthError), true);
      } else if (oauthProvider) {
        setByokFeedback(
          `${oauthProvider === 'spotify' ? 'Spotify' : 'Last.fm'} connected successfully.`,
          false
        );
      }
    }
  });

  setInterval(updateFeed, 5000);
  setInterval(tickHeroProgress, 1000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}