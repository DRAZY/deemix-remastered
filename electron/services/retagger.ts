// Retagger — rewrite metadata-only on existing local files using the PUBLIC Deezer API.
//
// Design (see MEMORY/WORK/deemix-v1.9.0-retag/ISA.md):
//  - Identity: read each file's ISRC via music-metadata (MP3 + FLAC), then look the
//    track up on the public API (no ARL): GET /track/isrc:{isrc} -> GET /album/{id}.
//  - Write: MERGE, never replace. The download writers in downloader.ts rebuild the
//    whole tag block (fine for a fresh file); reusing them on an existing file would
//    clobber the user's other tags + embedded artwork. So this module has its own
//    merge-safe writers: MP3 = read-all -> mutate targeted frames -> write-all;
//    FLAC = parse blocks, overlay only selected Vorbis comments, preserve PICTURE +
//    audio bytes verbatim.
//  - Only NON-EMPTY resolved values overwrite; an empty lookup never deletes an
//    existing tag. Files with no ISRC are reported, never guessed.

import * as fs from 'fs'
import { execFile } from 'child_process'
import { joinChunks } from './deezerPublicApi'
import { normalizeAlbumBarcode } from './albumBarcode'
import * as path from 'path'
import * as https from 'https'
import { qobuzAuth } from './qobuzAuth'
import { deezerAuth } from './deezerAuth'

const NodeID3 = require('node-id3')

const str = (v: any) => (v === null || v === undefined ? '' : String(v))

export type AudioFormat = 'mp3' | 'flac'
export type MatchStatus = 'matched' | 'no-isrc' | 'unsupported' | 'unreadable'

export interface ScannedFile {
  path: string
  name: string
  format: AudioFormat | null
  isrc: string | null
  album: string        // existing ALBUM tag — anchors album-aware resolution
  albumArtist: string  // existing album-artist/artist tag
  status: MatchStatus
}

// The retaggable fields (subset of the app's tag settings that the public API
// can actually source). Mirrors the keys used in metadataSettings.tags.
export interface RetagFields {
  title?: boolean
  artist?: boolean
  album?: boolean
  albumArtist?: boolean
  trackNumber?: boolean
  trackTotal?: boolean
  discNumber?: boolean
  isrc?: boolean
  year?: boolean
  date?: boolean
  bpm?: boolean
  genre?: boolean
  trackLength?: boolean
  explicitLyrics?: boolean
  albumBarcode?: boolean // UPC
  albumLabel?: boolean
  copyright?: boolean    // TCOP / COPYRIGHT. Needs a Deezer login — see resolveCopyright.
  releaseType?: boolean  // RELEASETYPE (album/single/EP/compilation) — #82 retag backfill
  replayGain?: boolean   // REPLAYGAIN_TRACK_GAIN from Deezer's per-track gain. Default OFF.
}

// Normalized metadata resolved from the public Deezer endpoints (or supplied
// directly by the download flow, which already holds authoritative track/album
// data — see applyMergeFromMeta).
export interface ResolvedMeta {
  title: string
  artist: string
  album: string
  albumArtist: string
  trackNumber: string
  trackTotal: string
  discNumber: string
  isrc: string
  upc: string
  label: string
  copyright: string  // '' when unobtainable — the public API does not carry it (#139)
  year: string
  date: string
  bpm: string
  genre: string      // joined with "; " — split into multiple Vorbis GENRE comments for FLAC
  duration: string   // seconds (track length); written as TLEN ms (MP3) / LENGTH s (FLAC)
  explicit: boolean
  recordType: string // Deezer record_type (album/single/ep/compile) → RELEASETYPE tag (#82)
  gain: string       // Deezer per-track gain value (e.g. "-6.3") → REPLAYGAIN_TRACK_GAIN. '' when absent.
  source?: 'deezer' | 'qobuz'  // which catalog resolved this metadata (#108)
}

export interface TagChange {
  field: string
  // Set when the change is to a second tag that carries the same field (e.g. TOTALTRACKS beside TRACKTOTAL).
  tag?: string
  from: string | null
  to: string
}

export interface RetagResult {
  path: string
  status: 'updated' | 'skipped' | 'failed' | 'preview'
  changes: TagChange[]
  // Which catalog sourced the new tags — 'qobuz' when the Deezer lookup missed
  // and the Qobuz fallback matched (#108). Disclosed in the Retag UI.
  source?: 'deezer' | 'qobuz'
  // Selected fields Deezer had no value for (e.g. an album with no genre).
  // Lets the UI say "not available on Deezer" instead of silently skipping.
  unavailable?: string[]
  // Selected fields that already matched Deezer (shown as "✓ already correct").
  unchanged?: string[]
  // Fill-only mode: release tags left alone because the file already had a different value, and release tags
  // the file lacks that were not filled, each with why (the album tag, a barcode, or an impossible number).
  kept?: string[]
  withheld?: Array<{ field: string; why: 'album' | 'barcode' | 'number' }>
  reason?: string
  error?: string
  // A stable code when the write was refused (the file was left untouched); `error` says why in words.
  refusal?: string
}

// --- HTTP helper (public Deezer API, no auth) -----------------------------

function getJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: 15000 }, (res) => {
      // Collect the raw bytes and decode once: adding chunks as strings broke any character split between two
      // chunks, so non-Latin titles came back garbled.
      const chunks: Array<Buffer | string> = []
      res.on('data', (c: Buffer | string) => chunks.push(c))
      res.on('end', () => {
        try { resolve(JSON.parse(joinChunks(chunks))) } catch { resolve({}) }
      })
    })
    req.on('timeout', () => req.destroy(new Error('Deezer API request timed out')))
    req.on('error', reject)
  })
}

// --- Identity (read ISRC) -------------------------------------------------

function formatOf(filePath: string): AudioFormat | null {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.mp3') return 'mp3'
  if (ext === '.flac') return 'flac'
  return null
}

/** Read the identity tags we need for matching (ISRC + existing album/artist). */
export async function readTags(filePath: string): Promise<{ isrc: string | null; album: string; albumArtist: string; barcode?: string }> {
  try {
    // music-metadata is ESM-only; dynamic import keeps us compatible with the
    // CommonJS main process (same pattern as `await import('https')`).
    const mm: any = await import('music-metadata')
    const meta = await mm.parseFile(filePath, { duration: false, skipCovers: true })
    const c = meta?.common || {}
    let isrc: string | null = null
    if (Array.isArray(c.isrc) && c.isrc.length > 0) isrc = String(c.isrc[0]).trim() || null
    else if (typeof c.isrc === 'string' && c.isrc.trim()) isrc = c.isrc.trim()
    const candidates: unknown[] = [c.barcode]
    for (const tags of Object.values(meta?.native || {}) as Array<Array<{ id: string; value: unknown }>>) {
      for (const tag of tags) {
        if (/^(?:TXXX:)?(?:BARCODE|UPC|EAN)$/i.test(tag.id)) candidates.push(tag.value)
      }
    }
    const barcodes = candidates.filter(v => v != null && String(v).trim() !== '').map(normalizeAlbumBarcode)
    // Conflicting barcode tags should not authorize an album-specific skip.
    const barcode = barcodes.length && barcodes.every(v => v && v === barcodes[0]) ? barcodes[0] : undefined
    return { isrc, album: str(c.album), albumArtist: str(c.albumartist || c.artist), barcode }
  } catch {
    return { isrc: null, album: '', albumArtist: '' }
  }
}

/** Read just the file's ISRC. */
export async function readIsrc(filePath: string): Promise<string | null> {
  return (await readTags(filePath)).isrc
}

// --- Resolve (public API lookup) ------------------------------------------

// Cache full album objects by id — an album folder resolves the same album 20+
// times, so this collapses it to one fetch.
const albumByIdCache = new Map<string, Promise<any>>()
function getAlbum(albumId: string | number): Promise<any> {
  const key = String(albumId)
  let p = albumByIdCache.get(key)
  if (!p) {
    p = getJson(`https://api.deezer.com/album/${key}`).then(a => (a && !a.error ? a : {})).catch(() => ({}))
    albumByIdCache.set(key, p)
    p.finally(() => setTimeout(() => albumByIdCache.delete(key), 120000))
  }
  return p
}

/**
 * Join every credited artist from a public-API track. The `contributors` array
 * carries all artists (Main + Featured) — e.g. "Loyal" → Chris Brown, Lil Wayne,
 * Tyga — whereas `track.artist.name` is only the main artist. Dedupe by name and
 * keep source order; fall back to the main artist when contributors are absent.
 */
