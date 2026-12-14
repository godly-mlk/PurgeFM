import {
  store,
  PLAYLIST_PAGE_SIZE,
  GUY_FAWKES_SVG,
  buildLastFmTrackUrl,
  buildLastFmArtistUrl,
  formatDuration,
  timeAgo,
  escapeHtml,
} from './state.js';
import { renderHeroDeck } from './hero.js';

export const HISTORY_PAGE_SIZE = 20;

function sanitizeImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
    return '';
  } catch {
    return '';
  }
}

function renderFallbackMask(extraClass = '', sizePx = 28) {
  return `
    <span
      class="d-inline-flex align-items-center justify-content-center ${extraClass}"
      style="width: ${sizePx}px; height: ${sizePx}px; aspect-ratio: 1 / 1; margin: auto; border-radius: 50%; background: rgba(5, 8, 12, 0.75); border: 1px solid rgba(56, 189, 248, 0.25); overflow: visible;"
      aria-hidden="true"
    >${GUY_FAWKES_SVG}</span>
  `;
}

function isHistoryItemPurged(item) {
  if (!item) return false;
  if (typeof item.isPurged === 'boolean') return item.isPurged;
  const titleChanged = Boolean(item.originalTitle) && item.originalTitle !== item.normalizedTitle;
  const artistChanged = Boolean(item.originalArtist) && item.originalArtist !== item.artist;
  return Boolean(item.overridden && (titleChanged || artistChanged));
}

export function openOverrideModal(prefill = {}) {
  const idEl = document.getElementById('rule-id');
  const titleEl = document.getElementById('overrideModalTitle');
  if (idEl) idEl.value = prefill.id || '';
  if (titleEl) {
    titleEl.textContent = prefill.id ? 'Edit Custom Rule' : 'New Custom Rule';
  }
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val || '';
  };
  setVal('rule-match-title', prefill.matchTitle);
  setVal('rule-match-artist', prefill.matchArtist);
  setVal('rule-target-title', prefill.targetTitle);
  setVal('rule-target-artist', prefill.targetArtist);
  setVal('rule-target-album', prefill.targetAlbum);
  setVal('rule-target-album-artist', prefill.targetAlbumArtist);

  if (store.overrideModalInstance) {
    store.overrideModalInstance.show();
  }
}

