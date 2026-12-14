export const PLAYLIST_PAGE_SIZE = 50;

export const GUY_FAWKES_SVG = `
  <svg class="anon-mask-svg" viewBox="0 0 64 64" width="20" height="20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <!-- Mask Outer Silhouette & Pointed Chin -->
    <path
      d="M32 4.5C20.2 4.5 12.2 12.4 12.2 23.6C12.2 29.4 13.7 34.4 15.6 39.2C17.8 44.8 22.1 51.8 27.6 56.4C29.4 57.9 30.8 59.5 32 59.5C33.2 59.5 34.6 57.9 36.4 56.4C41.9 51.8 46.2 44.8 48.4 39.2C50.3 34.4 51.8 29.4 51.8 23.6C51.8 12.4 43.8 4.5 32 4.5Z"
      fill="currentColor"
      fill-opacity="0.18"
      stroke="currentColor"
      stroke-width="2.4"
      stroke-linejoin="round"
    />

    <!-- Forehead & Cheekbone Contour Shading -->
    <path
      d="M17.2 17.5C21.5 13.8 26.8 12.5 32 12.5C37.2 12.5 42.5 13.8 46.8 17.5"
      stroke="currentColor"
      stroke-width="1.3"
      stroke-opacity="0.45"
      stroke-linecap="round"
    />
    <path
      d="M16.2 31.5C18.5 34.8 21.8 36.6 25.2 37.2M47.8 31.5C45.5 34.8 42.2 36.6 38.8 37.2"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-opacity="0.5"
      stroke-linecap="round"
    />

    <!-- Arched Theatrical Eyebrows -->
    <path
      d="M17.2 22.4C20.2 18.8 25.4 18.6 29.2 21.6"
      stroke="currentColor"
      stroke-width="2.3"
      stroke-linecap="round"
    />
    <path
      d="M46.8 22.4C43.8 18.8 38.6 18.6 34.8 21.6"
      stroke="currentColor"
      stroke-width="2.3"
      stroke-linecap="round"
    />

    <!-- Narrowed Eyes & Rosy Cheek Highlights -->
    <path
      d="M18.4 25.6C21.4 23.8 25.8 24.0 28.6 26.2C25.8 27.9 21.4 27.8 18.4 25.6Z"
      fill="currentColor"
    />
    <path
      d="M45.6 25.6C42.6 23.8 38.2 24.0 35.4 26.2C38.2 27.9 42.6 27.8 45.6 25.6Z"
      fill="currentColor"
    />
    <ellipse cx="21.5" cy="31.2" rx="2.6" ry="1.4" fill="currentColor" fill-opacity="0.22" />
    <ellipse cx="42.5" cy="31.2" rx="2.6" ry="1.4" fill="currentColor" fill-opacity="0.22" />

    <!-- Sculpted Nose Bridge & Nostrils -->
    <path
      d="M32 22.2V34.6M29.4 35.2C30.5 36.1 33.5 36.1 34.6 35.2"
      stroke="currentColor"
      stroke-width="2.0"
      stroke-linecap="round"
      stroke-linejoin="round"
    />

    <!-- Iconic Upturned Handlebar Mustache -->
    <path
      d="M32 38.6C28.8 36.8 23.6 37.2 20.4 39.8C18.8 41.1 17.6 40.4 17.4 38.8C17.2 41.6 19.4 43.2 22.4 42.4C26.2 41.4 29.4 40.3 32 39.6C34.6 40.3 37.8 41.4 41.6 42.4C44.6 43.2 46.8 41.6 46.6 38.8C46.4 40.4 45.2 41.1 43.6 39.8C40.4 37.2 35.2 36.8 32 38.6Z"
      fill="currentColor"
    />

    <!-- Mischievous Smirk -->
    <path
      d="M23.2 44.2C27.6 47.4 36.4 47.4 40.8 44.2"
      stroke="currentColor"
      stroke-width="2.1"
      stroke-linecap="round"
    />

    <!-- Pointed Goatee Beard -->
    <path
      d="M29.4 48.6L32 56.8L34.6 48.6C33.0 49.3 31.0 49.3 29.4 48.6Z"
      fill="currentColor"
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