function joinContributors(track: any): string {
  if (Array.isArray(track?.contributors) && track.contributors.length > 0) {
    const seen = new Set<string>()
    const names = track.contributors
      .map((c: any) => str(c?.name).trim())
      .filter((n: string) => {
        if (!n) return false
        const k = n.toLowerCase()
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
    if (names.length > 0) return names.join(', ')
  }
  return str(track?.artist?.name)
}

/** Normalize a public-API track + album object into our tag shape. */
function buildMeta(track: any, album: any): ResolvedMeta {
  const releaseDate: string = album.release_date || track.release_date || ''
  // Album genres live on the public album endpoint; "All" (id 0) is noise.
  const genreNames: string[] = Array.isArray(album.genres?.data)
    ? album.genres.data.map((g: any) => str(g?.name)).filter((n: string) => n && n.toLowerCase() !== 'all')
    : []
  return {
    title: str(track.title),
    artist: joinContributors(track),
    album: str(album.title || track.album?.title),
    albumArtist: str(album.artist?.name || track.artist?.name),
    trackNumber: str(track.track_position),
    trackTotal: str(album.nb_tracks),
    discNumber: str(track.disk_number),
    isrc: str(track.isrc),
    upc: typeof album.upc === 'string' ? album.upc : '',
    label: typeof album.label === 'string' ? album.label : '',
    // Deferred: the public endpoints this resolver uses carry no copyright at
    // all. resolveCopyright fills it in from the gateway when a session exists.
    copyright: '',
    year: releaseDate ? releaseDate.split('-')[0] : '',
    date: releaseDate,
    bpm: track.bpm ? str(track.bpm) : '',
    genre: genreNames.join('; '),
    duration: track.duration ? str(track.duration) : '',
    explicit: track.explicit_lyrics === true,
    recordType: typeof album.record_type === 'string' ? album.record_type : '',
    gain: (track.gain === null || track.gain === undefined) ? '' : String(track.gain),
    source: 'deezer'
  }
}

/**
 * ReplayGain track-gain string from Deezer's per-track gain value.
 * Formula matches original deemix exactly: -(GAIN + 18.4), 2 decimals + " dB".
 * Returns '' when the gain is missing/unparseable so we never write a junk tag.
 * Metadata only — a ReplayGain-aware player reads this to normalize playback
 * loudness; it never alters the audio. Shared by the download writer and the
 * retag/refresh writers so the value can't diverge between paths.
 */
export function replayGainString(gainRaw: string | number | null | undefined): string {
  if (gainRaw === null || gainRaw === undefined || gainRaw === '') return ''
  const g = parseFloat(String(gainRaw))
  if (isNaN(g)) return ''
  return `${(-(g + 18.4)).toFixed(2)} dB`
}

/**
 * Map Deezer's record_type to the MusicBrainz RELEASETYPE value Navidrome/Picard
 * expect. Returns '' for unknown/missing so we never write a junk tag (#82).
 * Mirrors Downloader.mapReleaseType. NOTE: Deezer mislabels many EPs, so EP
 * detection here is best-effort — same source-data caveat as the download path.
 */
function mapReleaseType(recordType: string): string {
  switch ((recordType || '').toLowerCase()) {
    case 'album': return 'Album'
    case 'single': return 'Single'
    case 'ep': return 'EP'
    case 'compile': return 'Compilation'
    default: return ''
  }
}

/** Look up a track by ISRC on the public API and normalize track + album metadata. */
/**
 * Copyright for a Deezer track, from the private gateway (#139).
 *
 * The public endpoints this file resolves from carry no copyright field at all,
 * so it can only come from deezer.pageTrack, which needs a logged-in session.
 * Retagging otherwise works logged out, so this stays best-effort: no session,
 * no lookup, and the field is reported as unavailable rather than failing the
 * retag or forcing a login for the other twenty fields.
 */
async function resolveCopyright(trackId: string | number | undefined): Promise<string> {
  if (!trackId || !deezerAuth.isLoggedIn()) return ''
  try {
    const page = await deezerAuth.getTrackPage(trackId)
    return typeof page?.DATA?.COPYRIGHT === 'string' ? page.DATA.COPYRIGHT : ''
  } catch {
    return ''
  }
}

export async function resolveByIsrc(isrc: string): Promise<ResolvedMeta | null> {
  const track = await getJson(`https://api.deezer.com/track/isrc:${encodeURIComponent(isrc)}`)
  if (!track || track.error || !track.id) return null
  const album = track.album?.id ? await getAlbum(track.album.id) : {}
  const meta = buildMeta(track, album)
  meta.copyright = await resolveCopyright(track.id)
  return meta
}

/** Resolve by an explicit Deezer track id (the authoritative album track), with album. */
export async function resolveTrackById(trackId: string | number): Promise<ResolvedMeta | null> {
  const track = await getJson(`https://api.deezer.com/track/${trackId}`)
  if (!track || track.error || !track.id) return null
  const album = track.album?.id ? await getAlbum(track.album.id) : {}
  const meta = buildMeta(track, album)
  meta.copyright = await resolveCopyright(track.id)
  return meta
}

// --- Qobuz fallback resolver (#108) ---------------------------------------
// Qobuz's api.json has no first-class ISRC endpoint, but catalog/search DOES
// index ISRCs (verified live: real library ISRCs return the exact track as the
// first hit). Search, then require the candidate's isrc field to EQUAL the
// file's before accepting — never an unverified match. Requires a connected
// Qobuz session; the caller treats null as "no match".

const qobuzAlbumCache = new Map<string, Promise<any>>()
function getQobuzAlbumCached(albumId: string): Promise<any> {
  let p = qobuzAlbumCache.get(albumId)
  if (!p) {
    p = qobuzAuth.getAlbum(albumId).catch(() => null)
    qobuzAlbumCache.set(albumId, p)
    p.finally(() => setTimeout(() => qobuzAlbumCache.delete(albumId), 120000))
  }
  return p
}

/** Normalize a Qobuz search-hit track + album/get container into ResolvedMeta. */
function buildMetaQobuz(track: any, album: any): ResolvedMeta {
  const a = album || {}
  const releaseDate: string = str(a.release_date_original || track.release_date_original || '')
  const version = str(track.version).trim()
  const baseTitle = str(track.title)
  return {
    // Qobuz keeps edition qualifiers in `version` — fold it in unless the title
    // already carries it (mirrors how the download tagger composes titles).
    title: version && !baseTitle.toLowerCase().includes(version.toLowerCase())
      ? `${baseTitle} ${version}` : baseTitle,
    artist: str(track.performer?.name || a.artist?.name),
    album: str(a.title || track.album?.title),
    albumArtist: str(a.artist?.name || track.performer?.name),
    trackNumber: str(track.track_number),
    trackTotal: str(a.tracks_count),
    discNumber: str(track.media_number),
    isrc: str(track.isrc),
    upc: typeof a.upc === 'string' ? a.upc : '',
    label: str(a.label?.name),
    // Qobuz carries copyright on the track object itself, unlike Deezer's
    // public endpoints, so this path needs no extra request.
    copyright: str(track.copyright),
    year: releaseDate ? releaseDate.split('-')[0] : '',
    date: releaseDate,
    bpm: '', // not exposed by Qobuz's catalog
    genre: str(a.genre?.name),
    duration: track.duration ? str(track.duration) : '',
    explicit: track.parental_warning === true,
    recordType: '', // Qobuz has no Deezer-style record_type — never write a guess
    gain: '', // Qobuz exposes no per-track gain
    source: 'qobuz'
  }
}

/** ISRC lookup on Qobuz (search-then-verify). Null when disconnected or no exact match. */
export async function resolveByIsrcQobuz(isrc: string): Promise<ResolvedMeta | null> {
  if (!qobuzAuth.isLoggedIn()) return null
  try {
    const res = await qobuzAuth.search(isrc, 5)
    const items: any[] = res?.tracks?.items || []
    const hit = items.find(t => str(t?.isrc).toUpperCase() === isrc.toUpperCase())
    if (!hit) return null
    const albumId = hit.album?.id ? String(hit.album.id) : null
    const album = albumId ? await getQobuzAlbumCached(albumId) : null
    return buildMetaQobuz(hit, album || hit.album || {})
  } catch (e: any) {
    // Logged, because a bug in here looks exactly like a miss otherwise.
    console.error(`[Retagger] Qobuz lookup failed for ISRC ${isrc}:`, e?.message || e)
    return null // fallback resolver never fails the file — Deezer's miss already reported
  }
}

// --- Field plan (which tags to overlay, with their new values) ------------

interface PlannedField {
  field: string // human label
  value: string // non-empty new value
}

/**
 * Build the list of fields to overlay, honoring user selection.
 * A selected field whose Deezer value is empty goes to `unavailable` (so the UI
 * can say "not available on Deezer" instead of silently doing nothing).
 */
function planFields(meta: ResolvedMeta, fields: RetagFields): { plan: PlannedField[]; unavailable: string[] } {
  const plan: PlannedField[] = []
  const unavailable: string[] = []
  const add = (on: boolean | undefined, field: string, value: string) => {
    if (!on) return
    if (value) plan.push({ field, value })
    else unavailable.push(field)
  }
  add(fields.title, 'title', meta.title)
  add(fields.artist, 'artist', meta.artist)
  add(fields.album, 'album', meta.album)
  add(fields.albumArtist, 'albumArtist', meta.albumArtist)
  add(fields.trackNumber, 'trackNumber', meta.trackNumber)
  add(fields.trackTotal, 'trackTotal', meta.trackTotal)
  add(fields.discNumber, 'discNumber', meta.discNumber)
  add(fields.isrc, 'isrc', meta.isrc)
  add(fields.year, 'year', meta.year)
  add(fields.date, 'date', meta.date)
  add(fields.bpm, 'bpm', meta.bpm)
  add(fields.genre, 'genre', meta.genre)
  add(fields.trackLength, 'trackLength', meta.duration)
  // explicit is a boolean we always represent as 1/0 when enabled — always available.
  if (fields.explicitLyrics) plan.push({ field: 'explicitLyrics', value: meta.explicit ? '1' : '0' })
  add(fields.albumBarcode, 'albumBarcode', meta.upc)
  add(fields.albumLabel, 'albumLabel', meta.label)
  add(fields.copyright, 'copyright', meta.copyright)
  add(fields.releaseType, 'releaseType', mapReleaseType(meta.recordType))
  add(fields.replayGain, 'replayGain', replayGainString(meta.gain))
  return { plan, unavailable }
}

// --- Safe tag write ----------------------------------------------------------
// Both writers used to rebuild the whole tag block and overwrite the file in place. A tag whose stated length ran
// into the audio lost audio, a failed write truncated the only copy, and tags the write never targeted were
// re-encoded or dropped. Now:
//   1. The file's layout is proved before anything is built, independently of node-id3: every byte of the tags is
//      accounted for, the audio is checked to be audio (several chained MPEG frames; a FLAC frame header with a
//      valid checksum and frame number 0), and anything the write would discard is checked not to hold audio.
//   2. Only the frames or comments whose value changes are replaced. Every other one is copied byte for byte.
//   3. The new file is staged beside the original, flushed, read back and compared; the original is checked to be
//      the same file that was read; then the staged copy is renamed over it.
// A refusal or a failed write leaves the file exactly as it was.

/** A write this app declines to make. `refusal` is a stable code; the message says why in plain words. */
class Refusal extends Error {
  constructor(public readonly refusal: string, reason: string) { super(`Not changed: ${reason}`) }
}
const refuse = (code: string, reason: string): never => { throw new Refusal(code, reason) }

// ---- is it audio? ----
interface MpegFrame { version: number; layer: number; sampleRate: number; length: number }
// kbit/s by bitrate index, for [MPEG-1 Layer I, II, III] and [MPEG-2/2.5 Layer I, II and III].
const MPEG_BITRATES: Record<string, number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
}
const MPEG_SAMPLE_RATES = [[11025, 12000, 8000], [], [22050, 24000, 16000], [44100, 48000, 32000]] // by version bits

/** The MPEG audio frame that starts at p, with its length in bytes; null when there is none (or it is free-format). */
function mpegFrameAt(b: Buffer, p: number): MpegFrame | null {
  if (p < 0 || p + 4 > b.length || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null
  const versionBits = (b[p + 1] >> 3) & 3, layerBits = (b[p + 1] >> 1) & 3
  const bitrateIndex = b[p + 2] >> 4, rateIndex = (b[p + 2] >> 2) & 3, padding = (b[p + 2] >> 1) & 1
  if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null
  const layer = 4 - layerBits
  const sampleRate = MPEG_SAMPLE_RATES[versionBits][rateIndex]
  const bitrate = MPEG_BITRATES[`${versionBits === 3 ? 1 : 2}-${versionBits === 3 || layer === 1 ? layer : 2}`][bitrateIndex] * 1000
  const length = layer === 1
    ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4
    : Math.floor(((layer === 3 && versionBits !== 3 ? 72 : 144) * bitrate) / sampleRate) + padding
  return { version: versionBits, layer, sampleRate, length }
}
const sameStream = (a: MpegFrame, c: MpegFrame) => a.version === c.version && a.layer === c.layer && a.sampleRate === c.sampleRate
// What may follow the last audio frame: an ID3v1, APE or Lyrics3 trailer, or another ID3v2 tag.
const MP3_TRAILERS = ['TAG', 'APETAGEX', 'LYRICSBEGIN', 'ID3', '3DI']

/** True when MPEG audio starts at p: three frames in a row, each exactly where the one before says it is. */
function mpegAudioAt(b: Buffer, p: number): boolean {
  const first = mpegFrameAt(b, p)
  if (!first) return false
  let at = p + first.length
  for (let n = 1; n < 3; n++) {
    if (at + 4 > b.length) return true // the file ends inside or right after this frame
    if (MP3_TRAILERS.some(t => b.toString('latin1', at, at + t.length) === t)) return true
    const next = mpegFrameAt(b, at)
    if (!next || !sameStream(first, next)) return false
    at += next.length
  }
  return true
}
/**
 * True when a tag frame that ends exactly where the audio starts holds an MPEG frame that also ends there: the
 * tag frame's length took in what was the first audio frame. `body` is where the tag frame's body starts.
 */
function endsInMpegFrame(b: Buffer, body: number, end: number): boolean {
  for (let i = body; i < end - 3; i++) {
    if (b[i] !== 0xff) continue
    // FF FE is also the byte-order mark before UTF-16 text: at the start of the text, or right after a terminator.
    if (b[i + 1] === 0xfe && b[body] === 1 && (i === body + 1 || (b[i - 1] === 0 && b[i - 2] === 0))) continue
    const frame = mpegFrameAt(b, i)
    if (frame && i + frame.length === end) return true
  }
  return false
}

function crc8(b: Buffer, from: number, to: number): number {
  let crc = 0
  for (let i = from; i < to; i++) {
    crc ^= b[i]
    for (let k = 0; k < 8; k++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff
  }
  return crc
}
/** The FLAC frame header at p, checked field by field and against its CRC-8; `number` is its frame or sample number. */
function flacFrameAt(b: Buffer, p: number): { number: number } | null {
  if (p < 0 || p + 6 > b.length || b[p] !== 0xff || (b[p + 1] & 0xfe) !== 0xf8) return null
  const blockSize = b[p + 2] >> 4, sampleRate = b[p + 2] & 0x0f
  const channels = b[p + 3] >> 4, sampleSize = (b[p + 3] >> 1) & 7
  if (blockSize === 0 || sampleRate === 15 || channels > 10 || sampleSize === 3 || (b[p + 3] & 1)) return null
  // The frame (or sample) number, coded like UTF-8: one lead byte and up to six continuation bytes.
  let o = p + 4
  const lead = b[o++]
  let extra = 0
  while (extra < 7 && (lead & (0x80 >> extra))) extra++
  if (extra === 1 || extra === 7 && lead !== 0xfe) return null
  let number = extra === 0 ? lead : lead & (0x7f >> extra)
  for (let k = 1; k < extra; k++) {
    if (o >= b.length || (b[o] & 0xc0) !== 0x80) return null
    number = number * 64 + (b[o++] & 0x3f)
  }
  o += (blockSize === 6 ? 1 : blockSize === 7 ? 2 : 0) + (sampleRate === 12 ? 1 : sampleRate === 13 || sampleRate === 14 ? 2 : 0)
  if (o >= b.length || crc8(b, p, o) !== b[o]) return null
  return { number }
}
/** True when the bytes hold a FLAC frame header whose checksum is right: text and pictures never do by accident. */
function hidesFlacAudio(b: Buffer): boolean {
  for (let i = 0; i + 6 <= b.length; i++) if (b[i] === 0xff && flacFrameAt(b, i)) return true
  return false
}

// ---- MP3 layout ----
interface Id3Frame { id: string; key: string; start: number; end: number; readOnly: boolean; packed: boolean } // end exclusive
interface Id3Layout { version: 3 | 4; frames: Id3Frame[]; audioStart: number }

/** A four-byte synchsafe size, or -1 when a byte has its top bit set (so it is not one). */
const synchsafe = (b: Buffer, o: number): number =>
  ((b[o] | b[o + 1] | b[o + 2] | b[o + 3]) & 0x80) ? -1 : (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3]

/** "TXXX:<description>", so a user-defined frame is matched by its description as node-id3 matches it. */
function txxxKey(body: Buffer): string {
  const enc = body[0]
  const wide = enc === 1 || enc === 2
  const step = wide ? 2 : 1
  let e = 1
  while (e + step <= body.length && !(body[e] === 0 && (!wide || body[e + 1] === 0))) e += step
  let d = body.subarray(1, e)
  let text: string
  if (enc === 0) text = d.toString('latin1')
  else if (enc === 3) text = d.toString('utf8')
  else {
    const bigEndian = enc === 2 || (d.length >= 2 && d[0] === 0xfe && d[1] === 0xff)
    if (enc === 1 && d.length >= 2 && ((d[0] === 0xff && d[1] === 0xfe) || (d[0] === 0xfe && d[1] === 0xff))) d = d.subarray(2)
    text = bigEndian ? Buffer.from(d.subarray(0, d.length & ~1)).swap16().toString('utf16le') : d.toString('utf16le')
  }
  return `TXXX:${text}`
}

/** Walk the frames between two offsets. Every byte must belong to a frame or be zero padding at the end. */
function walkId3Frames(b: Buffer, version: 3 | 4, from: number, end: number): Id3Frame[] {
  const mismatch = () => refuse('ID3_LENGTH', "its ID3 tag's length does not match its contents")
  const frames: Id3Frame[] = []
  let p = from
  while (p < end) {
    if (b[p] === 0) { // padding: nothing but zeros may follow
      for (let i = p; i < end; i++) if (b[i] !== 0) mismatch()
      break
    }
    if (p + 10 > end || !/^[A-Z0-9]{4}$/.test(b.toString('latin1', p, p + 4))) mismatch()
    const size = version === 4 ? synchsafe(b, p + 4) : b.readUInt32BE(p + 4)
    if (size < 0 || p + 10 + size > end) mismatch()
    const id = b.toString('latin1', p, p + 4)
    const flags = b.readUInt16BE(p + 8)
    // Compressed, encrypted, grouped, unsynchronised or length-prefixed: the body is not what it looks like.
    const packed = (flags & (version === 4 ? 0x004f : 0x00e0)) !== 0
    const key = id !== 'TXXX' ? id : packed || size === 0 ? 'TXXX:?' : txxxKey(b.subarray(p + 10, p + 10 + size))
    frames.push({ id, key, start: p, end: p + 10 + size, readOnly: (flags & (version === 4 ? 0x1000 : 0x2000)) !== 0, packed })
    p += 10 + size
  }
  return frames
}

/** Where the ID3v2 tag's frames are and where the audio starts, or a refusal when the file does not add up. */
function inspectMp3(b: Buffer): Id3Layout {
  if (b.length < 10 || b.toString('latin1', 0, 3) !== 'ID3') {
    if (!mpegAudioAt(b, 0)) refuse('NOT_MP3', 'it does not start with an ID3 tag or MP3 audio')
    return { version: 3, frames: [], audioStart: 0 }
  }
  const version = b[3]
  if ((version !== 3 && version !== 4) || b[4] !== 0) refuse('ID3_VERSION', `it has ID3v2.${version}.${b[4]} tags, which this app cannot rewrite safely`)
  if (b[5] !== 0) refuse('ID3_FLAGS', 'its ID3 tag uses unsynchronisation, an extended header or a footer')
  const size = synchsafe(b, 6)
  if (size < 0 || 10 + size > b.length) refuse('ID3_LENGTH', "its ID3 tag's length is not valid")
  const frames = walkId3Frames(b, version as 3 | 4, 10, 10 + size)
  if (!mpegAudioAt(b, 10 + size)) refuse('AUDIO_START', 'MP3 audio does not start where its ID3 tag ends')
  return { version: version as 3 | 4, frames, audioStart: 10 + size }
}

// The node-id3 names applyMp3 can set, and the frame each one is.
const ID3_ALIAS_FRAME: Record<string, string> = {
  title: 'TIT2', artist: 'TPE1', album: 'TALB', performerInfo: 'TPE2', trackNumber: 'TRCK', partOfSet: 'TPOS', ISRC: 'TSRC',
  year: 'TYER', date: 'TDAT', bpm: 'TBPM', genre: 'TCON', length: 'TLEN', publisher: 'TPUB', copyright: 'TCOP'
}

/** The rebuilt tag block must walk cleanly and hold every frame that was not replaced, unchanged and in order. */
function verifyMp3Head(original: Buffer, layout: Id3Layout, head: Buffer, replaced: Set<string>): void {
  const again = walkId3Frames(head, layout.version, 10, head.length)
  let i = 0
  for (const f of layout.frames) {
    if (replaced.has(f.key)) continue
    const want = original.subarray(f.start, f.end)
    while (i < again.length && !head.subarray(again[i].start, again[i].end).equals(want)) i++
    if (i++ >= again.length) refuse('NOT_PRESERVED', 'the rebuilt tags did not keep an existing tag intact')
  }
}

/**
 * The new tag block for an MP3: the original frames in their places, byte for byte, with only the frames whose value
 * changed replaced (or added at the end). `existing` is what node-id3 read, `tags` is what applyMp3 wants written.
 */
function buildMp3Head(original: Buffer, existing: any, tags: any): { head: Buffer; audioStart: number } {
  const layout = inspectMp3(original)
  if (layout.frames.length === 0 && Object.keys(existing.raw || {}).length > 0) refuse('ID3_PLACE', 'it has an ID3 tag that is not at the start of the file')
  // The values being compared come from node-id3; the bytes being kept come from the walk above. They must be
  // looking at the same tag: if the walk finds frames and node-id3 read none of them, stop.
  if (layout.frames.length > 0 && Object.keys(existing.raw || {}).length === 0) refuse('ID3_UNREADABLE', 'its tags could not be read reliably')
  // Chapter frames hold byte offsets into the file, which a tag of a different size would leave pointing wrong.
  if (layout.frames.some(f => f.id === 'CHAP' || f.id === 'CTOC')) refuse('CHAPTERS', 'it has chapter marks, whose positions this app cannot update')

  // What changes, in node-id3's terms: text frames by value, user-defined frames by description.
  const subset: any = {}
  for (const alias of Object.keys(ID3_ALIAS_FRAME)) if (tags[alias] !== existing[alias]) subset[alias] = tags[alias]
  const valuesOf = (list: any, d: string) => JSON.stringify((Array.isArray(list) ? list : []).filter((e: any) => e.description === d).map((e: any) => e.value))
  const wanted: any[] = Array.isArray(tags.userDefinedText) ? tags.userDefinedText : []
  const changed = Array.from(new Set(wanted.map(e => e.description))).filter(d => valuesOf(wanted, d) !== valuesOf(existing.userDefinedText, d))
  if (changed.length > 0) subset.userDefinedText = wanted.filter(e => changed.includes(e.description))

  // node-id3 builds the replacement frames (ID3v2.3 framing); a v2.4 tag needs their sizes re-encoded.
  const built: Buffer = NodeID3.create(subset)
  const fresh = new Map<string, Buffer>()
  for (const f of walkId3Frames(built, 3, 10, built.length)) {
    const frame = Buffer.from(built.subarray(f.start, f.end))
    if (layout.version === 4) {
      const n = frame.readUInt32BE(4)
      frame.writeUInt8((n >> 21) & 0x7f, 4); frame.writeUInt8((n >> 14) & 0x7f, 5); frame.writeUInt8((n >> 7) & 0x7f, 6); frame.writeUInt8(n & 0x7f, 7)
    }
    fresh.set(f.key, fresh.has(f.key) ? Buffer.concat([fresh.get(f.key)!, frame]) : frame)
  }
  if (layout.version === 4 && (fresh.has('TYER') || fresh.has('TDAT'))) {
    refuse('ID3V24_DATE', 'it has ID3v2.4 tags, which cannot hold the Year and Date tags this app writes; untick Year and Date and try again')
  }

  const targetIds = new Set(Array.from(fresh.keys()).map(k => k.slice(0, 4)))
  const parts: Buffer[] = []
  const replaced = new Set<string>()
  for (const f of layout.frames) {
    // A packed frame of a kind being written might be the very tag being replaced; its real identity is unreadable.
    if (f.packed && targetIds.has(f.id)) refuse('FRAME_PACKED', `its ${f.id} tag is compressed, encrypted or grouped, so it cannot be replaced safely`)
    const next = fresh.get(f.key)
    if (!next) { parts.push(original.subarray(f.start, f.end)); continue }
    if (f.readOnly) refuse('FRAME_READ_ONLY', `its ${f.id} tag is marked read-only`)
    if (replaced.has(f.key)) refuse('DUPLICATE', `it has more than one ${f.id} tag, so there is no single value to replace`)
    // The old frame's bytes are about to be discarded: make sure they are a tag, not swallowed audio.
    if (f.end === layout.audioStart && endsInMpegFrame(original, f.start + 10, f.end)) refuse('HIDDEN_AUDIO', `its ${f.id} tag contains what looks like audio, so replacing it could lose audio`)
    replaced.add(f.key)
    parts.push(next)
  }
  fresh.forEach((frame, key) => { if (!replaced.has(key)) parts.push(frame) })
  const body = Buffer.concat(parts)
  if (body.length >= 0x10000000) refuse('TOO_LARGE', 'its tags are too large')
  const head = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, layout.version, 0, 0, (body.length >> 21) & 0x7f, (body.length >> 14) & 0x7f, (body.length >> 7) & 0x7f, body.length & 0x7f]), body])
  verifyMp3Head(original, layout, head, new Set(fresh.keys()))
  return { head, audioStart: layout.audioStart }
}

