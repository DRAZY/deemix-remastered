export type TrackTemplate = 'trackNameTemplate' | 'albumTrackTemplate' | 'playlistTrackTemplate'

/** Words for the made-up track, already translated by the caller. */
export interface ExampleWords { title: string; artist: string; album: string; label: string; genre: string }

/** The made-up track behind the examples in Settings. */
export function exampleTrack(words: ExampleWords, template: TrackTemplate): Record<string, string> {
  const second = `${words.artist} 2`
  const both = `${words.artist}, ${second}`
  return {
    title: words.title, artist: words.artist, artists: both, allartists: both, mainartists: words.artist, featartists: second,
    album: words.album, albumartist: words.artist, tracknumber: '01', tracktotal: '12', discnumber: '1', disctotal: '2',
    genre: words.genre, year: '2024', date: '2024-05-17', bpm: '120', label: words.label,
    isrc: 'USABC2400001', upc: '012345678905', barcode: '012345678905', explicit: 'Explicit', // i18n-exempt
    track_id: '123456789', album_id: '12345678', artist_id: '123456',
    // Only playlist downloads have these; elsewhere the downloader fills in the same blanks.
    playlist_id: template === 'playlistTrackTemplate' ? 'Playlist' : '', // i18n-exempt
    position: template === 'playlistTrackTemplate' ? '001' : '000'
  }
}

/** An empty template falls back to the next one, as in buildOutputPath(). */
export function effectiveTemplate(templates: Record<TrackTemplate, string>, template: TrackTemplate): string {
  const playlist = template === 'playlistTrackTemplate'
  return (playlist && templates.playlistTrackTemplate)
    || (template !== 'trackNameTemplate' && templates.albumTrackTemplate)
    || templates.trackNameTemplate
    || (playlist ? '%position% - %artist% - %title%' : '%tracknumber% - %title%')
}

/**
 * The file name a template produces. Mirrors buildOutputPath() and
 * sanitizeFilename() in electron/services/downloader.ts; the test compares the two.
 */
export function previewFilename(template: string, track: Record<string, string>, quality: string): string {
  const name = template
    .replace(/%([a-z_]+)%/gi, (whole, key: string) => track[key.toLowerCase()] ?? whole)
    .replace(/\s*\(\s*\)/g, '').replace(/\s*\[\s*\]/g, '').replace(/\s*\{\s*\}/g, '')
    .replace(/\.\./g, '')
    .replace(/[/\\<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .substring(0, 200) || 'Unknown' // i18n-exempt
  return name + (/flac/i.test(quality) ? '.flac' : '.mp3')
}

/** Put text at the cursor, replacing any selection. Returns the new value and cursor position. */
export function insertAtCursor(value: string, text: string, start: number | null, end: number | null) {
  const from = Math.min(start ?? value.length, value.length)
  const to = Math.max(from, Math.min(end ?? from, value.length))
  return { value: value.slice(0, from) + text + value.slice(to), cursor: from + text.length }
}
