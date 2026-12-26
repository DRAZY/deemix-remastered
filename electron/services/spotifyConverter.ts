import { SpotifyAlbum, SpotifyPlaylist } from './spotifyAPI'
import { fetchDeezerPublicJson, DeezerQuotaError } from './deezerPublicApi'
import { qobuzAuth } from './qobuzAuth'

/**
 * Minimal track shape shared by Spotify and YouTube Music sources so the
 * converter can resolve both against Deezer and Qobuz without duplicating logic.
 */
export interface ConvertibleTrack {
  id: string
  name: string
  rawTitle?: string
  artists: Array<{ id?: string; name: string }>
  album?: {
    id?: string
    name?: string
    images?: Array<{ url: string; width?: number; height?: number }>
  }
  duration_ms: number
  external_ids?: {
    isrc?: string
  }
  isVideo?: boolean
}

export interface DeezerMatch {
  spotifyTrack: ConvertibleTrack
  deezerTrack: DeezerTrackInfo | null
  matchType: 'isrc' | 'search' | 'none'
  confidence: number // 0-100
}

/** The download services the Link Analyzer can resolve a Spotify link against. */
export type MusicService = 'deezer' | 'qobuz'

/**
 * Service-neutral matched track, normalized from either Deezer or Qobuz so the
 * server and UI can treat both uniformly. The Deezer path keeps its own
 * DeezerMatch/DeezerTrackInfo shape for backward compatibility; this is the
 * shape the multi-service (2.4) path speaks.
 */
export interface ServiceTrackInfo {
  service: MusicService
  id: number | string
  title: string
  artist: { id: number | string; name: string }
  album: { id: number | string; title: string; cover: string }
  duration: number
}

/** Service-neutral match result. Mirrors DeezerMatch but carries the service. */
export interface ServiceMatch {
  spotifyTrack: ConvertibleTrack
  service: MusicService
  track: ServiceTrackInfo | null
  matchType: 'isrc' | 'search' | 'none'
  confidence: number
}

export interface ServiceConversionResult {
  matched: ServiceMatch[]
  unmatched: ConvertibleTrack[]
  matchRate: number
}

/** A service match enriched with how it matched, used by the both-services view. */
export type MatchInfo = ServiceTrackInfo & { matchType: 'isrc' | 'search'; confidence: number }

/** One Spotify track checked against BOTH services (2.4 cross-service matrix). */
export interface BothMatch {
  spotifyTrack: ConvertibleTrack
  deezer: MatchInfo | null
  qobuz: MatchInfo | null
}

export interface BothConversionResult {
  matched: BothMatch[]        // available on at least one service
  unmatched: ConvertibleTrack[]   // found on neither
  summary: { both: number; deezerOnly: number; qobuzOnly: number; neither: number }
  matchRate: number
}

export interface DeezerTrackInfo {
  id: number
  title: string
  artist: { id: number; name: string }
  album: { id: number; title: string; cover_medium: string }
  duration: number
  preview: string
  readable: boolean
}

export interface ConversionResult {
  matched: DeezerMatch[]
  unmatched: ConvertibleTrack[]
  matchRate: number // Percentage of tracks matched
}

const VIDEO_NOISE_RE = /\s*[\[(](?:official\s*(?:music\s*)?(?:video|audio|lyric(?:s)?\s*video|visualizer)|(?:music\s*)?video\s*oficial|(?:clipe|v[ií]deo|[áa]udio)\s*oficial|lyric(?:s)?\s*video|visualizer|m\/?v|hd|4k|hq|full\s*hd|1080p|720p|audio\s*only|official\s*audio)[\])]/gi

class SpotifyConverter {
  private enableFallbackSearch: boolean = true

  setFallbackSearch(enabled: boolean): void {
    this.enableFallbackSearch = enabled
  }

  /**
   * Make a request to the Deezer public API.
   *
   * Routed through the shared hardened helper (retry + jittered backoff + quota
   * detection) instead of a bare https.get. Before this, a transient Deezer
   * blip or a rate-limit during a playlist conversion was swallowed into a null
   * match, so the user saw "0% matched" and concluded Deezer didn't have their
   * music — when the API was actually throttling (#audit). A real rate-limit
   * now throws DeezerQuotaError, which callers re-raise so it surfaces as
   * "Deezer is rate-limiting" rather than a false miss.
   */
  private async deezerRequest<T>(endpoint: string): Promise<T> {
    return fetchDeezerPublicJson<T>(`https://api.deezer.com${endpoint}`, { label: `convert ${endpoint}` })
  }

