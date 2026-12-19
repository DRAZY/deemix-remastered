// Playlist export to CSV (#188). Writes the track list only; nothing is
// downloaded. Rows keep the playlist's order and its duplicates.

export const PLAYLIST_CSV_COLUMNS = [
  'position', 'track_id', 'title', 'artist', 'album', 'duration_seconds', 'isrc', 'date_added', 'url'
] as const

// A cell that starts with one of these is read as a formula by Excel and
// similar apps, so text cells get a leading apostrophe (CSV injection).
const FORMULA_START = /^[=+\-@\t\r]/

function cell(value: unknown, isText = false): string {
  let s = value === null || value === undefined ? '' : String(value)
  if (isText && FORMULA_START.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function dateAdded(track: any): string {
  const seconds = Number(track?.time_add)
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : ''
}

function trackUrl(track: any): string {
  if (track?.source === 'qobuz') return track?.qobuzId ? `https://open.qobuz.com/track/${track.qobuzId}` : ''
  if (track?.link) return String(track.link)
  // Personal uploads have negative IDs and no public page.
  return Number(track?.id) > 0 ? `https://www.deezer.com/track/${track.id}` : ''
}

/** Builds the file text: UTF-8 with a BOM so Excel reads accents, CRLF rows. */
export function buildPlaylistCsv(tracks: any[]): string {
  const rows = [PLAYLIST_CSV_COLUMNS.join(',')]
  tracks.forEach((track, i) => {
    rows.push([
      cell(i + 1),
      cell(track?.id),
      cell(track?.title, true),
      cell(track?.artist?.name, true),
      cell(track?.album?.title, true),
      cell(track?.duration),
      cell(track?.isrc, true),
      cell(dateAdded(track)),
      cell(trackUrl(track)),
    ].join(','))
  })
  return '\uFEFF' + rows.join('\r\n') + '\r\n'
}

/** A safe file name from the playlist title. */
export function playlistCsvFileName(title: string | undefined): string {
  const base = String(title ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120)
  return `${base || 'playlist'}.csv`
}

/** Hands the CSV to the browser download path; Electron asks where to save it. */
export function saveCsvFile(tracks: any[], title: string | undefined): void {
  const blob = new Blob([buildPlaylistCsv(tracks)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = playlistCsvFileName(title)
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
