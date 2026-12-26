// Album details from Deezer's public API for single-track downloads (#220).
// Deezer answers a refused request (rate limit, outage) with a normal-looking
// {"error":{...}} body, which used to be read as an album with no details, so
// the RELEASETYPE, LABEL and BARCODE tags were silently left out. A refusal is
// now retried, and a lookup that still fails throws so the caller can skip
// caching it and try again on the next track.

export interface AlbumInfo {
  explicit: boolean
  artist: string
  isCompilation: boolean
  recordType: string
  upc: string
  label: string
}

export type GetJson = (url: string) => Promise<any>

// Deezer's "no data" (800) means the album really is not there; retrying will not help.
const NOT_FOUND = 800

type RetryOpts = { attempts?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> }

// Fetches one public-API album, retrying a refusal with growing pauses (1s, 2s, 4s by default).
export async function getPublicAlbum(albumId: string, getJson: GetJson, opts: RetryOpts = {}): Promise<any> {
  const attempts = opts.attempts ?? 4
  const delayMs = opts.delayMs ?? 1000
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  let lastError: unknown
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(delayMs * 2 ** (i - 1))
    try {
      const data = await getJson(`https://api.deezer.com/album/${albumId}`)
      if (data && typeof data === 'object' && !data.error && data.id !== undefined) return data
      if (data?.error?.code === NOT_FOUND) throw Object.assign(new Error('Album not found'), { final: true })
      lastError = new Error(`Album lookup refused: ${data?.error?.message || 'empty answer'}`)
    } catch (error: any) {
      if (error?.final) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

export async function lookupAlbumInfo(albumId: string, getJson: GetJson, opts: RetryOpts = {}): Promise<AlbumInfo> {
  return toAlbumInfo(await getPublicAlbum(albumId, getJson, opts))
}

export function genresFrom(albumData: any): string[] {
  const list = albumData?.genres?.data
  if (!Array.isArray(list)) return []
  return list.map((g: any) => g?.name).filter((n: any) => typeof n === 'string' && n && n.toLowerCase() !== 'all')
}

function toAlbumInfo(albumData: any): AlbumInfo {
  const status = albumData.explicit_content_lyrics
  return {
    // Status 1 = explicit, 4 = partially explicit
    explicit: status === 1 || status === 4,
    // Album-level artist (e.g. "Various Artists" for compilations)
    artist: albumData.artist?.name || '',
    // Deezer record_type "compile" = compilation/sampler
    isCompilation: albumData.record_type === 'compile',
    // Full record_type (album/single/ep/compile) for the RELEASETYPE tag (#82)
    recordType: typeof albumData.record_type === 'string' ? albumData.record_type : '',
    // UPC and label are missing from the private song.getData, so the BARCODE and LABEL tags rely on this pull (#76)
    upc: typeof albumData.upc === 'string' ? albumData.upc : '',
    label: typeof albumData.label === 'string' ? albumData.label : ''
  }
}