// ---- FLAC layout ----
interface FlacLayout { blocks: Array<{ type: number; start: number; end: number }>; hasComments: boolean; vendor: Buffer; comments: Buffer[]; audioStart: number }

/** The FLAC metadata blocks, the comment block's exact contents, and where the audio starts; or a refusal. */
function inspectFlac(b: Buffer): FlacLayout {
  const damaged = () => refuse('FLAC_DAMAGED', 'its FLAC metadata is damaged or does not add up')
  if (b.length < 42 || b.toString('latin1', 0, 4) !== 'fLaC') damaged()
  const layout: FlacLayout = { blocks: [], hasComments: false, vendor: Buffer.alloc(0), comments: [], audioStart: 0 }
  let o = 4
  for (;;) {
    if (o + 4 > b.length) damaged()
    const type = b[o] & 0x7f
    const len = b.readUIntBE(o + 1, 3)
    if (type === 127 || o + 4 + len > b.length) damaged()
    if ((layout.blocks.length === 0) !== (type === 0) || (type === 0 && len !== 34)) damaged() // exactly one STREAMINFO, first
    if (type === 1) { // padding is dropped on rewrite, so it must be nothing but padding
      for (let i = o + 4; i < o + 4 + len; i++) if (b[i] !== 0) refuse('FLAC_PADDING', 'its padding is not empty, so dropping it could lose data')
    }
    if (type === 4) {
      if (layout.hasComments) refuse('FLAC_COMMENTS', 'it has more than one comment block')
      layout.hasComments = true
      const d = b.subarray(o + 4, o + 4 + len)
      let p = 0
      const u32 = (): number => { if (p + 4 > d.length) damaged(); p += 4; return d.readUInt32LE(p - 4) }
      const take = (n: number): Buffer => { if (p + n > d.length) damaged(); p += n; return d.subarray(p - n, p) }
      layout.vendor = take(u32())
      const count = u32()
      for (let i = 0; i < count; i++) layout.comments.push(take(u32()))
      if (p !== d.length) damaged() // bytes left over: the block's length is wrong, and they may be audio
    }
    layout.blocks.push({ type, start: o, end: o + 4 + len })
    o += 4 + len
    if (b[layout.blocks[layout.blocks.length - 1].start] & 0x80) break
  }
  // The audio must begin with the stream's first frame: a header whose checksum is right and whose number is 0.
  if (flacFrameAt(b, o)?.number !== 0) refuse('AUDIO_START', 'FLAC audio does not start where its metadata ends')
  layout.audioStart = o
  return layout
}