export function renderTrackRow({
  albumArt,
  title,
  artist,
  album,
  albumArtist = '',
  originalTitle,
  originalArtist,
  timeLabel,
  historyIndex = null,
  isPurged = null,
}) {
  const titleChanged = Boolean(originalTitle) && originalTitle !== title;
  const artistChanged = Boolean(originalArtist) && originalArtist !== artist;
  const showPurged =
    typeof isPurged === 'boolean' ? isPurged : Boolean(titleChanged || artistChanged);
  const badgeSource = titleChanged ? originalTitle : originalArtist;

  const srcTitle = originalTitle || title;
  const srcArtist = originalArtist || artist;
  const albumHtml = album
    ? ' <span style="color: var(--text-muted);">· ' + escapeHtml(album) + '</span>'
    : '';
  const purgedChipHtml = showPurged ? '<span class="purged-chip">PURGED</span>' : '';
  const wasLineHtml =
    showPurged && badgeSource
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
    'data-target-album-artist="' + escapeHtml(albumArtist || '') + '" ' +
    'title="Edit or create custom rule for this track">Edit</button>';
  const deleteScrobbleBtnHtml =
    historyIndex !== null
      ? '<button type="button" class="btn btn-sm row-action-btn row-action-delete js-delete-scrobble" ' +
        'data-index="' + historyIndex + '" ' +
        'title="Remove from PurgeFM & open Last.fm library to delete there">Del</button>'
      : '';

  const safeArt = sanitizeImageUrl(albumArt);
  const coverHtml = safeArt
    ? `<img src="${escapeHtml(safeArt)}" class="cover-thumb" alt="" />`
    : `<div class="cover-thumb d-inline-flex align-items-center justify-content-center">${renderFallbackMask('', 28)}</div>`;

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
          <span class="time-label">${escapeHtml(timeLabel)}</span>
        </div>
      </div>
    </div>
  `;
}

export function renderDashboard(data) {
  const feedEl = document.getElementById('track-feed');
  const totalEl = document.getElementById('scrobble-total');
  const purgedEl = document.getElementById('purged-total');
  const headingEl = document.getElementById('feed-heading');

  if (!feedEl) return;

  renderHeroDeck(data?.nowPlaying, openOverrideModal);

  const history = Array.isArray(data?.history) ? data.history : [];
  if (totalEl) totalEl.textContent = history.length;

  const purgedCount = history.filter(isHistoryItemPurged).length;
  if (purgedEl) purgedEl.textContent = purgedCount;

  if (store.currentView === 'playlist' || store.currentView === 'overrides') return;

  const filteredEntries = [];
  for (let i = 0; i < history.length; i += 1) {
    const item = history[i];
    const itemPurged = isHistoryItemPurged(item);
    if (store.currentView === 'all' || itemPurged) {
      filteredEntries.push({ item, originalIndex: i, itemPurged });
    }
  }

  const totalFiltered = filteredEntries.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / HISTORY_PAGE_SIZE));
  const rawOffset = Math.max(0, Number(store.historyPageOffset || 0));
  const maxOffset = Math.max(0, (totalPages - 1) * HISTORY_PAGE_SIZE);
  const safeOffset = Math.min(rawOffset, maxOffset);
  store.historyPageOffset = safeOffset;

  const currentPage = Math.floor(safeOffset / HISTORY_PAGE_SIZE) + 1;
  if (headingEl) {
    const baseLabel = store.currentView === 'purged' ? 'Purged Tracks Only' : 'Recent Scrobbles';
    headingEl.textContent =
      totalPages > 1 ? `${baseLabel} (${totalFiltered} · Page ${currentPage}/${totalPages})` : baseLabel;
  }

  if (totalFiltered === 0) {
    const emptyMsg =
      data?.authenticated === false
        ? 'Sign in and connect Spotify + Last.fm to view your live playback and scrobble history.'
        : store.currentView === 'purged'
          ? 'No custom-rule purged tracks yet. Tracks modified by a Custom Rule appear here.'
          : 'No scrobbles yet. Tracks appear here automatically once you listen past 50% and finish or skip.';
    feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);"><div class="mb-2 d-inline-flex align-items-center justify-content-center">${renderFallbackMask('', 34)}</div><div>${escapeHtml(emptyMsg)}</div></div>`;
    return;
  }

  const pageSlice = filteredEntries.slice(safeOffset, safeOffset + HISTORY_PAGE_SIZE);
  const rowsHtml = pageSlice
    .map(({ item, originalIndex, itemPurged }) =>
      renderTrackRow({
        albumArt: item.albumArt,
        title: item.normalizedTitle,
        artist: item.artist,
        album: item.album,
        albumArtist: item.albumArtist || '',
        originalTitle: item.originalTitle,
        originalArtist: item.originalArtist,
        timeLabel: timeAgo(item.scrobbledAt),
        historyIndex: originalIndex,
        isPurged: itemPurged,
      })
    )
    .join('');

  const hasPrev = safeOffset > 0;
  const hasNext = safeOffset + pageSlice.length < totalFiltered;
  const paginationHtml =
    totalPages > 1
      ? `
    <div class="d-flex justify-content-between align-items-center px-3 py-3 border-top border-secondary border-opacity-25">
      <button
        type="button"
        class="btn btn-sm btn-deck-ghost js-history-page"
        data-offset="${Math.max(0, safeOffset - HISTORY_PAGE_SIZE)}"
        ${hasPrev ? '' : 'disabled'}
      >← Prev</button>

      <span class="mono-subtext">
        ${safeOffset + 1}–${Math.min(safeOffset + pageSlice.length, totalFiltered)} / ${totalFiltered}
      </span>

      <button
        type="button"
        class="btn btn-sm btn-deck-ghost js-history-page"
        data-offset="${safeOffset + HISTORY_PAGE_SIZE}"
        ${hasNext ? '' : 'disabled'}
      >Next →</button>
    </div>
  `
      : '';

  feedEl.innerHTML = rowsHtml + paginationHtml;
}

