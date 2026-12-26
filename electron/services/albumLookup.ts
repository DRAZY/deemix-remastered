// Album details from Deezer's public API for single-track downloads (#220).
// The fetch goes through the shared paced, quota-aware client (deezerPublicApi.ts), which retries a refused
// request. Before, this lookup used a raw https.get: Deezer's refusal body ({"error":{...}} with HTTP 200) was
// read as an album with no details, so the RELEASETYPE, LABEL, BARCODE and GENRE tags were silently left out.
// An answer without an album now throws, so the caller can skip caching it and ask again on the next track.

export interface AlbumInfo {
  explicit: boolean
  artist: string
  isCompilation: boolean
  recordType: string
  upc: string
  label: string
}

export type GetJson = (url: string) => Promise<any>

export async function getPublicAlbum(albumId: string, getJson: GetJson): Promise<any> {
  const data = await getJson(`https://api.deezer.com/album/${albumId}`)
  if (!data || typeof data !== 'object' || data.error || data.id === undefined) {
    throw new Error(`Album lookup returned no album: ${data?.error?.message || 'empty answer'}`)
  }
  return data
}

export async function lookupAlbumInfo(albumId: string, getJson: GetJson): Promise<AlbumInfo> {
  return toAlbumInfo(await getPublicAlbum(albumId, getJson))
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