/** The rebuilt metadata must parse strictly and hold exactly the comments, vendor and other blocks it should. */
function verifyFlacHead(original: Buffer, layout: FlacLayout, head: Buffer, comments: Buffer[], vendor: Buffer): void {
  const again = inspectFlac(Buffer.concat([head, original.subarray(layout.audioStart, layout.audioStart + 32)]))
  const kept = (l: FlacLayout, src: Buffer) => l.blocks.filter(b => b.type !== 4 && b.type !== 1).map(b => `${b.type}:${src.toString('hex', b.start + 4, b.end)}`)
  const before = kept(layout, original), after = kept(again, head)
  if (again.audioStart !== head.length || before.length !== after.length || before.some((b, i) => b !== after[i]) || !again.vendor.equals(vendor) ||
      again.comments.length !== comments.length || again.comments.some((c, i) => !c.equals(comments[i]))) {
    refuse('NOT_PRESERVED', 'the rebuilt metadata did not keep an existing block or comment intact')
  }
}

// ---- the file on disk ----
interface FileId { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; mode: number; uid: number; gid: number }
const fileIdOf = (st: fs.BigIntStats): FileId => ({ dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, mode: Number(st.mode), uid: Number(st.uid), gid: Number(st.gid) })
// Same file, same contents, same permissions and owner: ctime moves whenever any of those do.
const sameFile = (a: FileId, c: FileId) => a.dev === c.dev && a.ino === c.ino && a.size === c.size && a.mtimeNs === c.mtimeNs &&
  a.ctimeNs === c.ctimeNs && a.mode === c.mode && a.uid === c.uid && a.gid === c.gid

/** Read the whole file and remember which file it was, so the write can prove it is replacing that same file. */
function readWithId(filePath: string): { bytes: Buffer; id: FileId } {
  const fd = fs.openSync(filePath, 'r')
  try {
    const id = fileIdOf(fs.fstatSync(fd, { bigint: true }))
    const bytes = fs.readFileSync(fd)
    if (!sameFile(id, fileIdOf(fs.fstatSync(fd, { bigint: true }))) || BigInt(bytes.length) !== id.size) refuse('CHANGED', 'it changed while it was being read')
    return { bytes, id }
  } finally { fs.closeSync(fd) }
}

