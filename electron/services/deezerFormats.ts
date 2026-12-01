/**
 * Which formats to ask Deezer's Media API for, best first.
 *
 * Since October 2026 Deezer HiFi includes hi-res FLAC (up to 24-bit/192 kHz) as a separate format, `FLAC_24`,
 * with its own size field in song.getData (`FILESIZE_FLAC_24`). A plain `FLAC` request only ever returns the
 * CD-quality (16-bit/44.1 kHz) file, so FLAC_24 has to be asked for by name. get_url serves the first format in
 * the list the track has.
 *
 * FLAC_24 is only requested when the track reports a hi-res size, so tracks without a hi-res master send the
 * same request as before.
 */

export type DeezerQuality = 'MP3_128' | 'MP3_320' | 'FLAC'

export interface DeezerFileSizes {
  FILESIZE_FLAC_24?: string | number
  FILESIZE_FLAC?: string | number
  FILESIZE_MP3_320?: string | number
}

function has(size: string | number | undefined): boolean {
  return Number.parseInt(String(size ?? 0), 10) > 0
}

/** True when this track has a hi-res (24-bit) FLAC on Deezer. */
export function hasHiRes(info: DeezerFileSizes): boolean {
  return has(info.FILESIZE_FLAC_24)
}

/**
 * The format list for one track. With fallback off, a track that has none of the requested tier throws
 * `PreferredBitrateNotFound`; a hi-res-only track counts as having FLAC.
 */
export function deezerFormatChain(quality: DeezerQuality, bitrateFallback: boolean, info: DeezerFileSizes): string[] {
  if (quality === 'FLAC') {
    const flac = [...(hasHiRes(info) ? ['FLAC_24'] : []), ...(has(info.FILESIZE_FLAC) ? ['FLAC'] : [])]
    if (bitrateFallback) return [...(hasHiRes(info) ? ['FLAC_24'] : []), 'FLAC', 'MP3_320', 'MP3_128']
    if (flac.length === 0) throw new Error('PreferredBitrateNotFound: FLAC not available')
    return flac
  }
  if (quality === 'MP3_320') {
    if (bitrateFallback) return ['MP3_320', 'MP3_128']
    if (!has(info.FILESIZE_MP3_320)) throw new Error('PreferredBitrateNotFound: MP3_320 not available')
    return ['MP3_320']
  }
  return ['MP3_128']
}

/** The rest of the pipeline (extension, decryption, tagger) treats any FLAC the same. */
export function normalizeDeezerFormat(format: string): string {
  return format === 'FLAC_24' ? 'FLAC' : format
}