  /**
   * Normalize a string for comparison
   */
  private normalizeString(str: string): string {
    return str
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Remove accents
      .replace(/[^\w\s]/g, '') // Remove punctuation
      .replace(/\s+/g, ' ')
      .trim()
  }

  /**
   * Calculate similarity between two strings (0-100)
   */
  private calculateSimilarity(str1: string, str2: string): number {
    const s1 = this.normalizeString(str1)
    const s2 = this.normalizeString(str2)

    if (s1 === s2) return 100

    // Check if one contains the other
    if (s1.includes(s2) || s2.includes(s1)) {
      const longer = Math.max(s1.length, s2.length)
      const shorter = Math.min(s1.length, s2.length)
      return Math.round((shorter / longer) * 90)
    }

    // Simple word overlap calculation
    const words1 = new Set(s1.split(' '))
    const words2 = new Set(s2.split(' '))
    const intersection = [...words1].filter(w => words2.has(w))
    const union = new Set([...words1, ...words2])

    return Math.round((intersection.length / union.size) * 80)
  }

  /**
   * Clean YouTube/video metadata noise while preserving musical edition markers
   * like (Live), (En Vivo), (Remix), (Acoustic), (Radio Edit).
   */
  private sanitizeTrackQuery(track: ConvertibleTrack): {
    artistName: string
    trackName: string
    featStripped: string
    alternate: { artist: string; title: string } | null
  } {
    const rawArtist = (track.artists?.[0]?.name || '').trim()
    const artistName = rawArtist.replace(/\s*-\s*topic$/i, '').trim()

    let trackName = (track.name || '')
      .replace(VIDEO_NOISE_RE, '')
      .replace(/\s+/g, ' ')
      .trim()

    if (artistName) {
      const prefixMatch = trackName.match(/^(.+?)\s+[-–—]\s+(.+)$/)
      if (prefixMatch && this.normalizeString(prefixMatch[1]) === this.normalizeString(artistName)) {
        trackName = prefixMatch[2].trim()
      }
    }

    let alternate: { artist: string; title: string } | null = null
    const splitMatch = trackName.match(/^(.+?)\s+[-–—]\s+(.+)$/)
    if (splitMatch) {
      const left = splitMatch[1].trim()
      const right = splitMatch[2].trim()
      const normArtist = this.normalizeString(artistName)
      const normTitle = this.normalizeString(trackName)
      if (left && right && (!normArtist || !normTitle.includes(normArtist))) {
        alternate = { artist: left, title: right }
      }
    }

    const featStripped = trackName
      .replace(/\s*[\[(](?:feat\.?|ft\.?|featuring)\s+[^\])]+[\])]/gi, '')
      .replace(/\s+(?:feat\.?|ft\.?|featuring)\s+.+$/i, '')
      .trim()

    return { artistName, trackName, featStripped, alternate }
  }

  /**
   * Try to find a Deezer track by ISRC
   */
  async matchByIsrc(isrc: string): Promise<DeezerTrackInfo | null> {
    try {
      const result = await this.deezerRequest<DeezerTrackInfo>(`/track/isrc:${isrc}`)
      if (result && result.id) {
        return result
      }
    } catch (error) {
      // A genuine "ISRC not found" is just a miss → null. But a rate-limit is
      // NOT a miss — re-raise it so the conversion reports "Deezer throttling"
      // instead of silently marking every track unmatched.
      if (error instanceof DeezerQuotaError) throw error
    }
    return null
  }

  private async searchDeezerBest(
    artistName: string,
    trackName: string,
    sourceTrack: ConvertibleTrack
  ): Promise<{ track: DeezerTrackInfo; confidence: number } | null> {
    const query = artistName
      ? encodeURIComponent(`artist:"${artistName}" track:"${trackName}"`)
      : encodeURIComponent(trackName)
    const result = await this.deezerRequest<{ data: DeezerTrackInfo[] }>(`/search?q=${query}&limit=10`)

    if (!result.data || result.data.length === 0) {
      const simpleQuery = encodeURIComponent(`${artistName} ${trackName}`.trim())
      const simpleResult = await this.deezerRequest<{ data: DeezerTrackInfo[] }>(`/search?q=${simpleQuery}&limit=10`)
      if (!simpleResult.data || simpleResult.data.length === 0) {
        return null
      }
      result.data = simpleResult.data
    }

    let bestMatch: { track: DeezerTrackInfo; confidence: number } | null = null
    const sourceAlbum = sourceTrack.album?.name || ''

    for (const deezerTrack of result.data) {
      const titleSim = this.calculateSimilarity(trackName, deezerTrack.title)
      const artistSim = artistName
        ? this.calculateSimilarity(artistName, deezerTrack.artist.name)
        : 80

      let confidence = Math.round(titleSim * 0.6 + artistSim * 0.4)

      if (sourceTrack.duration_ms > 0 && deezerTrack.duration > 0) {
        const durationDiff = Math.abs((sourceTrack.duration_ms / 1000) - deezerTrack.duration)
        if (durationDiff <= 5) {
          confidence = Math.min(confidence + 10, 100)
        }
      }

      if (sourceAlbum && deezerTrack.album?.title) {
        if (this.calculateSimilarity(sourceAlbum, deezerTrack.album.title) >= 80) {
          confidence = Math.min(confidence + 5, 100)
        }
      }

      if (!bestMatch || confidence > bestMatch.confidence) {
        bestMatch = { track: deezerTrack, confidence }
      }
    }

    return bestMatch && bestMatch.confidence >= 60 ? bestMatch : null
  }

  /**
   * Try to find a Deezer track by searching
   */
  async matchBySearch(spotifyTrack: ConvertibleTrack): Promise<{ track: DeezerTrackInfo; confidence: number } | null> {
    try {
      const sanitized = this.sanitizeTrackQuery(spotifyTrack)

      const primary = await this.searchDeezerBest(sanitized.artistName, sanitized.trackName, spotifyTrack)
      if (primary) return primary

      if (sanitized.alternate) {
        const alt = await this.searchDeezerBest(sanitized.alternate.artist, sanitized.alternate.title, spotifyTrack)
        if (alt) return alt
      }

      if (sanitized.featStripped && sanitized.featStripped !== sanitized.trackName) {
        const noFeat = await this.searchDeezerBest(sanitized.artistName, sanitized.featStripped, spotifyTrack)
        if (noFeat) return noFeat
      }
    } catch (error: any) {
      // Rate-limit re-raised (real miss stays null) — see matchByIsrc.
      if (error instanceof DeezerQuotaError) throw error
      console.error('[SpotifyConverter] Search failed:', error.message)
    }

    return null
  }

  /**
   * Convert a single track to Deezer
   */
  async convertTrack(spotifyTrack: ConvertibleTrack): Promise<DeezerMatch> {
    // Try ISRC first (most accurate)
    if (spotifyTrack.external_ids?.isrc) {
      const deezerTrack = await this.matchByIsrc(spotifyTrack.external_ids.isrc)
      if (deezerTrack) {
        return {
          spotifyTrack,
          deezerTrack,
          matchType: 'isrc',
          confidence: 100
        }
      }
    }

    // Fallback to search if enabled
    if (this.enableFallbackSearch) {
      const searchResult = await this.matchBySearch(spotifyTrack)
      if (searchResult) {
        return {
          spotifyTrack,
          deezerTrack: searchResult.track,
          matchType: 'search',
          confidence: searchResult.confidence
        }
      }
    }

    // No match found
    return {
      spotifyTrack,
      deezerTrack: null,
      matchType: 'none',
      confidence: 0
    }
  }

  /**
   * Convert a Spotify playlist to Deezer tracks
   */
  async convertPlaylist(playlist: SpotifyPlaylist, onProgress?: (current: number, total: number) => void): Promise<ConversionResult> {
    const tracks = playlist.tracks.items
      .map(item => item.track)
      .filter(track => track && track.id) // Filter out null/deleted tracks

    return this.convertTracks(tracks, onProgress)
  }

  /**
   * Convert a Spotify album to Deezer tracks
   */
  async convertAlbum(album: SpotifyAlbum, onProgress?: (current: number, total: number) => void): Promise<ConversionResult> {
    // Album tracks may not have full info, fetch each track if needed
    const tracks = album.tracks.items
      .filter(track => track && track.id)

    return this.convertTracks(tracks, onProgress)
  }

  /**
   * Convert an array of tracks
   */
  async convertTracks(tracks: ConvertibleTrack[], onProgress?: (current: number, total: number) => void): Promise<ConversionResult> {
    const matched: DeezerMatch[] = []
    const unmatched: ConvertibleTrack[] = []

    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i]

      // Rate limiting: wait 100ms between requests to avoid hitting Deezer limits
      if (i > 0) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }

      const result = await this.convertTrack(track)

      if (result.deezerTrack) {
        matched.push(result)
      } else {
        unmatched.push(track)
      }

      if (onProgress) {
        onProgress(i + 1, tracks.length)
      }
    }

    const matchRate = tracks.length > 0
      ? Math.round((matched.length / tracks.length) * 100)
      : 0

    return { matched, unmatched, matchRate }
  }

  // ==================== Qobuz matching (service-neutral) ====================
  //
  // Qobuz has no ISRC lookup endpoint the way Deezer does (/track/isrc:XXX). So
  // the Qobuz path searches by artist + title, then CONFIRMS the hit by matching
  // the candidate's own isrc field against Spotify's. That preserves ISRC-grade
  // accuracy without a dedicated endpoint; it just costs one search call per
  // track instead of a direct lookup. Falls back to fuzzy scoring like Deezer.

  /** Normalize a raw Qobuz track object into the service-neutral shape. */
  private normalizeQobuzTrack(t: any): ServiceTrackInfo {
    const img = t.album?.image || {}
    return {
      service: 'qobuz',
      id: t.id,
      title: t.title || '',
      artist: {
        id: t.performer?.id ?? t.album?.artist?.id ?? 0,
        name: t.performer?.name || t.album?.artist?.name || 'Unknown Artist'
      },
      album: {
        id: t.album?.id ?? 0,
        title: t.album?.title || '',
        cover: img.large || img.small || img.thumbnail || ''
      },
      duration: t.duration || 0
    }
  }

  /** Run a Qobuz catalog search and return the raw track items (may be empty). */
  private async qobuzSearchTracks(query: string, limit = 15): Promise<any[]> {
    const results = await qobuzAuth.search(query, limit)
    const items = results?.tracks?.items
    return Array.isArray(items) ? items : []
  }

  /**
   * Find a Qobuz track by ISRC. No direct endpoint exists, so we search by
   * artist + title and confirm on the isrc field. Returns null on a clean miss.
   */
  async matchQobuzByIsrc(isrc: string, spotifyTrack: ConvertibleTrack): Promise<ServiceTrackInfo | null> {
    const artistName = spotifyTrack.artists[0]?.name || ''
    const items = await this.qobuzSearchTracks(`${artistName} ${spotifyTrack.name}`.trim(), 20)
    const target = isrc.toUpperCase()
    const hit = items.find(t => String(t.isrc || '').toUpperCase() === target)
    return hit ? this.normalizeQobuzTrack(hit) : null
  }

  private async searchQobuzBest(
    artistName: string,
    trackName: string,
    sourceTrack: ConvertibleTrack
  ): Promise<{ track: ServiceTrackInfo; confidence: number } | null> {
    const items = await this.qobuzSearchTracks(`${artistName} ${trackName}`.trim(), 15)
    if (items.length === 0) return null

    const sourceAlbum = sourceTrack.album?.name || ''
    let bestMatch: { track: ServiceTrackInfo; confidence: number } | null = null
    for (const t of items) {
      const performerName = t.performer?.name || t.album?.artist?.name || ''
      const titleSim = this.calculateSimilarity(trackName, t.title || '')
      const artistSim = artistName
        ? this.calculateSimilarity(artistName, performerName)
        : 80
      let confidence = Math.round(titleSim * 0.6 + artistSim * 0.4)

      if (sourceTrack.duration_ms > 0 && (t.duration || 0) > 0) {
        const durationDiff = Math.abs((sourceTrack.duration_ms / 1000) - (t.duration || 0))
        if (durationDiff <= 5) {
          confidence = Math.min(confidence + 10, 100)
        }
      }

      if (sourceAlbum && t.album?.title) {
        if (this.calculateSimilarity(sourceAlbum, t.album.title) >= 80) {
          confidence = Math.min(confidence + 5, 100)
        }
      }

      if (!bestMatch || confidence > bestMatch.confidence) {
        bestMatch = { track: this.normalizeQobuzTrack(t), confidence }
      }
    }

    return bestMatch && bestMatch.confidence >= 60 ? bestMatch : null
  }

  /** Find the best fuzzy Qobuz match for a track (title/artist/duration). */
  async matchQobuzBySearch(spotifyTrack: ConvertibleTrack): Promise<{ track: ServiceTrackInfo; confidence: number } | null> {
    const sanitized = this.sanitizeTrackQuery(spotifyTrack)

    const primary = await this.searchQobuzBest(sanitized.artistName, sanitized.trackName, spotifyTrack)
    if (primary) return primary

    if (sanitized.alternate) {
      const alt = await this.searchQobuzBest(sanitized.alternate.artist, sanitized.alternate.title, spotifyTrack)
      if (alt) return alt
    }

    if (sanitized.featStripped && sanitized.featStripped !== sanitized.trackName) {
      const noFeat = await this.searchQobuzBest(sanitized.artistName, sanitized.featStripped, spotifyTrack)
      if (noFeat) return noFeat
    }

    return null
  }

  /** Convert a single track to a Qobuz match (ISRC first, then search). */
  async convertTrackToQobuz(spotifyTrack: ConvertibleTrack): Promise<ServiceMatch> {
    if (spotifyTrack.external_ids?.isrc) {
      const isrcTrack = await this.matchQobuzByIsrc(spotifyTrack.external_ids.isrc, spotifyTrack)
      if (isrcTrack) {
        return { spotifyTrack, service: 'qobuz', track: isrcTrack, matchType: 'isrc', confidence: 100 }
      }
    }

    if (this.enableFallbackSearch) {
      const searchResult = await this.matchQobuzBySearch(spotifyTrack)
      if (searchResult) {
        return { spotifyTrack, service: 'qobuz', track: searchResult.track, matchType: 'search', confidence: searchResult.confidence }
      }
    }

    return { spotifyTrack, service: 'qobuz', track: null, matchType: 'none', confidence: 0 }
  }

  /**
   * Convert an array of tracks to Qobuz matches. A single track's search
   * failure is logged and counted as unmatched rather than aborting the whole
   * playlist, mirroring how the Deezer path tolerates individual misses.
   */
  async convertTracksToQobuz(tracks: ConvertibleTrack[], onProgress?: (current: number, total: number) => void): Promise<ServiceConversionResult> {
    const matched: ServiceMatch[] = []
    const unmatched: ConvertibleTrack[] = []

    for (let i = 0; i < tracks.length; i++) {
      // Rate limiting: space out Qobuz search calls to stay under its limits.
      if (i > 0) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }

      try {
        const result = await this.convertTrackToQobuz(tracks[i])
        if (result.track) matched.push(result)
        else unmatched.push(tracks[i])
      } catch (error: any) {
        console.error('[SpotifyConverter] Qobuz match failed for track:', tracks[i]?.name, error?.message)
        unmatched.push(tracks[i])
      }

      if (onProgress) {
        onProgress(i + 1, tracks.length)
      }
    }

    const matchRate = tracks.length > 0
      ? Math.round((matched.length / tracks.length) * 100)
      : 0

    return { matched, unmatched, matchRate }
  }

  // ==================== Cross-service matching (both) ====================

  /** Normalize a raw Deezer track into the service-neutral shape. */
  private normalizeDeezerTrack(d: DeezerTrackInfo): ServiceTrackInfo {
    return {
      service: 'deezer',
      id: d.id,
      title: d.title,
      artist: d.artist || { id: 0, name: 'Unknown Artist' },
      album: { id: d.album?.id || 0, title: d.album?.title || '', cover: d.album?.cover_medium || '' },
      duration: d.duration || 0
    }
  }

  /** Check a single track against BOTH Deezer and Qobuz. */
  async convertTrackBoth(spotifyTrack: ConvertibleTrack): Promise<BothMatch> {
    // Deezer first. A Deezer rate-limit (DeezerQuotaError) still propagates so the
    // caller can surface it as a 503 — the loud, correct behavior.
    const dz = await this.convertTrack(spotifyTrack)

    // Qobuz is isolated: a Qobuz-side failure (expired session, network blip,
    // throttle) must NOT discard the Deezer match we already have. Degrade to
    // qobuz: null ("Deezer only") instead of losing the track entirely — the
    // asymmetry the review flagged, where a mid-playlist Qobuz token expiry
    // silently collapsed the whole matrix to "unavailable on both".
    let qb: ServiceMatch | null = null
    try {
      qb = await this.convertTrackToQobuz(spotifyTrack)
    } catch (error) {
      console.error('[SpotifyConverter] Qobuz lookup failed in both-mode (keeping Deezer):', spotifyTrack?.name, (error as any)?.message)
      qb = null
    }

    return {
      spotifyTrack,
      deezer: dz.deezerTrack && dz.matchType !== 'none'
        ? { ...this.normalizeDeezerTrack(dz.deezerTrack), matchType: dz.matchType, confidence: dz.confidence }
        : null,
      qobuz: qb && qb.track && qb.matchType !== 'none'
        ? { ...qb.track, matchType: qb.matchType, confidence: qb.confidence }
        : null
    }
  }

  /**
   * Check every track against both services and tally where each lives.
   * This doubles the per-track API work, so calls are spaced (150ms) to stay
   * clear of both services' rate limits on long playlists. A Deezer rate-limit
   * still propagates (DeezerQuotaError) so the caller can report it; any other
   * single-track failure is counted as "neither" rather than aborting the run.
   */
  async convertTracksBoth(tracks: ConvertibleTrack[], onProgress?: (current: number, total: number) => void): Promise<BothConversionResult> {
    const matched: BothMatch[] = []
    const unmatched: ConvertibleTrack[] = []
    let both = 0, deezerOnly = 0, qobuzOnly = 0, neither = 0

    for (let i = 0; i < tracks.length; i++) {
      if (i > 0) {
        await new Promise(resolve => setTimeout(resolve, 150))
      }

      let m: BothMatch
      try {
        m = await this.convertTrackBoth(tracks[i])
      } catch (error) {
        if (error instanceof DeezerQuotaError) throw error
        console.error('[SpotifyConverter] Both-match failed for track:', tracks[i]?.name, (error as any)?.message)
        unmatched.push(tracks[i])
        neither++
        if (onProgress) onProgress(i + 1, tracks.length)
        continue
      }

      const hasD = !!m.deezer, hasQ = !!m.qobuz
      if (hasD && hasQ) both++
      else if (hasD) deezerOnly++
      else if (hasQ) qobuzOnly++
      else neither++

      if (hasD || hasQ) matched.push(m)
      else unmatched.push(tracks[i])

      if (onProgress) onProgress(i + 1, tracks.length)
    }

    const matchRate = tracks.length > 0
      ? Math.round((matched.length / tracks.length) * 100)
      : 0

    return { matched, unmatched, summary: { both, deezerOnly, qobuzOnly, neither }, matchRate }
  }

  /**
   * Try to find a Deezer album matching a Spotify album
   */
  async matchAlbum(album: SpotifyAlbum): Promise<{ id: number; title: string; cover: string } | null> {
    try {
      const artistName = album.artists[0]?.name || ''
      const albumName = album.name

      const query = encodeURIComponent(`artist:"${artistName}" album:"${albumName}"`)
      const result = await this.deezerRequest<{ data: Array<{ id: number; title: string; cover_medium: string; artist: { name: string } }> }>(
        `/search/album?q=${query}&limit=5`
      )

      if (result.data && result.data.length > 0) {
        // Find best match
        for (const deezerAlbum of result.data) {
          const titleSim = this.calculateSimilarity(albumName, deezerAlbum.title)
          const artistSim = this.calculateSimilarity(artistName, deezerAlbum.artist.name)

          if (titleSim >= 80 && artistSim >= 70) {
            return {
              id: deezerAlbum.id,
              title: deezerAlbum.title,
              cover: deezerAlbum.cover_medium
            }
          }
        }
      }
    } catch (error) {
      // Rate-limit re-raised (real miss stays null) — see matchByIsrc.
      if (error instanceof DeezerQuotaError) throw error
      console.error('[SpotifyConverter] Album search failed:', error)
    }

    return null
  }
}

export const spotifyConverter = new SpotifyConverter()