/** The path must still be the plain, single, writable file that was read. Checked for preview and again at commit. */
function assertSameWritableFile(filePath: string, id: FileId): void {
  const st = fs.lstatSync(filePath, { bigint: true })
  if (st.isSymbolicLink()) refuse('LINK', 'it is a link to another file')
  if (!st.isFile()) refuse('NOT_A_FILE', 'it is not a regular file')
  if (st.nlink > BigInt(1)) refuse('HARD_LINKS', 'it has hard links, which replacing it would break')
  if (!sameFile(id, fileIdOf(st))) refuse('CHANGED', 'it, or its permissions, were changed by something else while this was working on it')
  try { fs.accessSync(filePath, fs.constants.W_OK) } catch { refuse('READ_ONLY', 'it is read-only') }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
// How long to wait between rename attempts while a scanner, sync client or player briefly holds a file (Windows).
const RENAME_WAITS_MS = [0, 25, 50, 100, 200, 400, 800, 1000]
const COPY_TIMEOUT_MS = 60000

/**
 * Replace the file with `head` followed by the original's audio (from `audioStart`), without ever leaving a partial
 * file. The new copy is written in a private folder beside the file and flushed. Before every rename attempt the
 * write is checked not to be cancelled, the original is checked to be the file that was read, and the staged copy
 * is checked to be the one this call made, with the bytes it should have.
 */
async function replaceFileSafely(filePath: string, id: FileId, original: Buffer, head: Buffer, audioStart: number, cancelled?: () => boolean): Promise<void> {
  let dir = ''
  let staged = ''
  let fd: number | undefined
  // The staged name still leads to the file this call created and holds open (not a link, not a replacement).
  const stageIsMine = () => {
    try {
      const mine = fs.fstatSync(fd!, { bigint: true }), named = fs.lstatSync(staged, { bigint: true })
      return named.isFile() && named.dev === mine.dev && named.ino === mine.ino
    } catch { return false }
  }
  try {
    dir = fs.mkdtempSync(path.join(path.dirname(filePath), '.dmx-')) // only this user can enter it
    staged = path.join(dir, 'new')
    fd = fs.openSync(staged, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), id.mode & 0o777)
    if (process.platform === 'darwin') {
      // macOS keeps Finder tags, quarantine marks and access lists outside the file's bytes. /bin/cp -p carries
      // them (and the mode) onto the staged copy; the contents it copied are then replaced below.
      await new Promise<void>((resolve, reject) => execFile('/bin/cp', ['-p', path.resolve(filePath), staged], { timeout: COPY_TIMEOUT_MS }, err => (err ? reject(Object.assign(new Error('cp'), { code: 'ATTRIBUTES' })) : resolve())))
      if (!stageIsMine()) refuse('STAGE_CHANGED', 'the new copy was replaced by something else before it was finished')
      fs.ftruncateSync(fd, 0)
    } else {
      try { fs.fchmodSync(fd, id.mode & 0o7777) } catch { /* checked below */ }
      try { fs.fchownSync(fd, id.uid, id.gid) } catch { /* checked below */ }
    }
    const made = fs.fstatSync(fd)
    if ((made.mode & 0o7777) !== (id.mode & 0o7777) || made.uid !== id.uid || made.gid !== id.gid) refuse('ATTRIBUTES', 'its permissions or owner could not be carried over to the new copy')

    const put = (b: Buffer, from: number, at: number) => {
      for (let o = from; o < b.length;) {
        const n = fs.writeSync(fd!, b, o, b.length - o, at + (o - from))
        if (n <= 0) throw Object.assign(new Error('no progress'), { code: 'EIO' })
        o += n
      }
    }
    put(head, 0, 0)
    put(original, audioStart, head.length)
    fs.fsyncSync(fd)
    // Read the staged copy back from disk and compare it, a chunk at a time, with what was meant to be written.
    const total = head.length + original.length - audioStart
    const chunk = Buffer.allocUnsafe(1 << 20)
    const same = (src: Buffer, from: number, at: number) => {
      for (let o = from; o < src.length;) {
        const n = fs.readSync(fd!, chunk, 0, Math.min(chunk.length, src.length - o), at + (o - from))
        if (n <= 0 || chunk.compare(src, o, o + n, 0, n) !== 0) throw Object.assign(new Error('differs'), { code: 'STAGED_DIFFERS' })
        o += n
      }
    }
    for (let i = 0; ; i++) {
      if (RENAME_WAITS_MS[i]) await sleep(RENAME_WAITS_MS[i])
      if (cancelled?.()) refuse('CANCELLED', 'the update was cancelled')
      assertSameWritableFile(filePath, id) // nothing else may have replaced, rewritten or re-permissioned it
      if (!stageIsMine()) refuse('STAGE_CHANGED', 'the new copy was replaced by something else before it could be used')
      if (fs.fstatSync(fd).size !== total) throw Object.assign(new Error('size'), { code: 'STAGED_SIZE' })
      same(head, 0, 0)
      same(original, audioStart, head.length)
      try { fs.renameSync(staged, filePath); staged = ''; break } catch (e: any) {
        if (i === RENAME_WAITS_MS.length - 1 || !['EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) throw e
      }
    }
  } catch (e: any) {
    if (e instanceof Refusal) throw e
    throw new Error(`Could not write the tags, so the file was left as it was (${typeof e?.code === 'string' ? e.code : 'error'})`)
  } finally {
    // Remove only what this call made: its own staged file, then its folder if nothing else is in it.
    if (fd !== undefined) {
      if (staged && stageIsMine()) { try { fs.unlinkSync(staged) } catch { /* nothing to remove */ } }
      try { fs.closeSync(fd) } catch { /* already closed */ }
    }
    if (dir) { try { fs.rmdirSync(dir) } catch { /* not empty: something else put a file there */ } }
  }
  try { const d = fs.openSync(path.dirname(filePath), 'r'); try { fs.fsyncSync(d) } finally { fs.closeSync(d) } } catch { /* not on every platform */ }
}

// ---- one writer per file ----
// Downloads and tag writes take the file here before writing it. Taking is one step (no wait between the check and
// the hold), and a hold can only be released by the function that taking it returned.
const heldFiles = new Map<string, { owner: symbol; free: Promise<void> }>()
const fileKey = (p: string) => { const full = path.resolve(p); return process.platform === 'linux' ? full : full.toLowerCase() }
export const isFileHeld = (p: string): boolean => heldFiles.has(fileKey(p))
/** Resolves when whoever holds the file lets go (at once if nobody does). */
export const whenFileFree = (p: string): Promise<void> => heldFiles.get(fileKey(p))?.free ?? Promise.resolve()
/** Take the file if nobody has it. Returns the one function that releases this hold, or null when it is taken. */
export function tryHoldFile(p: string): (() => void) | null {
  const key = fileKey(p)
  if (heldFiles.has(key)) return null
  const owner = Symbol('hold')
  let wake = () => {}
  heldFiles.set(key, { owner, free: new Promise<void>(resolve => { wake = resolve }) })
  return () => { if (heldFiles.get(key)?.owner === owner) { heldFiles.delete(key); wake() } }
}

/** For tests and the read-only survey: the layout proofs and the read-back checks, callable on their own. */
export const safeWriteInternals = { inspectMp3, inspectFlac, mpegFrameAt, mpegAudioAt, endsInMpegFrame, flacFrameAt, hidesFlacAudio, verifyMp3Head, verifyFlacHead, readWithId, assertSameWritableFile, replaceFileSafely, synchsafe }

// --- Fill-only retag (#223) ---------------------------------------------------
// Retag's default. The album it resolves can be the wrong one (a single, another edition), so by default it never
// replaces a release tag the file already has: a different existing value is kept and reported. A release tag the
// file lacks is filled only when the file's own ALBUM tag names the resolved album and nothing on the file says
// otherwise; when it is not filled, the result says why.
const RELEASE_FIELDS = new Set(['album', 'albumArtist', 'trackNumber', 'trackTotal', 'discNumber', 'albumBarcode',
  'albumLabel', 'year', 'date', 'releaseType', 'copyright', 'genre'])
type WhyNot = 'album' | 'barcode' | 'number'
const blank = (v: any) => v === null || v === undefined || String(v).trim() === ''
const present = (vals: any[]): string[] => vals.filter(v => !blank(v)).map(v => String(v))
const isInt = (s: string) => /^\d+$/.test(s.trim())
const above = (n: string, totals: string[]) => isInt(n) && totals.some(t => isInt(t) && parseInt(n, 10) > parseInt(t, 10))
const sameBarcode = (a: string, b: string) => {
  const x = a.trim(), y = b.trim()
  return isInt(x) && isInt(y) ? x.replace(/^0+/, '') === y.replace(/^0+/, '') : x === y
}
function sameValue(field: string, cur: string, value: string): boolean {
  if (field === 'trackNumber' || field === 'trackTotal' || field === 'discNumber') {
    const a = field === 'trackTotal' ? cur.trim() : cur.split('/')[0].trim()
    return isInt(a) && isInt(value) ? parseInt(a, 10) === parseInt(value, 10) : a === value
  }
  return field === 'isrc' ? cur.trim().toUpperCase() === value.trim().toUpperCase() : cur === value
}

/** What the file already says, read once by its format's reader. */
interface Existing {
  of: (field: string, value: string) => string[] // every non-blank value the file holds for a field, other names included
  albums: string[]    // every ALBUM value; `null` entries stand for values that cannot be read apart
  barcodes: string[]
  nums: string[]      // every track number the file states
  tots: string[]      // every track total
  discTots: string[]  // every disc total
  loneTotal: boolean  // the format cannot store a total without a number (MP3 TRCK)
}
interface FillRule { album: string; upc: string }
interface Applied { changes: TagChange[]; unchanged: string[]; kept: string[]; withheld: Array<{ field: string; why: WhyNot }> }

/** Why the file's empty release tags may not be filled from this album, or null when they may. */
function whyNotFill(ex: Existing, rule: FillRule): WhyNot | null {
  const want = norm(rule.album.normalize('NFC'))
  if (blank(rule.album) || ex.albums.length === 0 || !ex.albums.every(a => norm(a.normalize('NFC')) === want)) return 'album'
  // A barcode on the file names its release. It must be this one; a catalog entry with no barcode cannot say so.
  if (ex.barcodes.length > 0 && (blank(rule.upc) || ex.barcodes.some(b => !sameBarcode(b, rule.upc)))) return 'barcode'
  return null
}

function keepExisting(plan: PlannedField[], ex: Existing, rule: FillRule, kept: string[], unchanged: string[], withheld: Array<{ field: string; why: WhyNot }>): PlannedField[] {
  const why = whyNotFill(ex, rule)
  let out = plan.filter(({ field, value }) => {
    if (!RELEASE_FIELDS.has(field) && field !== 'isrc') return true
    const cur = ex.of(field, value)
    if (cur.length === 0) {
      if (!why || field === 'isrc') return true // nothing there and the file names this album: the writer fills it
      withheld.push({ field, why })
      return false
    }
    if (cur.every(v => sameValue(field, v, value))) unchanged.push(field)
    else kept.push(field)
    return false
  })
  // No impossible numbers: a fill may not leave any track or disc number above its total.
  const fill = (f: string) => out.find(e => e.field === f)?.value
  const drop = (f: string) => { out = out.filter(e => e.field !== f); withheld.push({ field: f, why: 'number' }) }
  const n = fill('trackNumber'), t = fill('trackTotal'), d = fill('discNumber')
  if ((n !== undefined ? [n] : ex.nums).some(x => above(x, t !== undefined ? [t] : ex.tots))) {
    if (n !== undefined) drop('trackNumber')
    if (t !== undefined) drop('trackTotal')
  }
  if (ex.loneTotal && fill('trackTotal') !== undefined && blank(fill('trackNumber') ?? ex.nums[0])) drop('trackTotal')
  if (d !== undefined && above(d, ex.discTots)) drop('discNumber')
  return out
}
/** Year and date are read together: a year that an existing date contradicts is not a fill, and the reverse. */
function yearDate(field: string, value: string, year: string[], date: string[]): string[] {
  if (field === 'year') return year.length ? year : date.map(d => d.slice(0, 4))
  return date.length ? date : year.filter(y => !value.startsWith(y))
}
function existingMp3(existing: any, udt: Array<{ description: string; value: string }>, albumFrames: number): Existing {
  const txxx = (...names: string[]) => udt.filter(e => names.includes(String(e.description).toUpperCase())).map(e => e.value)
  const trck = blank(existing.trackNumber) ? '' : String(existing.trackNumber)
  const seg = trck.split('/')
  const of = (field: string, value: string): string[] => {
    switch (field) {
      case 'album': return present([existing.album])
      case 'albumArtist': return present([existing.performerInfo])
      case 'trackNumber': return present([seg[0]])
      case 'trackTotal': return present([seg[1]])
      case 'discNumber': return present([existing.partOfSet]) // any content, so "/2" is never rebuilt
      case 'year': case 'date': return yearDate(field, value, present([existing.year]), present([existing.date, existing.recordingTime]))
      case 'genre': return present([existing.genre])
      case 'albumLabel': return present([existing.publisher, ...txxx('LABEL')])
      case 'copyright': return present([existing.copyright])
      case 'albumBarcode': return present(txxx('BARCODE', 'UPC', 'EAN'))
      case 'releaseType': return present(txxx('RELEASETYPE', 'MUSICBRAINZ ALBUM TYPE'))
      case 'isrc': return present([existing.ISRC])
      default: return []
    }
  }
  // node-id3 shows one album even when the tag holds several TALB frames; several frames cannot all be trusted.
  const albums = albumFrames > 1 ? [''] : of('album', '')
  return { of, albums, barcodes: of('albumBarcode', ''), nums: present([seg[0]]), tots: present([seg[1]]), discTots: [], loneTotal: true }
}
function existingFlac(comments: string[]): Existing {
  const get = (...keys: string[]) => comments
    .filter(c => keys.includes(c.slice(0, Math.max(0, c.indexOf('='))).toUpperCase()))
    .map(c => c.slice(c.indexOf('=') + 1))
  const after = (key: string) => get(key).map(v => v.split('/')[1])
  const of = (field: string, value: string): string[] => {
    switch (field) {
      case 'album': return present(get('ALBUM'))
      case 'albumArtist': return present(get('ALBUMARTIST', 'ALBUM ARTIST'))
      case 'trackNumber': return present(get('TRACKNUMBER')) // any content, so a combined "5/10" is never rebuilt
      case 'trackTotal': return present([...get('TRACKTOTAL', 'TOTALTRACKS'), ...after('TRACKNUMBER')])
      case 'discNumber': return present(get('DISCNUMBER'))
      case 'year': case 'date': return yearDate(field, value, present(get('YEAR')), present(get('DATE')))
      case 'genre': { const g = present(get('GENRE')); return g.length ? [g.join('; ')] : [] }
      case 'albumLabel': return present(get('LABEL', 'ORGANIZATION', 'PUBLISHER'))
      case 'copyright': return present(get('COPYRIGHT'))
      case 'albumBarcode': return present(get('BARCODE', 'UPC', 'EAN'))
      case 'releaseType': return present(get('RELEASETYPE', 'MUSICBRAINZ_ALBUMTYPE'))
      case 'isrc': return present(get('ISRC'))
      default: return []
    }
  }
  return {
    of, albums: of('album', ''), barcodes: of('albumBarcode', ''), nums: present(get('TRACKNUMBER').map(v => v.split('/')[0])),
    tots: of('trackTotal', ''), discTots: present([...get('DISCTOTAL', 'TOTALDISCS'), ...after('DISCNUMBER')]), loneTotal: false
  }
}

/** The retag route's overwrite flag: absent means fill-only, and anything but a boolean is a bad request. */
export function parseReplaceExisting(body: any): { ok: true; replaceExisting: boolean } | { ok: false; error: string } {
  const v = body?.replaceExisting
  if (v === undefined) return { ok: true, replaceExisting: false }
  return typeof v === 'boolean' ? { ok: true, replaceExisting: v } : { ok: false, error: 'replaceExisting must be true or false' }
}

// --- MP3 merge writer (read once -> mutate targeted -> replace only what changed) ---

async function applyMp3(filePath: string, plan: PlannedField[], dryRun: boolean, cancelled?: () => boolean, fill?: FillRule): Promise<Applied> {
  const { bytes: original, id } = readWithId(filePath)
  const existing: any = NodeID3.read(original) || {}
  const changes: TagChange[] = []
  const unchanged: string[] = []
  const record = (field: string, from: any, to: string) => {
    const fromStr = from === null || from === undefined ? null : String(from)
    if (fromStr === to) { unchanged.push(field); return }
    changes.push({ field, from: fromStr, to })
  }
  // Work on a copy; only the values that end up different from `existing` are written.
  const tags: any = { ...existing }
  const udt: Array<{ description: string; value: string }> = Array.isArray(existing.userDefinedText)
    ? existing.userDefinedText.map((e: any) => ({ ...e }))
    : []
  const kept: string[] = [], withheld: Applied['withheld'] = []
  if (fill) {
    let albumFrames = 1
    try { albumFrames = inspectMp3(original).frames.filter(f => f.id === 'TALB').length } catch { /* the write refuses this file below */ }
    plan = keepExisting(plan, existingMp3(existing, udt, albumFrames), fill, kept, unchanged, withheld)
  }
  const planned = (f: string) => plan.find(e => e.field === f)?.value

  // Track number and total share one frame (TRCK "n/total"); disc number and total share TPOS. Each frame is built
  // once: the selected parts take the new value, the other part is kept exactly as it was written, and each part
  // is reported against its own old value. A frame that is not "n" or "n/total" is not guessed at.
  const numbered = (frame: any, name: string): [string, string] => {
    const parts = frame === null || frame === undefined ? [''] : String(frame).split('/')
    if (parts.length > 2 || parts.some(p => !/^\s*\d*\s*$/.test(p))) refuse('NUMBER_FORM', `its ${name} tag is not in a form this app can update`)
    return [parts[0], parts[1] ?? '']
  }
  const newNum = planned('trackNumber'), newTotal = planned('trackTotal'), newDisc = planned('discNumber')
  if (newNum !== undefined || newTotal !== undefined) {
    const [oldNum, oldTotal] = numbered(existing.trackNumber, 'track number')
    const num = newNum !== undefined && newNum !== oldNum.trim() ? newNum : oldNum
    if (newNum !== undefined) record('trackNumber', oldNum.trim() || null, newNum)
    // A total with no number beside it would be written as "/12"; it is left out instead.
    const total = newTotal !== undefined && num.trim() && newTotal !== oldTotal.trim() ? newTotal : oldTotal
    if (newTotal !== undefined && num.trim()) record('trackTotal', oldTotal.trim() || null, newTotal)
    const frame = total ? `${num}/${total}` : num
    if (frame !== (existing.trackNumber ?? '')) tags.trackNumber = frame
  }
  if (newDisc !== undefined) {
    const [oldDisc, oldDiscTotal] = numbered(existing.partOfSet, 'disc number')
    record('discNumber', oldDisc.trim() || null, newDisc)
    if (newDisc !== oldDisc.trim()) tags.partOfSet = oldDiscTotal ? `${newDisc}/${oldDiscTotal}` : newDisc
  }

  for (const { field, value } of plan) {
    switch (field) {
      case 'trackNumber': case 'trackTotal': case 'discNumber': break // built above
      case 'title': record(field, existing.title, value); tags.title = value; break
      case 'artist': record(field, existing.artist, value); tags.artist = value; break
      case 'album': record(field, existing.album, value); tags.album = value; break
      case 'albumArtist': record(field, existing.performerInfo, value); tags.performerInfo = value; break
      case 'isrc': record(field, existing.ISRC, value); tags.ISRC = value; break
      case 'year': record(field, existing.year, value); tags.year = value; break
      case 'date': record(field, existing.date, value); tags.date = value; break
      case 'bpm': record(field, existing.bpm, value); tags.bpm = value; break
      case 'genre': record(field, existing.genre, value); tags.genre = value; break
      case 'trackLength': {
        // TLEN frame is milliseconds; the resolved value is seconds (matches download writer).
        const ms = (parseInt(value, 10) * 1000).toString()
        record('trackLength', existing.length, ms); tags.length = ms; break
      }
      case 'albumLabel': record(field, existing.publisher, value); tags.publisher = value; break
      case 'copyright': record(field, existing.copyright, value); tags.copyright = value; break
      case 'albumBarcode': {
        const prev = udt.find((e) => e.description === 'BARCODE')
        record('albumBarcode', prev?.value ?? null, value)
        if (prev) prev.value = value
        else udt.push({ description: 'BARCODE', value })
        tags.userDefinedText = udt
        break
      }
      case 'explicitLyrics': {
        // iTunes advisory TXXX frame (matches download writer's ITUNESADVISORY).
        const prev = udt.find((e) => e.description === 'ITUNESADVISORY')
        record('explicitLyrics', prev?.value ?? null, value)
        if (prev) prev.value = value
        else udt.push({ description: 'ITUNESADVISORY', value })
        tags.userDefinedText = udt
        break
      }
      case 'releaseType': {
        // Two TXXX frames so it matches both Navidrome aliases — "releasetype"
        // and "txxx:musicbrainz album type" (matches the download writer, #82).
        // Each is reported when its own value changes, so the second never changes unseen.
        const prevRt = udt.find((e) => e.description === 'RELEASETYPE')
        const wrote = (prevRt?.value ?? null) !== value
        record('releaseType', prevRt?.value ?? null, value)
        if (prevRt) prevRt.value = value
        else udt.push({ description: 'RELEASETYPE', value })
        const prevMb = udt.find((e) => e.description === 'MusicBrainz Album Type')
        if (prevMb && prevMb.value !== value) {
          changes.push({ field: 'releaseType', from: prevMb.value, to: value, tag: 'MusicBrainz Album Type' })
          prevMb.value = value
        } else if (!prevMb && wrote) udt.push({ description: 'MusicBrainz Album Type', value })
        tags.userDefinedText = udt
        break
      }
      case 'replayGain': {
        // REPLAYGAIN_TRACK_GAIN TXXX frame — the de-facto ReplayGain key that
        // foobar2000/VLC/etc read to normalize playback loudness. Metadata
        // only; audio bytes are untouched. Merge like BARCODE.
        const prev = udt.find((e) => e.description === 'REPLAYGAIN_TRACK_GAIN')
        record('replayGain', prev?.value ?? null, value)
        if (prev) prev.value = value
        else udt.push({ description: 'REPLAYGAIN_TRACK_GAIN', value })
        tags.userDefinedText = udt
        break
      }
    }
  }

  if (changes.length > 0) {
    // Preview runs every check the write runs, so it never promises a change the write would refuse. It builds only
    // the new tag block; the audio is not copied.
    assertSameWritableFile(filePath, id)
    const { head, audioStart } = buildMp3Head(original, existing, tags)
    if (!dryRun) await replaceFileSafely(filePath, id, original, head, audioStart, cancelled)
  }
  return { changes, unchanged, kept, withheld }
}

// --- FLAC merge writer (overlay Vorbis comments, preserve PICTURE + audio) -

interface FlacBlock { type: number; isLast: boolean; data: Buffer }

const FLAC_FIELD_TO_KEY: Record<string, string> = {
  title: 'TITLE', artist: 'ARTIST', album: 'ALBUM', albumArtist: 'ALBUMARTIST',
  trackNumber: 'TRACKNUMBER', trackTotal: 'TRACKTOTAL', discNumber: 'DISCNUMBER',
  isrc: 'ISRC', year: 'YEAR', date: 'DATE', bpm: 'BPM', genre: 'GENRE',
  trackLength: 'LENGTH', explicitLyrics: 'EXPLICIT',
  albumBarcode: 'BARCODE', albumLabel: 'LABEL', replayGain: 'REPLAYGAIN_TRACK_GAIN',
  copyright: 'COPYRIGHT'
}

/** One Vorbis comment. `raw` is the original bytes, kept for every comment this write does not rewrite. */
interface FlacComment { text: string; raw?: Buffer }

async function applyFlac(filePath: string, plan: PlannedField[], dryRun: boolean, cancelled?: () => boolean, fill?: FillRule): Promise<Applied> {
  const { bytes: flacData, id } = readWithId(filePath)
  if (flacData.toString('utf8', 0, 4) !== 'fLaC') throw new Error('Not a valid FLAC file')

  // Parse metadata blocks (mirror of downloader.ts block parser).
  const blocks: FlacBlock[] = []
  let offset = 4
  while (offset < flacData.length) {
    const headerByte = flacData.readUInt8(offset)
    const isLast = (headerByte & 0x80) !== 0
    const type = headerByte & 0x7f
    const length = flacData.readUIntBE(offset + 1, 3)
    if (type === 127) break
    blocks.push({ type, isLast, data: flacData.slice(offset + 4, offset + 4 + length) })
    offset += 4 + length
    if (isLast) break
  }
  const audioDataOffset = offset

  // Parse the existing VORBIS_COMMENT (type 4) into vendor + comments, keeping each comment's own bytes.
  let vendor = 'Deemix Remastered'
  let comments: FlacComment[] = []
  const vc = blocks.find((b) => b.type === 4)
  if (vc) {
    let p = 0
    const vlen = vc.data.readUInt32LE(p); p += 4
    vendor = vc.data.toString('utf8', p, p + vlen); p += vlen
    const count = vc.data.readUInt32LE(p); p += 4
    for (let i = 0; i < count; i++) {
      const clen = vc.data.readUInt32LE(p); p += 4
      comments.push({ text: vc.data.toString('utf8', p, p + clen), raw: vc.data.subarray(p, p + clen) }); p += clen
    }
  }
  const originalCount = comments.length

  const changes: TagChange[] = []
  const unchanged: string[] = []
  const planned = (f: string) => plan.find(e => e.field === f)?.value
  const nameOf = (c: FlacComment) => c.text.slice(0, Math.max(0, c.text.indexOf('=')))
  const keyOf = (c: FlacComment) => nameOf(c).toUpperCase()
  const valueOf = (c: FlacComment) => c.text.slice(c.text.indexOf('=') + 1)
  const all = (key: string) => comments.filter(c => keyOf(c) === key)
  // Every original comment this write rewrites or removes; each is checked not to hold audio before it is let go.
  const discarded: FlacComment[] = []
  const rewrite = (old: FlacComment, text: string) => { discarded.push(old); comments[comments.indexOf(old)] = { text } }
  const drop = (key: string) => { discarded.push(...all(key)); comments = comments.filter(c => keyOf(c) !== key) }
  const kept: string[] = [], withheld: Applied['withheld'] = []
  if (fill) plan = keepExisting(plan, existingFlac(comments.map(c => c.text)), fill, kept, unchanged, withheld)
  const one = (key: string): FlacComment | undefined => {
    const hits = all(key)
    if (hits.length > 1) refuse('DUPLICATE', `it has more than one ${key} tag, so there is no single value to replace`)
    return hits[0]
  }
  const halves = (c: FlacComment): [string, string | undefined] => {
    const parts = valueOf(c).split('/')
    if (parts.length > 2 || parts.some(p => !/^\s*\d*\s*$/.test(p))) refuse('NUMBER_FORM', `its ${keyOf(c)} tag is not in a form this app can update`)
    return [parts[0], parts[1]]
  }

  // Track and disc numbers. A combined "n/total" keeps its other half; every tag that states the total is brought
  // to the new total and reported under its own name.
  for (const [field, key] of [['trackNumber', 'TRACKNUMBER'], ['discNumber', 'DISCNUMBER']]) {
    const want = planned(field)
    if (want === undefined) continue
    const cur = one(key)
    if (!cur) { changes.push({ field, from: null, to: want }); comments.push({ text: `${key}=${want}` }); continue }
    const [n, t] = halves(cur)
    if (n.trim() === want) { unchanged.push(field); continue }
    changes.push({ field, from: n.trim() || null, to: want })
    rewrite(cur, `${nameOf(cur)}=${t !== undefined ? `${want}/${t}` : want}`)
  }
  const wantTotal = planned('trackTotal')
  if (wantTotal !== undefined) {
    let stated = false, wrote = false
    for (const c of [...comments]) {
      const key = keyOf(c)
      if (key === 'TRACKTOTAL' || key === 'TOTALTRACKS') {
        stated = true
        if (valueOf(c).trim() === wantTotal) continue
        changes.push({ field: 'trackTotal', from: valueOf(c).trim() || null, to: wantTotal, ...(key === 'TRACKTOTAL' ? {} : { tag: key }) })
        rewrite(c, `${nameOf(c)}=${wantTotal}`); wrote = true
      } else if (key === 'TRACKNUMBER' && valueOf(c).includes('/')) {
        const [n, t] = halves(c)
        stated = true
        if ((t ?? '').trim() === wantTotal) continue
        changes.push({ field: 'trackTotal', from: (t ?? '').trim() || null, to: wantTotal, tag: 'TRACKNUMBER' })
        rewrite(c, `${nameOf(c)}=${n}/${wantTotal}`); wrote = true
      }
    }
    if (!stated) { changes.push({ field: 'trackTotal', from: null, to: wantTotal }); comments.push({ text: `TRACKTOTAL=${wantTotal}` }) }
    else if (!wrote) unchanged.push('trackTotal')
  }

  // Release type lives under two names (releasetype + musicbrainz_albumtype, #82). Each is reported when its own
  // value changes.
  const wantType = planned('releaseType')
  if (wantType !== undefined) {
    const primary = all('RELEASETYPE'), alias = all('MUSICBRAINZ_ALBUMTYPE')
    // As before: when the first value already matches, the tag is left alone, with any further values it holds.
    const wrote = !(primary.length > 0 && valueOf(primary[0]) === wantType)
    if (!wrote) unchanged.push('releaseType')
    else {
      changes.push({ field: 'releaseType', from: primary.map(valueOf).join('; ') || null, to: wantType })
      drop('RELEASETYPE'); comments.push({ text: `RELEASETYPE=${wantType}` })
    }
    // Same rule for the second name: a first value that already matches keeps the tag, and any further values, as is.
    if (alias.length > 0 && valueOf(alias[0]) !== wantType) {
      changes.push({ field: 'releaseType', from: alias.map(valueOf).join('; '), to: wantType, tag: 'MUSICBRAINZ_ALBUMTYPE' })
      drop('MUSICBRAINZ_ALBUMTYPE'); comments.push({ text: `MUSICBRAINZ_ALBUMTYPE=${wantType}` })
    } else if (alias.length === 0 && wrote) comments.push({ text: `MUSICBRAINZ_ALBUMTYPE=${wantType}` })
  }

  // Overlay the remaining planned keys; capture before/after for the change report.
  for (const { field, value } of plan) {
    if (field === 'trackNumber' || field === 'discNumber' || field === 'trackTotal' || field === 'releaseType') continue
    const key = FLAC_FIELD_TO_KEY[field]
    if (!key) continue
    // A key can hold several values (FLAC allows it). As before, a first value that already matches leaves the tag
    // alone with any further values; genre is compared whole, since the resolved genre is the full "; "-joined list.
    // When a key is replaced, every value it held is reported, joined with "; ".
    const prev = all(key).map(valueOf).join('; ') || null
    const first = all(key).map(valueOf)[0] ?? null
    if ((field === 'genre' ? prev : first) === value) { unchanged.push(field); continue }
    changes.push({ field, from: prev, to: value })
    drop(key)
    // The resolved genre is "; "-joined, so split it back out (matches the download writer).
    for (const v of field === 'genre' ? value.split('; ') : [value]) comments.push({ text: `${key}=${v}` })
  }

  if (changes.length === 0) return { changes, unchanged, kept, withheld }

  // Preview runs every check the write runs. Nothing below copies the audio.
  assertSameWritableFile(filePath, id)
  const layout = inspectFlac(flacData) // strict: a block that does not add up is refused
  if (layout.audioStart !== audioDataOffset || layout.comments.length !== originalCount) refuse('FLAC_DAMAGED', 'its FLAC metadata is damaged or does not add up')
  for (const c of discarded) {
    if (c.raw && hidesFlacAudio(c.raw)) refuse('HIDDEN_AUDIO', `its ${keyOf(c) || 'comment'} tag contains what looks like audio, so replacing it could lose audio`)
  }

  // Re-serialize: keep every block in original order, swapping only the VORBIS_COMMENT payload (preserves
  // PICTURE/SEEKTABLE/CUESHEET/etc). Comments that were not rewritten, and the vendor string, keep their own bytes.
  const outComments = comments.map((c) => c.raw ?? Buffer.from(c.text, 'utf8'))
  const outVendor = layout.hasComments ? layout.vendor : Buffer.from(vendor, 'utf8')
  const newVc = serializeVorbis(outVendor, outComments)
  const outBlocks: { type: number; data: Buffer }[] = []
  let replaced = false
  for (const b of blocks) {
    if (b.type === 1) continue // drop PADDING (checked above to be nothing but zeros)
    if (b.type === 4) { outBlocks.push({ type: 4, data: newVc }); replaced = true }
    else outBlocks.push({ type: b.type, data: b.data })
  }
  if (!replaced) {
    // No existing comment block — insert right after STREAMINFO (index 0).
    const insertAt = outBlocks.length > 0 && outBlocks[0].type === 0 ? 1 : 0
    outBlocks.splice(insertAt, 0, { type: 4, data: newVc })
  }

  const chunks: Buffer[] = [Buffer.from('fLaC')]
  outBlocks.forEach((b, i) => {
    const isLast = i === outBlocks.length - 1
    const header = Buffer.alloc(4)
    header.writeUInt8((isLast ? 0x80 : 0x00) | b.type, 0)
    header.writeUIntBE(b.data.length, 1, 3)
    chunks.push(header, b.data)
  })
  const head = Buffer.concat(chunks) // the new metadata only; the audio is appended from the original when writing
  verifyFlacHead(flacData, layout, head, outComments, outVendor)
  if (!dryRun) await replaceFileSafely(filePath, id, flacData, head, layout.audioStart, cancelled)
  return { changes, unchanged, kept, withheld }
}

function serializeVorbis(vendorBytes: Buffer, commentBuffers: Buffer[]): Buffer {
  let size = 4 + vendorBytes.length + 4
  for (const cb of commentBuffers) size += 4 + cb.length
  const buf = Buffer.alloc(size)
  let p = 0
  buf.writeUInt32LE(vendorBytes.length, p); p += 4
  vendorBytes.copy(buf, p); p += vendorBytes.length
  buf.writeUInt32LE(commentBuffers.length, p); p += 4
  for (const cb of commentBuffers) {
    buf.writeUInt32LE(cb.length, p); p += 4
    cb.copy(buf, p); p += cb.length
  }
  return buf
}

// --- Orchestration --------------------------------------------------------

/**
 * Merge-write tags onto an existing file from already-resolved metadata.
 * The download flow calls this directly with authoritative track/album data
 * (exact IDs — no ISRC reverse-lookup ambiguity); the standalone retag calls it
 * after resolving by ISRC.
 */
export async function applyMergeFromMeta(filePath: string, meta: ResolvedMeta, fields: RetagFields, dryRun: boolean, opts: { cancelled?: () => boolean; fillOnly?: boolean } = {}): Promise<RetagResult> {
  const fmt = formatOf(filePath)
  if (!fmt) return { path: filePath, status: 'skipped', changes: [], reason: 'unsupported format' }

  const { plan, unavailable } = planFields(meta, fields)
  if (plan.length === 0) {
    return {
      path: filePath, status: 'skipped', changes: [], unavailable,
      reason: unavailable.length ? 'selected tags not available on Deezer' : 'no tags selected'
    }
  }

  // One writer per file: a download in flight, or another tag write, has it until it lets go.
  let release: (() => void) | undefined
  try {
    if (!dryRun) release = tryHoldFile(filePath) ?? refuse('BUSY', 'a download or another tag update is using it right now')
    const fill = opts.fillOnly === true ? { album: meta.album, upc: meta.upc } : undefined
    const { changes, unchanged, kept, withheld } = await (fmt === 'flac' ? applyFlac : applyMp3)(filePath, plan, dryRun, opts.cancelled, fill)
    // `kept` and `withheld` exist only in fill-only mode, so the refresh path gets exactly the result it always got.
    const extra = fill ? { kept, withheld } : {}
    const idle = kept.length ? 'existing album details kept' : withheld.length ? `not filled: ${withheld[0].why}` : 'tags already up to date'
    if (changes.length === 0) return { path: filePath, status: 'skipped', changes: [], unchanged, unavailable, ...extra, reason: idle, source: meta.source }
    return { path: filePath, status: dryRun ? 'preview' : 'updated', changes, unchanged, unavailable, ...extra, source: meta.source }
  } catch (e: any) {
    return { path: filePath, status: 'failed', changes: [], unavailable, error: e?.message || String(e), ...(e instanceof Refusal ? { refusal: e.refusal } : {}) }
  } finally {
    release?.()
  }
}

/** Retag (or preview) a single file by reverse ISRC lookup, then merge-write. */
export async function retagFile(filePath: string, fields: RetagFields, dryRun: boolean, opts: { replaceExisting?: boolean } = {}): Promise<RetagResult> {
  const fmt = formatOf(filePath)
  if (!fmt) return { path: filePath, status: 'skipped', changes: [], reason: 'unsupported format' }

  let isrc: string | null
  try { isrc = await readIsrc(filePath) } catch { return { path: filePath, status: 'failed', changes: [], error: 'could not read file tags' } }
  if (!isrc) return { path: filePath, status: 'skipped', changes: [], reason: 'no ISRC in file' }

  let meta: ResolvedMeta | null
  try { meta = await resolveByIsrc(isrc) } catch (e: any) { return { path: filePath, status: 'failed', changes: [], error: `lookup failed: ${e?.message || e}` } }
  // Deezer miss -> Qobuz fallback (#108); connected sessions only, exact-ISRC verified.
  if (!meta) meta = await resolveByIsrcQobuz(isrc)
  if (!meta) {
    const tried = qobuzAuth.isLoggedIn() ? 'Deezer or Qobuz' : 'Deezer'
    return { path: filePath, status: 'failed', changes: [], error: `no ${tried} match for ISRC ${isrc}` }
  }

  return applyMergeFromMeta(filePath, meta, fields, dryRun, { fillOnly: opts.replaceExisting !== true })
}

/** Recursively scan a folder for .mp3/.flac files and read ISRC + album tags. */
export async function scanFolder(folder: string): Promise<ScannedFile[]> {
  const out: ScannedFile[] = []
  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.isFile() && formatOf(full)) out.push({ path: full, name: e.name, format: formatOf(full), isrc: null, album: '', albumArtist: '', status: 'no-isrc' })
    }
  }
  walk(folder)
  const concurrency = 8
  for (let i = 0; i < out.length; i += concurrency) {
    const batch = out.slice(i, i + concurrency)
    await Promise.all(batch.map(async (f) => {
      try {
        const t = await readTags(f.path)
        f.isrc = t.isrc; f.album = t.album; f.albumArtist = t.albumArtist
        f.status = f.isrc ? 'matched' : 'no-isrc'
      } catch {
        f.status = 'unreadable'
      }
    }))
  }
  return out
}

