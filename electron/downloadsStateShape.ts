// Shape checks for downloads-state.json (the queue and download history).
// A snapshot whose lists were not arrays used to be saved with them replaced by [], silently erasing the user's
// download history. Now such a snapshot is refused, and a file on disk with that shape is set aside rather than
// read as empty and overwritten.

export interface DownloadsState { downloads: unknown[]; downloadHistory: unknown[] }

/** The JSON to save, or null if the snapshot is not two arrays. */
export function downloadsStatePayload(state: unknown): string | null {
  const s = state as Partial<DownloadsState> | null
  if (!s || typeof s !== 'object' || !Array.isArray(s.downloads) || !Array.isArray(s.downloadHistory)) return null
  return JSON.stringify({ downloads: s.downloads, downloadHistory: s.downloadHistory })
}

/** 'ok' with the state, or 'malformed' when the file parses but isn't two arrays. */
export function readDownloadsState(raw: string): { status: 'ok'; state: DownloadsState } | { status: 'malformed' } {
  let data: any
  try { data = JSON.parse(raw) } catch { return { status: 'malformed' } }
  if (!data || typeof data !== 'object' || !Array.isArray(data.downloads) || !Array.isArray(data.downloadHistory)) {
    return { status: 'malformed' }
  }
  return { status: 'ok', state: { downloads: data.downloads, downloadHistory: data.downloadHistory } }
}