export function renderPlaylistsSidebar() {
  const listEl = document.getElementById('playlist-list');
  if (!listEl) return;

  const q = store.playlistFilterText.trim().toLowerCase();
  const filtered = q
    ? store.playlistsData.filter(
        (pl) =>
          (pl.name || '').toLowerCase().includes(q) ||
          (pl.owner || '').toLowerCase().includes(q)
      )
    : store.playlistsData;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="p-4 text-center small" style="color: var(--text-muted);">No matching playlists.</div>`;
    return;
  }

  listEl.innerHTML = filtered
    .map((pl) => {
      const ownerHtml = pl.owner ? ' · ' + escapeHtml(pl.owner) : '';
      const safeCover = sanitizeImageUrl(pl.image);
      const coverHtml = safeCover
        ? `<img src="${escapeHtml(safeCover)}" class="playlist-cover" alt="" />`
        : `<div class="playlist-cover d-inline-flex align-items-center justify-content-center">${renderFallbackMask('', 26)}</div>`;
      return `
      <button
        type="button"
        class="playlist-item ${pl.id === store.selectedPlaylistId ? 'active' : ''}"
        data-playlist-id="${escapeHtml(pl.id)}"
      >
        ${coverHtml}
        <div class="overflow-hidden flex-grow-1">
          <div class="playlist-name text-truncate">${escapeHtml(pl.name)}</div>
          <div class="playlist-sub text-truncate">${Number(pl.trackCount || 0)} tracks${ownerHtml}</div>
        </div>
      </button>
    `;
    })
    .join('');
}

export function renderSelectedPlaylist() {
  if (!store.selectedPlaylistDetail) return;
  const feedEl = document.getElementById('track-feed');
  if (!feedEl) return;

  const total =
    store.selectedPlaylistDetail.totalTracks || store.selectedPlaylistDetail.tracks.length;
  const currentPage = Math.floor(store.playlistPageOffset / PLAYLIST_PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PLAYLIST_PAGE_SIZE));

  const headingEl = document.getElementById('feed-heading');
  if (headingEl) {
    headingEl.textContent =
      `${store.selectedPlaylistDetail.name} (${total} · Page ${currentPage}/${totalPages})`;
  }

  if (store.selectedPlaylistDetail.tracks.length === 0) {
    feedEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">This playlist has no tracks.</div>`;
    return;
  }

  const rowsHtml = store.selectedPlaylistDetail.tracks
    .map((t) =>
      renderTrackRow({
        albumArt: t.albumArt,
        title: t.normalizedTitle,
        artist: t.normalizedArtist,
        album: t.normalizedAlbum || t.album,
        albumArtist: t.albumArtist || '',
        originalTitle: t.localizedTitle,
        originalArtist: t.localizedArtist,
        timeLabel: formatDuration(t.durationMs),
      })
    )
    .join('');

  const hasPrev = store.playlistPageOffset > 0;
  const hasNext =
    store.playlistPageOffset + store.selectedPlaylistDetail.tracks.length < total;

  const paginationHtml =
    totalPages > 1
      ? `
    <div class="d-flex justify-content-between align-items-center px-3 py-3 border-top border-secondary border-opacity-25">
      <button
        type="button"
        class="btn btn-sm btn-deck-ghost js-pl-page"
        data-offset="${Math.max(0, store.playlistPageOffset - PLAYLIST_PAGE_SIZE)}"
        ${hasPrev ? '' : 'disabled'}
      >← Prev</button>

      <span class="mono-subtext">
        ${store.playlistPageOffset + 1}–${Math.min(store.playlistPageOffset + store.selectedPlaylistDetail.tracks.length, total)} / ${total}
      </span>

      <button
        type="button"
        class="btn btn-sm btn-deck-ghost js-pl-page"
        data-offset="${store.playlistPageOffset + PLAYLIST_PAGE_SIZE}"
        ${hasNext ? '' : 'disabled'}
      >Next →</button>
    </div>
  `
      : '';

  feedEl.innerHTML = rowsHtml + paginationHtml;
}