// --- Album-aware folder resolution ----------------------------------------

interface FolderAlbumContext {
  // file ISRC -> the authoritative album track's Deezer id (for resolveTrackById)
  isrcToTrackId: Map<string, number>
}
const folderAlbumCache = new Map<string, Promise<FolderAlbumContext>>()

function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Determine the ONE Deezer album an album-folder belongs to, and map each file's
 * ISRC to that album's track ids. This defeats the ISRC→single ambiguity: tracks
 * pre-released as singles resolve (via /track/isrc) to the single, but they ARE
 * present in the real album's tracklist at their correct positions.
 */
async function resolveFolderAlbum(folder: string): Promise<FolderAlbumContext> {
  let p = folderAlbumCache.get(folder)
  if (p) return p
  p = (async (): Promise<FolderAlbumContext> => {
    const empty: FolderAlbumContext = { isrcToTrackId: new Map() }
    const files = await scanFolder(folder) // one scan per folder (cache miss only)
    const matched = files.filter(f => f.isrc)
    if (matched.length === 0) return empty

    // Dominant existing ALBUM tag = the album we're trying to match.
    const counts = new Map<string, number>()
    for (const f of matched) if (f.album) counts.set(norm(f.album), (counts.get(norm(f.album)) || 0) + 1)
    let targetAlbum = ''
    let best = 0
    for (const [a, c] of counts) if (c > best) { best = c; targetAlbum = a }
    if (!targetAlbum) return empty

    // Find the real album id: the first track whose ISRC resolves to an album
    // whose title matches the dominant ALBUM tag (album-exclusive tracks do this;
    // single-released tracks won't, so we keep probing up to a cap).
    let albumId: number | null = null
    for (const f of matched.slice(0, 12)) {
      try {
        const track = await getJson(`https://api.deezer.com/track/isrc:${encodeURIComponent(f.isrc!)}`)
        if (track?.album?.id && norm(str(track.album.title)) === targetAlbum) { albumId = track.album.id; break }
      } catch { /* keep probing */ }
    }
    if (!albumId) return empty

    // Fetch the album's full tracklist → isrc -> track id map.
    const isrcToTrackId = new Map<string, number>()
    try {
      let url: string | null = `https://api.deezer.com/album/${albumId}/tracks?limit=100`
      while (url) {
        const page: any = await getJson(url)
        for (const t of page?.data || []) if (t.isrc && t.id) isrcToTrackId.set(String(t.isrc).trim(), t.id)
        url = page?.next || null
      }
    } catch { /* partial map still useful */ }
    return { isrcToTrackId }
  })()
  folderAlbumCache.set(folder, p)
  p.finally(() => setTimeout(() => folderAlbumCache.delete(folder), 120000))
  return p
}

