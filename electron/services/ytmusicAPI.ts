import * as https from 'https'
import { isYouTubeMusicUrl as isYouTubeMusicUrlByHost, urlHasHost } from '../utils/urlHost'

export class YTMusicApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message)
    this.name = 'YTMusicApiError'
  }
}

export interface YTMusicImage {
  url: string
  width?: number
  height?: number
}

export interface YTMusicTrack {
  id: string
  name: string
  rawTitle?: string
  artists: Array<{ id: string; name: string }>
  album: {
    id: string
    name: string
    images: YTMusicImage[]
  }
  duration_ms: number
  external_ids?: {
    isrc?: string
  }
  isVideo?: boolean
}

export interface YTMusicPlaylist {
  id: string
  name: string
  description?: string
  owner: { id: string; display_name: string }
  images: YTMusicImage[]
  public?: boolean
  tracks: {
    items: Array<{ track: YTMusicTrack }>
    total: number
  }
}

export interface YTMusicAlbum {
  id: string
  name: string
  artists: Array<{ id: string; name: string }>
  images: YTMusicImage[]
  release_date?: string
  total_tracks: number
  tracks: {
    items: YTMusicTrack[]
    total: number
  }
}

const INNERTUBE_CLIENT = {
  clientName: 'WEB_REMIX',
  clientVersion: '1.20260101.01.00',
  hl: 'en',
  gl: 'US',
}

function runsText(obj: any): string {
  if (!obj) return ''
  if (typeof obj.simpleText === 'string') return obj.simpleText
  if (Array.isArray(obj.runs)) {
    return obj.runs.map((r: any) => (typeof r?.text === 'string' ? r.text : '')).join('')
  }
  return ''
}

function extractImages(thumbContainer: any): YTMusicImage[] {
  const raw =
    thumbContainer?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    thumbContainer?.croppedSquareThumbnailRenderer?.thumbnail?.thumbnails ||
    thumbContainer?.thumbnail?.thumbnails ||
    thumbContainer?.thumbnails
  if (!Array.isArray(raw)) return []
  return raw
    .filter((t: any) => typeof t?.url === 'string' && t.url.length > 0)
    .slice()
    .reverse()
    .map((t: any) => ({
      url: t.url.startsWith('//') ? `https:${t.url}` : t.url,
      width: typeof t.width === 'number' ? t.width : undefined,
      height: typeof t.height === 'number' ? t.height : undefined,
    }))
}

function parseDurationMs(text: string): number {
  const clean = text.trim()
  if (!/^\d+(:\d{1,2}){1,2}$/.test(clean)) return 0
  const parts = clean.split(':').map(n => parseInt(n, 10))
  if (parts.some(n => Number.isNaN(n))) return 0
  let seconds = 0
  for (const part of parts) {
    seconds = seconds * 60 + part
  }
  return seconds * 1000
}

function getPageType(run: any): string | undefined {
  return run?.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
    ?.browseEndpointContextMusicConfig?.pageType
}

function getBrowseId(run: any): string {
  return run?.navigationEndpoint?.browseEndpoint?.browseId || ''
}

class YTMusicAPI {
  isYouTubeMusicUrl(url: string): boolean {
    return isYouTubeMusicUrlByHost(url)
  }

  parseYTMusicUrl(url: string): { type: 'playlist' | 'album' | 'track'; id: string } | null {
    const trimmed = url.trim()
    if (!trimmed || !this.isYouTubeMusicUrl(trimmed)) return null

    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    let parsed: URL
    try {
      parsed = new URL(withScheme)
    } catch {
      return null
    }

    if (urlHasHost(withScheme, ['youtu.be'])) {
      const m = parsed.pathname.match(/^\/([a-zA-Z0-9_-]{6,})/)
      return m ? { type: 'track', id: m[1] } : null
    }

    const path = parsed.pathname

    const browseAlbum = path.match(/^\/browse\/(MPREb_[a-zA-Z0-9_-]+)/)
    if (browseAlbum) {
      return { type: 'album', id: browseAlbum[1] }
    }

    const browsePlaylist = path.match(/^\/browse\/VL([a-zA-Z0-9_-]+)/)
    if (browsePlaylist) {
      return { type: 'playlist', id: browsePlaylist[1] }
    }

    if (path.startsWith('/playlist')) {
      const list = parsed.searchParams.get('list')?.trim()
      if (!list) return null
      if (list.startsWith('OLAK5uy_')) {
        return { type: 'album', id: list }
      }
      return { type: 'playlist', id: list }
    }

    if (path.startsWith('/watch')) {
      const v = parsed.searchParams.get('v')?.trim()
      if (v) return { type: 'track', id: v }
      const list = parsed.searchParams.get('list')?.trim()
      if (list) {
        return list.startsWith('OLAK5uy_')
          ? { type: 'album', id: list }
          : { type: 'playlist', id: list }
      }
    }

    return null
  }