export function renderOverridesList() {
  const listEl = document.getElementById('overrides-list');
  if (!listEl) return;

  if (store.overridesData.length === 0) {
    listEl.innerHTML = `<div class="p-5 text-center small" style="color: var(--text-muted);">No custom rules yet. Click <b>+ New Rule</b> or click <b>Edit</b> on any track to add one.</div>`;
    return;
  }

  listEl.innerHTML = store.overridesData
    .map((rule) => {
      const albumBadgeHtml = rule.targetAlbum
        ? '<span class="purged-chip">ALBUM: ' + escapeHtml(rule.targetAlbum) + '</span>'
        : '';
      const albumArtistBadgeHtml = rule.targetAlbumArtist
        ? '<span class="purged-chip">ALBUM ARTIST: ' + escapeHtml(rule.targetAlbumArtist) + '</span>'
        : '';
      return `
    <div class="track-row justify-content-between">
      <div class="overflow-hidden">
        <div class="d-flex align-items-center gap-2 flex-wrap">
          <span class="small text-secondary">${escapeHtml(rule.matchArtist || '*')} - ${escapeHtml(rule.matchTitle || '*')}</span>
          <span style="color: var(--mint-accent);">→</span>
          <span class="fw-bold text-white">${escapeHtml(rule.targetArtist || '(keep)')} - ${escapeHtml(rule.targetTitle || '(keep)')}</span>
          ${albumBadgeHtml}
          ${albumArtistBadgeHtml}
        </div>
      </div>
      <div class="d-flex align-items-center gap-2 flex-shrink-0">
        <button class="btn btn-sm row-action-btn row-action-edit js-edit-rule" style="opacity: 1;" data-id="${escapeHtml(rule.id)}">Edit</button>
        <button class="btn btn-sm row-action-btn row-action-delete js-delete-rule" style="opacity: 1;" data-id="${escapeHtml(rule.id)}">Del</button>
      </div>
    </div>
  `;
    })
    .join('');
}

export function setView(mode) {
  store.currentView = mode;
  store.historyPageOffset = 0;

  if (mode !== 'playlist') {
    store.selectedPlaylistId = null;
    store.selectedPlaylistDetail = null;
    store.playlistPageOffset = 0;
    renderPlaylistsSidebar();
  }

  document.getElementById('tab-all')?.classList.toggle('active', mode === 'all');
  document.getElementById('tab-purged')?.classList.toggle('active', mode === 'purged');
  document.getElementById('tab-overrides')?.classList.toggle('active', mode === 'overrides');

  const isOverrides = mode === 'overrides';
  document.getElementById('tracks-panel')?.classList.toggle('d-none', isOverrides);
  document.getElementById('overrides-panel')?.classList.toggle('d-none', !isOverrides);

  const backBtn = document.getElementById('btn-back-recent');
  const subText = document.getElementById('feed-subtext');

  if (mode === 'playlist') {
    backBtn?.classList.remove('d-none');
    subText?.classList.add('d-none');
  } else {
    backBtn?.classList.add('d-none');
    subText?.classList.remove('d-none');
  }

  if (!isOverrides && mode !== 'playlist') {
    const headingEl = document.getElementById('feed-heading');
    if (headingEl) {
      headingEl.textContent =
        mode === 'purged' ? 'Purged Tracks Only' : 'Recent Scrobbles';
    }
    if (store.latestData) renderDashboard(store.latestData);
  } else if (isOverrides) {
    renderOverridesList();
  }
}