/**
 * Album-aware retag: resolve the file against the folder's authoritative album
 * (correct track position/total/UPC for every track), falling back to per-file
 * ISRC lookup when the file isn't part of that album or no album was determined.
 */
export async function retagFileInFolder(filePath: string, folder: string, fields: RetagFields, dryRun: boolean, opts: { replaceExisting?: boolean } = {}): Promise<RetagResult> {
  const fmt = formatOf(filePath)
  if (!fmt) return { path: filePath, status: 'skipped', changes: [], reason: 'unsupported format' }

  let tags: { isrc: string | null }
  try { tags = await readTags(filePath) } catch { return { path: filePath, status: 'failed', changes: [], error: 'could not read file tags' } }
  if (!tags.isrc) return { path: filePath, status: 'skipped', changes: [], reason: 'no ISRC in file' }

  let meta: ResolvedMeta | null = null
  try {
    const ctx = await resolveFolderAlbum(folder)
    const albumTrackId = ctx.isrcToTrackId.get(tags.isrc)
    meta = albumTrackId ? await resolveTrackById(albumTrackId) : await resolveByIsrc(tags.isrc)
  } catch (e: any) {
    return { path: filePath, status: 'failed', changes: [], error: `lookup failed: ${e?.message || e}` }
  }
  // Deezer miss -> Qobuz fallback (#108); connected sessions only, exact-ISRC verified.
  if (!meta) meta = await resolveByIsrcQobuz(tags.isrc)
  if (!meta) {
    const tried = qobuzAuth.isLoggedIn() ? 'Deezer or Qobuz' : 'Deezer'
    return { path: filePath, status: 'failed', changes: [], error: `no ${tried} match for ISRC ${tags.isrc}` }
  }

  return applyMergeFromMeta(filePath, meta, fields, dryRun, { fillOnly: opts.replaceExisting !== true })
}
