export const PLAYLIST_PAGE_SIZE = 50;

export const GUY_FAWKES_SVG = `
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
  overrideModalInstance: null,
  byokModalInstance: null,
};

export function encodeLastFm(str) {
  return encodeURIComponent(str.trim()).replace(/%20/g, '+');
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
  if (!username || !artist || !track) return null;
  return `https://www.last.fm/user/${encodeURIComponent(username.trim())}/library/music/${encodeLastFm(artist)}/_/${encodeLastFm(track)}`;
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