  private rawRequest(path: string, bodyStr: string): Promise<{ status: number; body: string; retryAfter?: number }> {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: 'music.youtube.com',
          path,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyStr),
            'Origin': 'https://music.youtube.com',
            'Referer': 'https://music.youtube.com/',
            'User-Agent':
              'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
          timeout: 20000,
        },
        res => {
          let data = ''
          res.on('data', chunk => {
            data += chunk
          })
          res.on('end', () => {
            const rawRetry = res.headers['retry-after']
            const parsedRetry = rawRetry ? Number(rawRetry) : NaN
            resolve({
              status: res.statusCode || 0,
              body: data,
              retryAfter: Number.isFinite(parsedRetry) ? parsedRetry : undefined,
            })
          })
        }
      )

      req.on('timeout', () => {
        req.destroy(new Error('YouTube Music request timed out'))
      })
      req.on('error', reject)
      req.write(bodyStr)
      req.end()
    })
  }

  private backoff(attempt: number, retryAfterSec?: number): Promise<void> {
    const ms =
      retryAfterSec != null
        ? Math.min(retryAfterSec * 1000, 10000)
        : Math.min(500 * 2 ** attempt, 4000)
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  private async innertubeRequest<T = any>(
    endpoint: string,
    payload: Record<string, any>,
    extraQuery = '',
    maxRetries = 2
  ): Promise<T> {
    const path = `/youtubei/v1/${endpoint}?prettyPrint=false${extraQuery}`
    const bodyStr = JSON.stringify({
      context: { client: INNERTUBE_CLIENT },
      ...payload,
    })

    let lastErr: Error | null = null

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let res: { status: number; body: string; retryAfter?: number }
      try {
        res = await this.rawRequest(path, bodyStr)
      } catch (e: any) {
        lastErr = new YTMusicApiError(`YouTube Music request failed: ${e.message}`, 0)
        if (attempt < maxRetries) {
          await this.backoff(attempt)
          continue
        }
        throw lastErr
      }

      const { status, body, retryAfter } = res

      if (status === 429 || status >= 500) {
        lastErr = new YTMusicApiError(
          status === 429
            ? 'YouTube Music is rate-limiting requests'
            : `YouTube Music service error (HTTP ${status})`,
          status
        )
        if (attempt < maxRetries) {
          await this.backoff(attempt, retryAfter)
          continue
        }
        throw lastErr
      }

      let parsed: any
      try {
        parsed = JSON.parse(body)
      } catch {
        const snippet = body.trim().slice(0, 120).replace(/\s+/g, ' ')
        throw new YTMusicApiError(
          snippet
            ? `YouTube Music returned a non-JSON response (HTTP ${status}): ${snippet}`
            : `YouTube Music returned an empty response (HTTP ${status})`,
          status
        )
      }

      if (status >= 400) {
        throw new YTMusicApiError(parsed?.error?.message || `HTTP ${status}`, status)
      }

      return parsed as T
    }

    throw lastErr || new YTMusicApiError('YouTube Music request failed', 0)
  }

  private parseListItem(
    rawItem: any,
    fallbackArtist?: { id: string; name: string },
    fallbackAlbum?: { id: string; name: string; images: YTMusicImage[] }
  ): YTMusicTrack | null {
    const item = rawItem?.musicResponsiveListItemRenderer
    if (!item) return null

    const overlayWatch =
      item.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
        ?.playNavigationEndpoint?.watchEndpoint
    const firstColWatch = item.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]
      ?.navigationEndpoint?.watchEndpoint

    const videoId: string | undefined =
      item.playlistItemData?.videoId || overlayWatch?.videoId || firstColWatch?.videoId
    if (!videoId) return null

    const musicVideoType: string | undefined =
      overlayWatch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ||
      firstColWatch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType
    const isVideo = musicVideoType ? musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV' : false

    const flexCols: any[] = Array.isArray(item.flexColumns) ? item.flexColumns : []
    const rawTitle = runsText(flexCols[0]?.musicResponsiveListItemFlexColumnRenderer?.text).trim()
    if (!rawTitle) return null

    const artists: Array<{ id: string; name: string }> = []
    let album: { id: string; name: string; images: YTMusicImage[] } | null = null
    const images = extractImages(item.thumbnail)

    for (let c = 1; c < flexCols.length; c++) {
      const colText = flexCols[c]?.musicResponsiveListItemFlexColumnRenderer?.text
      const runs: any[] = Array.isArray(colText?.runs) ? colText.runs : []
      for (const run of runs) {
        const text = typeof run?.text === 'string' ? run.text.trim() : ''
        if (!text || text === '•' || text === ',' || text === '&') continue
        const pageType = getPageType(run)
        if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || pageType === 'MUSIC_PAGE_TYPE_USER_CHANNEL') {
          if (!artists.some(a => a.name === text)) {
            artists.push({ id: getBrowseId(run), name: text })
          }
        } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' && !album) {
          album = { id: getBrowseId(run), name: text, images }
        }
      }
    }

    // Fallback when runs omit typed browseEndpoints (e.g. UGC videos or album rows)
    if (artists.length === 0) {
      const col1Raw = runsText(flexCols[1]?.musicResponsiveListItemFlexColumnRenderer?.text).trim()
      const candidate = col1Raw.split('•')[0]?.trim() || ''
      if (candidate && !/^\d+(:\d{1,2}){1,2}$/.test(candidate) && !/views|plays/i.test(candidate)) {
        artists.push({ id: '', name: candidate })
      } else if (fallbackArtist?.name) {
        artists.push(fallbackArtist)
      }
    }

    if (!album) {
      album = fallbackAlbum
        ? {
            id: fallbackAlbum.id,
            name: fallbackAlbum.name,
            images: images.length > 0 ? images : fallbackAlbum.images,
          }
        : { id: '', name: '', images }
    }

    const fixedText = runsText(item.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text)
    let duration_ms = parseDurationMs(fixedText)
    if (!duration_ms) {
      // Sometimes duration appears in the last flex column
      for (let c = 1; c < flexCols.length; c++) {
        const txt = runsText(flexCols[c]?.musicResponsiveListItemFlexColumnRenderer?.text)
        for (const seg of txt.split('•')) {
          const d = parseDurationMs(seg)
          if (d > 0) {
            duration_ms = d
            break
          }
        }
        if (duration_ms > 0) break
      }
    }

    return {
      id: videoId,
      name: rawTitle,
      rawTitle,
      artists: artists.length > 0 ? artists : [{ id: '', name: 'Unknown Artist' }],
      album,
      duration_ms,
      isVideo,
    }
  }

  private extractHeader(res: any): {
    name: string
    description: string
    owner: { id: string; display_name: string }
    images: YTMusicImage[]
    artists: Array<{ id: string; name: string }>
    releaseDate?: string
  } {
    const tbr = res?.contents?.twoColumnBrowseResultsRenderer
    const firstTabSection = tbr?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents?.[0]
    const editable =
      firstTabSection?.musicEditablePlaylistDetailHeaderRenderer ||
      res?.header?.musicEditablePlaylistDetailHeaderRenderer

    const hdr =
      editable?.header?.musicResponsiveHeaderRenderer ||
      editable?.header?.musicDetailHeaderRenderer ||
      firstTabSection?.musicResponsiveHeaderRenderer ||
      firstTabSection?.musicDetailHeaderRenderer ||
      res?.header?.musicResponsiveHeaderRenderer ||
      res?.header?.musicDetailHeaderRenderer ||
      {}

    const name = runsText(hdr.title).trim()
    const description = runsText(hdr.description).trim()
    const images = extractImages(hdr.thumbnail)

    const artists: Array<{ id: string; name: string }> = []
    const strapRuns: any[] = Array.isArray(hdr.straplineTextOne?.runs) ? hdr.straplineTextOne.runs : []
    for (const run of strapRuns) {
      const txt = typeof run?.text === 'string' ? run.text.trim() : ''
      if (!txt || txt === '•' || txt === ',' || txt === '&') continue
      const pageType = getPageType(run)
      if (!pageType || pageType === 'MUSIC_PAGE_TYPE_ARTIST' || pageType === 'MUSIC_PAGE_TYPE_USER_CHANNEL') {
        artists.push({ id: getBrowseId(run), name: txt })
      }
    }

    let ownerName = artists[0]?.name || ''
    let ownerId = artists[0]?.id || ''
    let releaseDate: string | undefined

    const subRuns: any[] = Array.isArray(hdr.subtitle?.runs) ? hdr.subtitle.runs : []
    for (const run of subRuns) {
      const txt = typeof run?.text === 'string' ? run.text.trim() : ''
      if (!txt || txt === '•') continue
      if (/^\d{4}$/.test(txt) && !releaseDate) {
        releaseDate = txt
      } else if (
        !ownerName &&
        txt !== 'Playlist' &&
        txt !== 'Album' &&
        txt !== 'Single' &&
        txt !== 'EP' &&
        txt !== 'Chart'
      ) {
        ownerName = txt
        ownerId = getBrowseId(run)
      }
    }

    return {
      name,
      description,
      owner: { id: ownerId, display_name: ownerName || 'YouTube Music' },
      images,
      artists,
      releaseDate,
    }
  }

  private extractShelf(res: any): any | null {
    const tbr = res?.contents?.twoColumnBrowseResultsRenderer
    const secondary: any[] = tbr?.secondaryContents?.sectionListRenderer?.contents || []
    for (const sec of secondary) {
      if (sec?.musicPlaylistShelfRenderer) return sec.musicPlaylistShelfRenderer
      if (sec?.musicShelfRenderer) return sec.musicShelfRenderer
    }
    const primary: any[] = tbr?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || []
    for (const sec of primary) {
      if (sec?.musicPlaylistShelfRenderer) return sec.musicPlaylistShelfRenderer
      if (sec?.musicShelfRenderer) return sec.musicShelfRenderer
    }
    const singleCol: any[] =
      res?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content
        ?.sectionListRenderer?.contents || []
    for (const sec of singleCol) {
      if (sec?.musicPlaylistShelfRenderer) return sec.musicPlaylistShelfRenderer
      if (sec?.musicShelfRenderer) return sec.musicShelfRenderer
    }
    return null
  }

  private extractContinuationToken(container: any, items: any[]): string | null {
    const legacy = container?.continuations?.[0]?.nextContinuationData?.continuation
    if (typeof legacy === 'string' && legacy) return legacy

    for (const it of items) {
      const tok = it?.continuationItemRenderer?.continuationEndpoint?.continuationCommand?.token
      if (typeof tok === 'string' && tok) return tok
    }
    return null
  }

  async getPlaylist(listId: string): Promise<YTMusicPlaylist> {
    const cleanId = listId.replace(/^VL/, '')
    const browseId = `VL${cleanId}`
    const firstPage = await this.innertubeRequest('browse', { browseId })

    const header = this.extractHeader(firstPage)
    const shelf = this.extractShelf(firstPage)
    if (!shelf && !header.name) {
      throw new YTMusicApiError('Playlist not found or is private on YouTube Music', 404)
    }

    const rawItems: any[] = Array.isArray(shelf?.contents) ? [...shelf.contents] : []
    let token = this.extractContinuationToken(shelf, rawItems)
    let page = 0

    while (token && page < 50) {
      page++
      const q = `&ctoken=${encodeURIComponent(token)}&continuation=${encodeURIComponent(token)}&type=next`
      const contRes = await this.innertubeRequest('browse', {}, q)

      const appended =
        contRes?.onResponseReceivedActions?.[0]?.appendContinuationItemsAction?.continuationItems
      const contShelf =
        contRes?.continuationContents?.musicPlaylistShelfContinuation ||
        contRes?.continuationContents?.musicShelfContinuation
      const nextItems: any[] = Array.isArray(appended)
        ? appended
        : Array.isArray(contShelf?.contents)
        ? contShelf.contents
        : []

      if (nextItems.length === 0) break
      rawItems.push(...nextItems)
      token = this.extractContinuationToken(contShelf, nextItems)
    }

    const tracks: Array<{ track: YTMusicTrack }> = []
    for (const raw of rawItems) {
      const track = this.parseListItem(raw)
      if (track) tracks.push({ track })
    }

    return {
      id: cleanId,
      name: header.name || `YouTube Music Playlist (${cleanId})`,
      description: header.description,
      owner: header.owner,
      images: header.images,
      public: true,
      tracks: {
        items: tracks,
        total: tracks.length,
      },
    }
  }

  async getAlbum(id: string): Promise<YTMusicAlbum> {
    let browseId = id

    if (id.startsWith('OLAK5uy_')) {
      try {
        const resolved = await this.innertubeRequest('navigation/resolve_url', {
          url: `https://music.youtube.com/playlist?list=${id}`,
        })
        const resolvedBrowseId = resolved?.endpoint?.browseEndpoint?.browseId
        if (typeof resolvedBrowseId === 'string' && resolvedBrowseId.startsWith('MPREb_')) {
          browseId = resolvedBrowseId
        }
      } catch {
        // Fall back to browsing VL+OLAK5uy_ below
      }
    }

    if (browseId.startsWith('OLAK5uy_')) {
      const pl = await this.getPlaylist(browseId)
      const items = pl.tracks.items.map(i => i.track)
      return {
        id,
        name: pl.name,
        artists: items[0]?.artists || [{ id: '', name: pl.owner.display_name }],
        images: pl.images,
        total_tracks: items.length,
        tracks: {
          items,
          total: items.length,
        },
      }
    }

    const res = await this.innertubeRequest('browse', { browseId })
    const header = this.extractHeader(res)
    const shelf = this.extractShelf(res)
    if (!shelf && !header.name) {
      throw new YTMusicApiError('Album not found on YouTube Music', 404)
    }

    const fallbackArtist = header.artists[0] || { id: '', name: header.owner.display_name }
    const fallbackAlbum = { id: browseId, name: header.name, images: header.images }
    const rawItems: any[] = Array.isArray(shelf?.contents) ? shelf.contents : []
    const items: YTMusicTrack[] = []
    for (const raw of rawItems) {
      const track = this.parseListItem(raw, fallbackArtist, fallbackAlbum)
      if (track) items.push(track)
    }

    return {
      id: browseId,
      name: header.name || `YouTube Music Album (${browseId})`,
      artists: header.artists.length > 0 ? header.artists : [fallbackArtist],
      images: header.images,
      release_date: header.releaseDate,
      total_tracks: items.length,
      tracks: {
        items,
        total: items.length,
      },
    }
  }

  async getTrack(videoId: string): Promise<YTMusicTrack> {
    const res = await this.innertubeRequest('next', { videoId })
    const tabs =
      res?.contents?.singleColumnMusicWatchNextResultsRenderer?.tabbedRenderer
        ?.watchNextTabbedResultsRenderer?.tabs || []
    const queueItems: any[] =
      tabs[0]?.tabRenderer?.content?.musicQueueRenderer?.content?.playlistPanelRenderer?.contents || []

    let renderer: any = null
    for (const entry of queueItems) {
      const candidate =
        entry?.playlistPanelVideoRenderer ||
        entry?.playlistPanelVideoWrapperRenderer?.primaryRenderer?.playlistPanelVideoRenderer
      if (candidate && (!videoId || candidate.videoId === videoId || !renderer)) {
        renderer = candidate
        if (candidate.videoId === videoId) break
      }
    }

    if (!renderer) {
      throw new YTMusicApiError('Track not found on YouTube Music', 404)
    }

    const rawTitle = runsText(renderer.title).trim()
    const images = extractImages(renderer.thumbnail)
    const artists: Array<{ id: string; name: string }> = []
    let album: { id: string; name: string; images: YTMusicImage[] } = { id: '', name: '', images }

    const bylineRuns: any[] = Array.isArray(renderer.longBylineText?.runs)
      ? renderer.longBylineText.runs
      : Array.isArray(renderer.shortBylineText?.runs)
      ? renderer.shortBylineText.runs
      : []

    for (const run of bylineRuns) {
      const text = typeof run?.text === 'string' ? run.text.trim() : ''
      if (!text || text === '•' || text === ',' || text === '&') continue
      const pageType = getPageType(run)
      if (pageType === 'MUSIC_PAGE_TYPE_ARTIST' || pageType === 'MUSIC_PAGE_TYPE_USER_CHANNEL') {
        if (!artists.some(a => a.name === text)) {
          artists.push({ id: getBrowseId(run), name: text })
        }
      } else if (pageType === 'MUSIC_PAGE_TYPE_ALBUM' && !album.name) {
        album = { id: getBrowseId(run), name: text, images }
      }
    }

    if (artists.length === 0) {
      const rawByline = runsText(renderer.shortBylineText || renderer.longBylineText)
      const firstSeg = rawByline.split('•')[0]?.trim()
      if (firstSeg) {
        artists.push({ id: '', name: firstSeg })
      }
    }

    const musicVideoType: string | undefined =
      renderer.navigationEndpoint?.watchEndpoint?.watchEndpointMusicSupportedConfigs
        ?.watchEndpointMusicConfig?.musicVideoType
    const isVideo = musicVideoType ? musicVideoType !== 'MUSIC_VIDEO_TYPE_ATV' : false

    return {
      id: renderer.videoId || videoId,
      name: rawTitle || videoId,
      rawTitle: rawTitle || videoId,
      artists: artists.length > 0 ? artists : [{ id: '', name: 'Unknown Artist' }],
      album,
      duration_ms: parseDurationMs(runsText(renderer.lengthText)),
      isVideo,
    }
  }
}

export const ytmusicAPI = new YTMusicAPI()
