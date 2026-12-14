export const PLAYLIST_PAGE_SIZE = 50;

export const GUY_FAWKES_SVG = `
  <svg
    class="anon-mask-svg"
    viewBox="0 0 100 100"
    width="24"
    height="24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
  >
    <circle
      cx="50"
      cy="50"
      r="42"
      stroke="currentColor"
      stroke-width="5"
      stroke-opacity="0.9"
    />
    <circle
      cx="50"
      cy="50"
      r="34"
      fill="#05080c"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-opacity="0.4"
    />
    <rect
      x="33"
      y="42"
      width="5"
      height="16"
      rx="2.5"
      fill="#f1f7fc"
    />
    <rect
      x="42.5"
      y="31"
      width="5"
      height="38"
      rx="2.5"
      fill="#f1f7fc"
    />
    <rect
      x="52"
      y="36"
      width="5"
      height="28"
      rx="2.5"
      fill="#f1f7fc"
    />
    <rect
      x="61.5"
      y="44"
      width="5"
      height="12"
      rx="2.5"
      fill="#34d399"
    />
  </svg>
`;

export const store = {
  // undefined = still checking session, null = signed out, object = signed-in user.
  currentUser: undefined,
  currentView: 'all',
  latestData: null,
  overridesData: [],
  playlistsData: [],
  playlistFilterText: '',
  selectedPlaylistId: null,
  selectedPlaylistDetail: null,
  playlistPageOffset: 0,
  historyPageOffset: 0,
  overrideModalInstance: null,
  byokModalInstance: null,
};

export function encodeLastFm(str) {
  return encodeURIComponent(String(str ?? '').trim()).replace(/%20/g, '+');
}

export function buildLastFmTrackUrl(artist, track) {
  if (!artist || !track) return '#';
  return `https://www.last.fm/music/${encodeLastFm(artist)}/_/${encodeLastFm(track)}`;
}

export function buildLastFmArtistUrl(artist) {
  if (!artist) return '#';
  return `https://www.last.fm/music/${encodeLastFm(artist)}`;
}

export function buildLastFmLibraryTrackUrl(username, artist, track) {
  const safeUser = String(username ?? '').trim();
  if (!safeUser || !artist || !track) return null;
  return `https://www.last.fm/user/${encodeURIComponent(safeUser)}/library/music/${encodeLastFm(artist)}/_/${encodeLastFm(track)}`;
}

export function formatDuration(ms) {
  if (!ms || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = String(totalSec % 60).padStart(2, '0');
  return `${min}:${sec}`;
}

export function timeAgo(isoString) {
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

export function escapeHtml(str) {
  if (!str) return '';
  // Escape single quotes too so single-quoted HTML attributes cannot break out.
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}