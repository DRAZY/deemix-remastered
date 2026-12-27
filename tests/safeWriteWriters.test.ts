// Safe tag write (2.6.11): the MP3 and FLAC merge writers, the staged replace, the shared file holds and the
// refresh caller. Audio fixtures are real encoder output from safeWriteFixtures.ts.
import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import * as fs from 'fs'
import * as childProcess from 'child_process'
import { join, dirname, basename } from 'path'
import { MP3_CBR, MP3_VBR, FLAC_TONE } from './safeWriteFixtures'
const REPO = join(import.meta.dir, '..')
const NodeID3 = require(REPO + '/node_modules/node-id3')
mock.module('electron', () => ({
  app: { getPath: () => process.env.TMPDIR + '/deemix-probe', getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
const retagger = () => import(REPO + '/electron/services/retagger.ts')
const writer = async () => (await retagger()).applyMergeFromMeta as (file: string, meta: any, fields: any, dryRun: boolean, opts?: any) => Promise<any>
const internals = async () => { const m = (await retagger()).safeWriteInternals; if (!m) throw new Error('this implementation has no layout checks'); return m }
const mm = () => import(REPO + '/node_modules/music-metadata/lib/index.js')
console.log = () => {} // the downloader logs every tag it writes
const mac = process.platform === 'darwin'

// ---- fixtures: real encoder output ------------------------------------------------------------------------------------
const tmp = () => fs.mkdtempSync(join(process.env.TMPDIR!, 'sw2-'))
const MPEG = MP3_CBR                                       // libmp3lame, 128 kbps CBR, starts at its first frame
const frameLen = (b: Buffer, p: number) => Math.floor(144 * [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320][b[p + 2] >> 4] * 1000 / 44100) + ((b[p + 2] >> 1) & 1)
const F1 = frameLen(MPEG, 0)                               // length of the first MPEG frame
const STREAMINFO = FLAC_TONE.subarray(8, 42)
const flacWalk = (b: Buffer) => { const out: Array<{ type: number; data: Buffer }> = []; let o = 4; for (;;) { const h = b[o], len = b.readUIntBE(o + 1, 3); out.push({ type: h & 0x7f, data: b.subarray(o + 4, o + 4 + len) }); o += 4 + len; if (h & 0x80) break } return { blocks: out, audio: b.subarray(o) } }
const FLAC_AUDIO = flacWalk(FLAC_TONE).audio              // flac encoder output, frames 0..n
const crc8 = (b: Buffer) => { let c = 0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 7) & 0xff : (c << 1) & 0xff } return c }
/** Where frame number n starts in the real FLAC audio (header ff f8 c9 88 <n> <crc8>). */
const flacFrameStart = (n: number) => { for (let i = 0; i + 6 <= FLAC_AUDIO.length; i++) if (FLAC_AUDIO[i] === 0xff && FLAC_AUDIO[i + 1] === 0xf8 && FLAC_AUDIO[i + 4] === n && crc8(FLAC_AUDIO.subarray(i, i + 5)) === FLAC_AUDIO[i + 5]) return i; throw new Error('no frame ' + n) }
const FLAC_F1 = flacFrameStart(1)                          // byte length of FLAC frame 0
const block = (type: number, data: Buffer, last = false) => { const h = Buffer.alloc(4); h.writeUInt8((last ? 0x80 : 0) | type, 0); h.writeUIntBE(data.length, 1, 3); return Buffer.concat([h, data]) }
const u32le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const vorbis = (comments: Array<string | Buffer>, vendor: Buffer = Buffer.from('fixture vendor')) => { const cs = comments.map(c => Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8')); return Buffer.concat([u32le(vendor.length), vendor, u32le(cs.length), ...cs.flatMap(c => [u32le(c.length), c])]) }
const SI = block(0, STREAMINFO)
const flacFile = (comments: Array<string | Buffer>, extra: Buffer[] = [], audio: Buffer = FLAC_AUDIO) => Buffer.concat([Buffer.from('fLaC'), SI, ...extra, block(4, vorbis(comments), true), audio])
const PICTURE = Buffer.from('a-picture-block-that-must-come-through-untouched')

const INFO: any = { SNG_TITLE: 'Song', ART_NAME: 'Art', ARTISTS: [{ ART_NAME: 'Art' }, { ART_NAME: 'Guest' }], ALB_TITLE: 'Album', ALB_ART_NAME: 'Art', TRACK_NUMBER: 3, DISK_NUMBER: 1,
  ISRC: 'USX9P1234567', PHYSICAL_RELEASE_DATE: '2020-05-01', BPM: 120, DURATION: 201, _directGenres: ['Rock'], EXPLICIT_LYRICS: 0 }
const COVER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xff, 0xd9])
/** A file tagged by the app's own download writer (the same method a real download runs). */
async function appFile(file: string, metadataSettings?: any, info: any = INFO, more: any = {}) {
  const { Downloader } = await import(REPO + '/electron/services/downloader.ts'); const d: any = new Downloader()
  const opts = { embedArtwork: true, prefetchedCover: COVER, ...(metadataSettings ? { metadataSettings } : {}), ...more }
  if (file.endsWith('.mp3')) { fs.writeFileSync(file, MPEG); await d.tagFile(file, info, opts) }
  else { fs.writeFileSync(file, FLAC_TONE); await d.tagFlacFile(file, info, opts) }
}
type Fr = [id: string, body: Buffer, flags?: number]
const sync = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f])
const be32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const frame = (ver: number, [id, body, flags = 0]: Fr) => Buffer.concat([Buffer.from(id, 'latin1'), ver === 4 ? sync(body.length) : be32(body.length), Buffer.from([flags >> 8, flags & 0xff]), body])
function id3(ver: 3 | 4, frames: Fr[], o: { padding?: number; sizeDelta?: number; flags?: number; audio?: Buffer; revision?: number } = {}) {
  const body = Buffer.concat([...frames.map(f => frame(ver, f)), Buffer.alloc(o.padding || 0)])
  return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, ver, o.revision || 0, o.flags || 0]), sync(body.length + (o.sizeDelta || 0)), body, o.audio || MPEG])
}
const tx = (enc: 0 | 3, ...vals: string[]) => Buffer.concat([Buffer.from([enc]), Buffer.from(vals.join('\0'), enc === 3 ? 'utf8' : 'latin1')])
/** The test's own frame reader (not the code under test's). */
function framesOf(b: Buffer) {
  const ver = b[3]; const end = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)); const out: Array<{ id: string; flags: number; body: string }> = []
  for (let p = 10; p + 10 <= end && b[p] !== 0;) { const n = ver === 4 ? (((b[p + 4] & 0x7f) << 21) | ((b[p + 5] & 0x7f) << 14) | ((b[p + 6] & 0x7f) << 7) | (b[p + 7] & 0x7f)) : b.readUInt32BE(p + 4); out.push({ id: b.toString('latin1', p, p + 4), flags: b.readUInt16BE(p + 8), body: b.subarray(p + 10, p + 10 + n).toString('hex') }); p += 10 + n }
  return { ver, rev: b[4], end, frames: out }
}
const rawComments = (b: Buffer) => { const d = flacWalk(b).blocks.find(x => x.type === 4)!.data; let p = 4 + d.readUInt32LE(0); const n = d.readUInt32LE(p); p += 4; const out: Buffer[] = []; for (let i = 0; i < n; i++) { const l = d.readUInt32LE(p); p += 4; out.push(d.subarray(p, p + l)); p += l } return out }
const texts = (b: Buffer) => rawComments(b).map(c => c.toString())

const META: any = { title: 'New Title', artist: 'Art', album: 'Album', albumArtist: 'Art', trackNumber: '3', trackTotal: '12', discNumber: '1', isrc: 'USX9P1234567', upc: '0602500001400', label: 'New Label', copyright: '(C) 2020 Co', year: '2020', date: '2020-05-01', bpm: '120', genre: 'Rock', duration: '201', explicit: false, recordType: 'album', gain: '-8.1', source: 'deezer' }
const DEFAULTS = { albumBarcode: true, albumLabel: true, copyright: true, releaseType: true } // RetagView's default-on fields
const others = (file: string) => fs.readdirSync(dirname(file)).filter(n => n !== basename(file))
const flat = (res: any) => res.changes.map((c: any) => `${c.field}${c.tag ? `[${c.tag}]` : ''}:${c.from}->${c.to}`)
/** A refusal or failure: says why, leaves the file byte for byte, leaves nothing behind. */
function expectUntouched(res: any, file: string, before: Buffer, reason: RegExp, code?: string, siblings: string[] = []) {
  expect(res.status).toBe('failed'); expect(res.changes.length).toBe(0)
  expect(res.error).toMatch(reason)
  if (code) expect(res.refusal).toBe(code)
  expect(fs.readFileSync(file).equals(before)).toBe(true)
  expect(others(file).sort()).toEqual([...siblings].sort())
}
const refusedBoth = async (file: string, bytes: Buffer, fields: any, code: string, meta: any = META) => {
  const apply = await writer(); fs.writeFileSync(file, bytes); const siblings = others(file)
  for (const dry of [true, false]) expectUntouched(await apply(file, meta, fields, dry), file, bytes, /^Not changed: /, code, siblings)
}

// ---- ordinary files still write -------------------------------------------------------------------------------------
test('ordinary: an MP3 from the app\'s own download writer (default settings) is updated; every other frame and the audio are untouched', async () => {
  const apply = await writer(); const file = join(tmp(), 'app.mp3'); await appFile(file); fs.chmodSync(file, 0o640)
  const before = fs.readFileSync(file); const was = framesOf(before)
  expect(was.ver).toBe(3); expect(was.frames.map(f => f.id)).toContain('APIC')
  const pre = await apply(file, META, { ...DEFAULTS, title: true }, true)
  expect(pre.status).toBe('preview'); expect(fs.readFileSync(file).equals(before)).toBe(true); expect(others(file)).toEqual([])
  const res = await apply(file, META, { ...DEFAULTS, title: true }, false)
  expect(res.status).toBe('updated'); expect(res.changes).toEqual(pre.changes)
  const after = fs.readFileSync(file); const now = framesOf(after)
  expect(after.subarray(now.end).equals(MPEG)).toBe(true)
  const changed = new Set(['TIT2', 'TPUB', 'TCOP'])
  expect(now.frames.filter(f => !changed.has(f.id) && f.id !== 'TXXX')).toEqual(was.frames.filter(f => !changed.has(f.id) && f.id !== 'TXXX'))
  const tags = NodeID3.read(file)
  expect({ title: tags.title, label: tags.publisher, copyright: tags.copyright, artist: tags.artist, image: [...tags.image.imageBuffer] }).toEqual({ title: 'New Title', label: 'New Label', copyright: '(C) 2020 Co', artist: 'Art, Guest', image: [...COVER] })
  expect(tags.userDefinedText.map((e: any) => `${e.description}=${e.value}`)).toContain('RELEASETYPE=Album')
  expect(fs.statSync(file).mode & 0o777).toBe(0o640); expect(others(file)).toEqual([])
  expect((await apply(file, META, { ...DEFAULTS, title: true }, false)).status).toBe('skipped')
})

test('ordinary: a FLAC from the app\'s own download writer is updated; picture, other comments and audio are untouched', async () => {
  const apply = await writer(); const file = join(tmp(), 'app.flac'); await appFile(file)
  const before = fs.readFileSync(file); const was = flacWalk(before)
  expect(was.blocks.map(b => b.type)).toEqual([0, 4, 6])
  expect((await apply(file, META, { ...DEFAULTS, title: true }, false)).status).toBe('updated')
  const after = fs.readFileSync(file); const now = flacWalk(after)
  expect(now.audio.equals(FLAC_AUDIO)).toBe(true)
  expect(now.blocks.filter(b => b.type !== 4).map(b => b.data.toString('hex'))).toEqual(was.blocks.filter(b => b.type !== 4).map(b => b.data.toString('hex')))
  expect(texts(after)).toContain('TITLE=New Title'); expect(texts(after)).toContain('COPYRIGHT=(C) 2020 Co'); expect(texts(after)).toContain('RELEASETYPE=Album')
  const keep = (l: string[]) => l.filter(c => !/^(TITLE|LABEL|COPYRIGHT|BARCODE|RELEASETYPE|MUSICBRAINZ_ALBUMTYPE)=/.test(c))
  expect(keep(texts(after))).toEqual(keep(texts(before))); expect(others(file)).toEqual([])
})

test('ordinary: encoder output as it comes (FLAC with empty padding, VBR MP3, untagged MP3) and the app\'s "null separator" MP3 all write', async () => {
  const apply = await writer(); const dir = tmp()
  const f = join(dir, 'enc.flac'); fs.writeFileSync(f, FLAC_TONE)                      // has an 8,192-byte zero PADDING block
  expect((await apply(f, META, { title: true }, false)).status).toBe('updated')
  expect(flacWalk(fs.readFileSync(f)).audio.equals(FLAC_AUDIO)).toBe(true); expect(texts(fs.readFileSync(f))).toContain('TITLE=New Title')
  const v = join(dir, 'vbr.mp3'); fs.writeFileSync(v, id3(3, [['TIT2', tx(0, 'Old')]], { audio: MP3_VBR }))
  expect((await apply(v, META, { title: true }, false)).status).toBe('updated')
  expect(fs.readFileSync(v).subarray(framesOf(fs.readFileSync(v)).end).equals(MP3_VBR)).toBe(true)
  const bare = join(dir, 'bare.mp3'); fs.writeFileSync(bare, MPEG)
  expect((await apply(bare, META, { title: true }, false)).status).toBe('updated')
  expect(fs.readFileSync(bare).subarray(framesOf(fs.readFileSync(bare)).end).equals(MPEG)).toBe(true); expect(NodeID3.read(bare).title).toBe('New Title')
  const nul = join(dir, 'nul.mp3'); await appFile(nul, { useNullSeparator: true })
  const artist = framesOf(fs.readFileSync(nul)).frames.find(x => x.id === 'TPE1')!
  expect(Buffer.from(artist.body, 'hex').includes(Buffer.from([0, 0]))).toBe(true)
  expect((await apply(nul, META, DEFAULTS, false)).status).toBe('updated')
  expect(framesOf(fs.readFileSync(nul)).frames.find(x => x.id === 'TPE1')).toEqual(artist); expect(NodeID3.read(nul).publisher).toBe('New Label')
})

test('ordinary: the app\'s two-genre FLAC can have its genre changed (each comment is tracked by identity, not by its text)', async () => {
  const apply = await writer(); const file = join(tmp(), 'genres.flac'); await appFile(file, undefined, { ...INFO, _directGenres: ['Rock', 'Jazz'] })
  expect(texts(fs.readFileSync(file)).filter(c => c.startsWith('GENRE='))).toEqual(['GENRE=Rock', 'GENRE=Jazz'])
  const res = await apply(file, META, { genre: true }, false)
  expect(res.status).toBe('updated'); expect(flat(res)).toEqual(['genre:Rock; Jazz->Rock'])
  expect(texts(fs.readFileSync(file)).filter(c => c.startsWith('GENRE='))).toEqual(['GENRE=Rock'])
  expect(flacWalk(fs.readFileSync(file)).audio.equals(FLAC_AUDIO)).toBe(true)
})

// ---- untouched tags ---------------------------------------------------------------------------------------------------
test('untouched tags, ID3v2.3 from another tagger: compilation flag, sort and vendor frames, duplicates, two comments and a read-only flag all survive', async () => {
  const apply = await writer(); const file = join(tmp(), 'v3.mp3')
  const frames: Fr[] = [['TIT2', tx(0, 'Old')], ['TALB', tx(0, 'Album')], ['TPE1', tx(0, 'Art'), 0x2000], ['TCMP', tx(0, '1')], ['TSO2', tx(0, 'Sort')], ['XAAA', Buffer.from('opaque')],
    ['TCON', tx(0, 'Jazz')], ['TCON', tx(0, 'Soul')], ['COMM', Buffer.concat([Buffer.from([0]), Buffer.from('eng\0first')])], ['COMM', Buffer.concat([Buffer.from([0]), Buffer.from('eng\0second')])]]
  fs.writeFileSync(file, id3(3, frames, { padding: 64 })); const was = framesOf(fs.readFileSync(file))
  expect((await apply(file, META, DEFAULTS, false)).status).toBe('updated')
  const after = fs.readFileSync(file); const now = framesOf(after)
  expect(now.ver).toBe(3); expect(now.frames.slice(0, was.frames.length)).toEqual(was.frames)
  expect(now.frames.slice(was.frames.length).map(f => f.id).sort()).toEqual(['TCOP', 'TPUB', 'TXXX', 'TXXX', 'TXXX'])
  expect(after.subarray(now.end).equals(MPEG)).toBe(true)
})

test('untouched tags, ID3v2.4: "AC/DC" stays one artist, multi-values stay separate, the tag stays v2.4', async () => {
  const apply = await writer(); const { parseBuffer } = await mm(); const file = join(tmp(), 'v4.mp3')
  const frames: Fr[] = [['TIT2', tx(3, 'Old')], ['TALB', tx(3, 'Album')], ['TPE1', tx(3, 'AC/DC')], ['TPE2', tx(3, 'One', 'Two')], ['TCON', tx(3, 'Jazz', 'Soul'), 0x1000], ['TDRC', tx(3, '2020-05-01')], ['TXXX', tx(3, 'NOTE', 'x'.repeat(300))]]
  fs.writeFileSync(file, id3(4, frames)); const before = fs.readFileSync(file); const was = framesOf(before)
  const artists = async (b: Buffer) => (await parseBuffer(b, { mimeType: 'audio/mpeg' }, { duration: false })).common.artists
  expect(await artists(before)).toEqual(['AC/DC'])
  const long = ('(C) ' + 'long copyright line '.repeat(12)).trim()                      // a new frame well over 127 bytes
  const res = await apply(file, { ...META, artist: 'AC/DC', copyright: long }, { ...DEFAULTS, artist: true }, false)
  expect(res.status).toBe('updated'); expect(res.unchanged).toContain('artist')
  const after = fs.readFileSync(file); const now = framesOf(after)
  expect(now.ver).toBe(4); expect(now.frames.slice(0, was.frames.length)).toEqual(was.frames)
  expect(await artists(after)).toEqual(['AC/DC'])
  const common = (await parseBuffer(after, { mimeType: 'audio/mpeg' }, { duration: false })).common
  expect({ label: common.label, barcode: common.barcode, genre: common.genre, copyright: common.copyright }).toEqual({ label: ['New Label'], barcode: '0602500001400', genre: ['Jazz', 'Soul'], copyright: long })
  expect(now.frames.slice(was.frames.length).map(f => f.id).sort()).toEqual(['TCOP', 'TPUB', 'TXXX', 'TXXX', 'TXXX'])
  expect(after.subarray(now.end).equals(MPEG)).toBe(true)
})

test('untouched tags: a v2.4 file is refused only for Year and Date, and a duplicated frame is refused only when it is the one being changed', async () => {
  const apply = await writer(); const dir = tmp()
  await refusedBoth(join(dir, 'v4.mp3'), id3(4, [['TIT2', tx(3, 'Old')], ['TDRC', tx(3, '1999')]]), { year: true, date: true }, 'ID3V24_DATE')
  const dupBytes = id3(3, [['TIT2', tx(0, 'Old')], ['TPUB', tx(0, 'One')], ['TPUB', tx(0, 'Two')]])
  const dup = join(dir, 'dup.mp3'); await refusedBoth(dup, dupBytes, { albumLabel: true }, 'DUPLICATE')
  expect((await apply(dup, META, { title: true }, false)).status).toBe('updated')
  expect(framesOf(fs.readFileSync(dup)).frames.filter(f => f.id === 'TPUB')).toEqual(framesOf(dupBytes).frames.filter(f => f.id === 'TPUB'))
})

test('untouched tags, FLAC: a comment that is not valid UTF-8, the vendor string and every other block keep their bytes', async () => {
  const apply = await writer(); const file = join(tmp(), 'f.flac')
  const odd = Buffer.concat([Buffer.from('COMMENT=caf'), Buffer.from([0xe9])])
  const vendor = Buffer.concat([Buffer.from('vend'), Buffer.from([0xfe])])
  fs.writeFileSync(file, Buffer.concat([Buffer.from('fLaC'), SI, block(2, Buffer.from('app-block')), block(4, vorbis(['TITLE=Old', odd, 'ARTIST=One', 'ARTIST=Two'], vendor)), block(1, Buffer.alloc(64)), block(6, PICTURE, true), FLAC_AUDIO]))
  expect((await apply(file, META, { title: true, albumLabel: true }, false)).status).toBe('updated')
  const after = fs.readFileSync(file); const now = flacWalk(after)
  expect(rawComments(after).map(c => c.toString('hex'))).toEqual([odd, Buffer.from('ARTIST=One'), Buffer.from('ARTIST=Two'), Buffer.from('TITLE=New Title'), Buffer.from('LABEL=New Label')].map(c => c.toString('hex')))
  expect(now.blocks.find(b => b.type === 4)!.data.subarray(4, 9).equals(vendor)).toBe(true)
  expect(now.blocks.filter(b => b.type !== 4).map(b => `${b.type}:${b.data.toString('latin1')}`)).toEqual([`0:${STREAMINFO.toString('latin1')}`, '2:app-block', `6:${PICTURE.toString('latin1')}`])
  expect(now.audio.equals(FLAC_AUDIO)).toBe(true)
})

// ---- high 1: lengths that swallow audio -------------------------------------------------------------------------------
test('swallowed audio, MP3: a label frame whose length takes in the first audio frame is refused when it is replaced, and copied whole when it is not', async () => {
  const apply = await writer(); const dir = tmp()
  // TPUB claims its text plus the first MPEG frame; the tag length agrees; the second frame sits where the tag ends.
  const text = tx(0, 'Old Label'); const swallowed = Buffer.concat([text, MPEG.subarray(0, F1)])
  const tag = Buffer.concat([frame(3, ['TIT2', tx(0, 'Old')]), frame(3, ['TPUB', swallowed])])
  const bytes = Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0]), sync(tag.length), tag, MPEG.subarray(F1)])
  const file = join(dir, 'a.mp3'); await refusedBoth(file, bytes, DEFAULTS, 'HIDDEN_AUDIO')
  // Not replacing that frame loses nothing: it is copied with the audio still inside it.
  expect((await apply(file, META, { title: true }, false)).status).toBe('updated')
  const after = fs.readFileSync(file)
  expect(after.includes(MPEG.subarray(0, F1))).toBe(true); expect(after.subarray(framesOf(after).end).equals(MPEG.subarray(F1))).toBe(true)
})

test('swallowed audio, FLAC: padding, a comment, or any block that takes in the first audio frame is refused', async () => {
  const dir = tmp(); const frame0 = FLAC_AUDIO.subarray(0, FLAC_F1), rest = FLAC_AUDIO.subarray(FLAC_F1)
  // The final PADDING block's length is one frame too long.
  await refusedBoth(join(dir, 'pad.flac'), Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old'])), block(1, Buffer.concat([Buffer.alloc(64), frame0]), true), rest]), { title: true }, 'FLAC_PADDING')
  // The LABEL comment (and the block around it) is one frame too long, and LABEL is being replaced.
  await refusedBoth(join(dir, 'label.flac'), Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old', Buffer.concat([Buffer.from('LABEL=Old'), frame0])]), true), rest]), { albumLabel: true }, 'AUDIO_START')
  // The same with the audio itself intact: only the scan of what would be discarded can see it.
  await refusedBoth(join(dir, 'copy.flac'), flacFile(['TITLE=Old', Buffer.concat([Buffer.from('LABEL=Old'), frame0])]), { albumLabel: true }, 'HIDDEN_AUDIO')
  // A block that is copied, not dropped, but leaves the audio starting at frame 1.
  await refusedBoth(join(dir, 'app.flac'), Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old'])), block(2, Buffer.concat([Buffer.from('app'), frame0]), true), rest]), { title: true }, 'AUDIO_START')
  // Padding that is not empty, with the audio intact.
  await refusedBoth(join(dir, 'dirty.flac'), Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old'])), block(1, Buffer.from([0, 0, 7, 0]), true), FLAC_AUDIO]), { title: true }, 'FLAC_PADDING')
})

test('audio proof: one frame header is not enough for MP3; a FLAC frame needs a valid checksum and number 0', async () => {
  const dir = tmp(); const TAG: Fr[] = [['TIT2', tx(0, 'Old')]]
  const junk = Buffer.alloc(900, 0x41)
  await refusedBoth(join(dir, 'one.mp3'), id3(3, TAG, { audio: Buffer.concat([MPEG.subarray(0, F1), junk]) }), { title: true }, 'AUDIO_START')        // a first frame, then not audio
  await refusedBoth(join(dir, 'hdr.mp3'), id3(3, TAG, { audio: Buffer.concat([MPEG.subarray(0, 4), junk]) }), { title: true }, 'AUDIO_START')         // four header bytes only
  const f48 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x94, 0x00]), Buffer.alloc(380, 9)])                                                       // a 48 kHz frame: 384 bytes
  await refusedBoth(join(dir, 'mix.mp3'), id3(3, TAG, { audio: Buffer.concat([MPEG.subarray(0, F1), f48, f48, f48]) }), { title: true }, 'AUDIO_START') // chains, but is another stream
  const badCrc = Buffer.from(FLAC_AUDIO); badCrc[5] ^= 0x55
  await refusedBoth(join(dir, 'crc.flac'), flacFile(['TITLE=Old'], [], badCrc), { title: true }, 'AUDIO_START')
  const badSync = Buffer.from(FLAC_AUDIO); badSync[1] = 0xfa; badSync[5] = crc8(badSync.subarray(0, 5))    // checksum right, sync wrong
  await refusedBoth(join(dir, 'sync.flac'), flacFile(['TITLE=Old'], [], badSync), { title: true }, 'AUDIO_START')
  await refusedBoth(join(dir, 'two.flac'), flacFile(['TITLE=Old'], [], Buffer.from([0xff, 0xf8, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41])), { title: true }, 'AUDIO_START') // two sync bytes only
  await refusedBoth(join(dir, 'f1.flac'), flacFile(['TITLE=Old'], [], FLAC_AUDIO.subarray(FLAC_F1)), { title: true }, 'AUDIO_START')                  // starts at frame 1
})

// ---- boundaries (from v1) ---------------------------------------------------------------------------------------------
const TAG: Fr[] = [['TIT2', tx(0, 'Old')], ['TALB', tx(0, 'Album')]]
const badMp3: Array<[string, Buffer, string]> = [
  ['a tag length that runs one frame into the audio', id3(3, TAG, { sizeDelta: F1 }), 'ID3_LENGTH'],
  ['a tag length that stops short of its last frame', id3(3, TAG, { sizeDelta: -5 }), 'ID3_LENGTH'],
  ['a frame that claims to be longer than the tag', Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0]), sync(14), Buffer.from('TIT2'), be32(300), Buffer.from([0, 0]), tx(0, 'Old'), MPEG]), 'ID3_LENGTH'],
  ['padding that is not empty', Buffer.concat([id3(3, TAG, { padding: 32, audio: Buffer.alloc(0) }).subarray(0, -1), Buffer.from([7]), MPEG]), 'ID3_LENGTH'],
  ['a tag size that is not a synchsafe number', (() => { const b = Buffer.from(id3(3, TAG)); b[8] |= 0x80; return b })(), 'ID3_LENGTH'],
  ['a v2.4 frame size that is not a synchsafe number', (() => { const b = Buffer.from(id3(4, [['TIT2', tx(3, 'Old')]])); b[10 + 7] |= 0x80; return b })(), 'ID3_LENGTH'],
  ['bytes between the tag and the audio', id3(3, TAG, { audio: Buffer.concat([Buffer.alloc(16, 0x41), MPEG]) }), 'AUDIO_START'],
  ['a second tag after the first', id3(3, TAG, { audio: id3(3, [['TALB', tx(0, 'Other')]]) }), 'AUDIO_START'],
  ['an ID3v2.2 tag', Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 2, 0, 0, 0, 0, 0, 10]), Buffer.from('TT2\0\0\x04\0Old'), MPEG]), 'ID3_VERSION'],
  ['an unsynchronised tag', id3(3, TAG, { flags: 0x80 }), 'ID3_FLAGS'],
  ['a tag revision node-id3 cannot read', id3(4, [['TIT2', tx(3, 'Old')]], { revision: 1 }), 'ID3_VERSION'],
  ['a tag that is not at the start', Buffer.concat([Buffer.alloc(8, 0x41), id3(3, TAG)]), 'NOT_MP3'],
  ['a tag in the middle of the audio', Buffer.concat([MPEG.subarray(0, F1 * 4), id3(3, TAG, { audio: MPEG.subarray(F1 * 4) })]), 'ID3_PLACE'],
  ['chapter marks', id3(3, [...TAG, ['CHAP', Buffer.concat([Buffer.from('ch1\0'), be32(0), be32(1000), be32(138), be32(5000)])]]), 'CHAPTERS']
]
for (const [name, bytes, code] of badMp3) {
  test(`boundary, MP3 with ${name}: refused in preview and in write, file byte-identical`, async () => { await refusedBoth(join(tmp(), 'b.mp3'), bytes, DEFAULTS, code) })
}
const badFlac: Array<[string, Buffer, string]> = [
  ['a comment block that swallows 100 bytes of audio', Buffer.concat([Buffer.from('fLaC'), SI, block(4, Buffer.concat([vorbis(['TITLE=Old']), FLAC_AUDIO.subarray(0, 100)]), true), FLAC_AUDIO.subarray(100)]), 'FLAC_DAMAGED'],
  ['two comment blocks', Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old'])), block(4, vorbis(['BARCODE=1']), true), FLAC_AUDIO]), 'FLAC_COMMENTS'],
  ['no last-block marker', Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old'])), FLAC_AUDIO]), 'FLAC_DAMAGED'],
  ['a block longer than the file', Buffer.concat([Buffer.from('fLaC'), SI, Buffer.from([0x84, 0x0f, 0xff, 0xff]), vorbis(['TITLE=Old'])]), 'FLAC_DAMAGED'],
  ['bytes between the metadata and the audio', Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old']), true), Buffer.alloc(16, 0x41), FLAC_AUDIO]), 'AUDIO_START'],
  ['metadata that does not begin with STREAMINFO', Buffer.concat([Buffer.from('fLaC'), block(4, vorbis(['TITLE=Old'])), block(0, STREAMINFO, true), FLAC_AUDIO]), 'FLAC_DAMAGED'],
  ['a second STREAMINFO', Buffer.concat([Buffer.from('fLaC'), SI, block(0, STREAMINFO), block(4, vorbis(['TITLE=Old']), true), FLAC_AUDIO]), 'FLAC_DAMAGED'],
  ['a comment whose length runs past the block', Buffer.concat([Buffer.from('fLaC'), SI, block(4, Buffer.concat([u32le(1), Buffer.from('v'), u32le(1), u32le(500), Buffer.from('TITLE=Old')]), true), FLAC_AUDIO]), 'FLAC_DAMAGED']
]
for (const [name, bytes, code] of badFlac) {
  test(`boundary, FLAC with ${name}: refused in preview and in write, file byte-identical`, async () => { await refusedBoth(join(tmp(), 'b.flac'), bytes, { albumLabel: true }, code) })
}

// ---- medium 7: frame flags ----------------------------------------------------------------------------------------------
test('frame flags: a compressed, grouped or length-prefixed frame of the kind being written is refused; a read-only one is refused only when it is the target', async () => {
  const apply = await writer(); const dir = tmp()
  const barcode = tx(3, 'BARCODE', '111')
  for (const [name, flags] of [['compressed', 0x0008], ['length-prefixed', 0x0001], ['grouped', 0x0040], ['encrypted', 0x0004]] as const) {
    await refusedBoth(join(dir, `${name}.mp3`), id3(4, [['TIT2', tx(3, 'Old')], ['TXXX', barcode, flags]]), { albumBarcode: true }, 'FRAME_PACKED')
  }
  await refusedBoth(join(dir, 'v3.mp3'), id3(3, [['TIT2', tx(0, 'Old')], ['TPUB', tx(0, 'Old'), 0x0080]]), { albumLabel: true }, 'FRAME_PACKED')
  await refusedBoth(join(dir, 'ro.mp3'), id3(4, [['TIT2', tx(3, 'Old')], ['TPUB', tx(3, 'Old'), 0x1000]]), { albumLabel: true }, 'FRAME_READ_ONLY')
  // The same flagged frames are no obstacle to a title: they are copied as they are.
  const ok = join(dir, 'ok.mp3'); const bytes = id3(4, [['TIT2', tx(3, 'Old')], ['TXXX', barcode, 0x0008], ['TPUB', tx(3, 'Old'), 0x1000]]); fs.writeFileSync(ok, bytes)
  expect((await apply(ok, META, { title: true }, false)).status).toBe('updated')
  expect(framesOf(fs.readFileSync(ok)).frames.slice(1)).toEqual(framesOf(bytes).frames.slice(1))
})

// ---- medium 9: numbers and second names ---------------------------------------------------------------------------------
test('numbers, MP3: TRCK and TPOS are built once, the unselected half is kept as written, and each half is reported on its own', async () => {
  const apply = await writer(); const dir = tmp(); let i = 0
  const run = async (tags: any, fields: any, meta: any = META) => { const f = join(dir, `${i++}.mp3`); fs.writeFileSync(f, MPEG); NodeID3.write({ title: 'Old', ...tags }, f); const res = await apply(f, meta, fields, false); const t = NodeID3.read(f); return { status: res.status, changes: flat(res), trck: t.trackNumber, tpos: t.partOfSet } }
  expect(await run({ trackNumber: '1/12' }, { trackNumber: true })).toEqual({ status: 'updated', changes: ['trackNumber:1->3'], trck: '3/12', tpos: undefined })
  expect(await run({ trackNumber: '5/10' }, { trackNumber: true, trackTotal: true })).toEqual({ status: 'updated', changes: ['trackNumber:5->3', 'trackTotal:10->12'], trck: '3/12', tpos: undefined })
  expect(await run({ trackNumber: '5' }, { trackTotal: true })).toEqual({ status: 'updated', changes: ['trackTotal:null->12'], trck: '5/12', tpos: undefined })
  expect(await run({}, { trackNumber: true, trackTotal: true })).toEqual({ status: 'updated', changes: ['trackNumber:null->3', 'trackTotal:null->12'], trck: '3/12', tpos: undefined })
  expect(await run({ trackNumber: '3/ 09' }, { trackNumber: true, title: true })).toMatchObject({ changes: ['title:Old->New Title'], trck: '3/ 09' })
  expect((await run({}, { trackTotal: true, title: true })).trck).toBeUndefined()                         // a total is never stored without its number
  expect(await run({ partOfSet: '2/3' }, { discNumber: true })).toEqual({ status: 'updated', changes: ['discNumber:2->1'], trck: undefined, tpos: '1/3' })
  const odd = join(dir, 'odd.mp3'); fs.writeFileSync(odd, MPEG); NodeID3.write({ trackNumber: '5/10/bonus' }, odd)
  const before = fs.readFileSync(odd)
  expectUntouched(await apply(odd, META, { trackNumber: true }, false), odd, before, /^Not changed: /, 'NUMBER_FORM', others(odd))
})

test('numbers, FLAC: a combined "n/total" keeps its other half, and every tag that states the total is updated and reported', async () => {
  const apply = await writer(); const dir = tmp(); let i = 0
  const run = async (comments: string[], fields: any) => { const f = join(dir, `${i++}.flac`); fs.writeFileSync(f, flacFile(['TITLE=Old', ...comments])); const res = await apply(f, META, fields, false); return { changes: flat(res), now: texts(fs.readFileSync(f)).filter(c => !c.startsWith('TITLE=')) } }
  expect(await run(['TRACKNUMBER=1/12'], { trackNumber: true })).toEqual({ changes: ['trackNumber:1->3'], now: ['TRACKNUMBER=3/12'] })
  expect(await run(['DISCNUMBER=2/3'], { discNumber: true })).toEqual({ changes: ['discNumber:2->1'], now: ['DISCNUMBER=1/3'] })
  expect(await run(['TRACKNUMBER=3', 'TOTALTRACKS=10', 'tracktotal=10'], { trackTotal: true })).toEqual({ changes: ['trackTotal[TOTALTRACKS]:10->12', 'trackTotal:10->12'], now: ['TRACKNUMBER=3', 'TOTALTRACKS=12', 'tracktotal=12'] })
  expect(await run(['TRACKNUMBER=5/10'], { trackNumber: true, trackTotal: true })).toEqual({ changes: ['trackNumber:5->3', 'trackTotal[TRACKNUMBER]:10->12'], now: ['TRACKNUMBER=3/12'] })
  expect(await run([], { trackNumber: true, trackTotal: true, discNumber: true })).toEqual({ changes: ['trackNumber:null->3', 'discNumber:null->1', 'trackTotal:null->12'], now: ['TRACKNUMBER=3', 'DISCNUMBER=1', 'TRACKTOTAL=12'] })
  const two = join(dir, 'two.flac'); await refusedBoth(two, flacFile(['TRACKNUMBER=1', 'TRACKNUMBER=5']), { trackNumber: true }, 'DUPLICATE')
})

test('second names: a release type that differs only under its MusicBrainz name is reported, never changed unseen', async () => {
  const apply = await writer(); const dir = tmp()
  const m = join(dir, 'a.mp3'); fs.writeFileSync(m, MPEG); NodeID3.write({ title: 'Old', userDefinedText: [{ description: 'RELEASETYPE', value: 'Album' }, { description: 'MusicBrainz Album Type', value: 'Live' }] }, m)
  const alias = () => NodeID3.read(m).userDefinedText.find((e: any) => e.description === 'MusicBrainz Album Type').value
  expect(flat(await apply(m, META, { albumLabel: true }, false))).toEqual(['albumLabel:null->New Label']); expect(alias()).toBe('Live')   // not selected: not touched
  const res = await apply(m, META, { releaseType: true, title: true }, true)
  expect(flat(res)).toEqual(['title:Old->New Title', 'releaseType[MusicBrainz Album Type]:Live->Album']); expect(res.unchanged).toEqual(['releaseType'])
  await apply(m, META, { releaseType: true }, false); expect(alias()).toBe('Album')
  const f = join(dir, 'a.flac'); fs.writeFileSync(f, flacFile(['RELEASETYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=live']))
  expect(flat(await apply(f, META, { releaseType: true }, false))).toEqual(['releaseType[MUSICBRAINZ_ALBUMTYPE]:live->Album'])
  expect(texts(fs.readFileSync(f))).toEqual(['RELEASETYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=Album'])
})

// ---- high 2 (v1): a failed write never costs the file -----------------------------------------------------------------
const real = { writeSync: fs.writeSync, writeFileSync: fs.writeFileSync, fsyncSync: fs.fsyncSync, renameSync: fs.renameSync, openSync: fs.openSync, closeSync: fs.closeSync, unlinkSync: fs.unlinkSync, readFileSync: fs.readFileSync }
let fault: null | 'EIO' | 'ENOSPC' | 'FSYNC' | 'RENAME' | 'FLIP_HEAD' | 'FLIP_AUDIO' | 'EXTRA' | 'ZERO' = null
let budget = 0
let zeroWrites = 0
let beforeCommit: null | (() => void) = null       // runs once, just before the staged copy is flushed
let renameErrors: string[] = []                    // error codes to throw from the next renames, in order
let renameCalls = 0
let openFlags: any[] = []
let unlinked: string[] = []
const err = (code: string) => Object.assign(new Error(`${code}: injected`), { code })
spyOn(fs, 'writeFileSync').mockImplementation(((p: any, data: any, o: any) => {
  if (fault !== 'EIO' && fault !== 'ENOSPC') return real.writeFileSync(p, data, o)
  const fd = real.openSync(p, 'w'); if (fault === 'ENOSPC') real.writeSync(fd, Buffer.from(data).subarray(0, 37)); real.closeSync(fd); throw err(fault)
}) as any)
spyOn(fs, 'writeSync').mockImplementation(((fd: number, b: Buffer, off: number, len: number, pos?: number) => {
  if (fault === 'EIO') throw err('EIO')
  if (fault === 'ZERO') { if (++zeroWrites > 50) throw err('LOOPING'); return 0 }
  if (fault === 'ENOSPC') { if (budget <= 0) throw err('ENOSPC'); const n = Math.min(len, budget); budget -= n; return real.writeSync(fd, b, off, n, pos as any) }
  if ((fault === 'FLIP_HEAD' && pos === 0) || (fault === 'FLIP_AUDIO' && (pos || 0) > 0)) { const copy = Buffer.from(b.subarray(off, off + len)); copy[Math.min(40, len - 1)] ^= 0xff; return real.writeSync(fd, copy, 0, len, pos as any) }
  return real.writeSync(fd, b, off, len, pos as any)
}) as any)
spyOn(fs, 'fsyncSync').mockImplementation(((fd: number) => {
  if (fault === 'FSYNC') throw err('EIO')
  if (fault === 'EXTRA') real.writeSync(fd, Buffer.from('stray bytes'), 0, 11, fs.fstatSync(fd).size)
  const hook = beforeCommit; beforeCommit = null; hook?.()
  return real.fsyncSync(fd)
}) as any)
let onRenameRefused: null | (() => void) = null
spyOn(fs, 'renameSync').mockImplementation(((a: any, b: any) => { renameCalls++; if (fault === 'RENAME') throw err('EPERM'); const code = renameErrors.shift(); if (code) { const hook = onRenameRefused; onRenameRefused = null; hook?.(); throw err(code) } return real.renameSync(a, b) }) as any)
spyOn(fs, 'openSync').mockImplementation(((p: any, flags: any, mode: any) => {
  if (typeof p === 'string' && /\.dmx-[^/]+\/new$/.test(p)) openFlags.push(flags)
  return real.openSync(p, flags, mode)
}) as any)
spyOn(fs, 'unlinkSync').mockImplementation(((p: any) => { unlinked.push(String(p)); return real.unlinkSync(p) }) as any)
{ const cjs = require('fs'); for (const k of ['writeFileSync', 'writeSync', 'fsyncSync', 'renameSync'] as const) if (cjs[k] !== (fs as any)[k]) cjs[k] = (fs as any)[k] }
afterEach(() => { fault = null; zeroWrites = 0; beforeCommit = null; renameErrors = []; renameCalls = 0; openFlags = []; unlinked = []; onRenameRefused = null })

const stageOf = (file: string) => join(dirname(file), fs.readdirSync(dirname(file)).find(n => n.startsWith('.dmx-'))!, 'new')
const faults = { EIO: 'the disk fails on the first write', ENOSPC: 'the disk fills after 37 bytes', FSYNC: 'the flush fails', RENAME: 'the rename is refused every time', FLIP_HEAD: 'a byte of the new tags lands wrong without any error', FLIP_AUDIO: 'a byte of the audio lands wrong without any error', EXTRA: 'stray bytes land after the audio', ZERO: 'the disk accepts no bytes' } as const
for (const kind of Object.keys(faults) as Array<keyof typeof faults>) {
  for (const ext of ['mp3', 'flac']) {
    test(`failed write, ${ext}, ${faults[kind]}: reported as failed, the original is intact, nothing is left behind`, async () => {
      const apply = await writer(); const file = join(tmp(), `x.${ext}`); await appFile(file); const before = fs.readFileSync(file)
      fault = kind; budget = 37
      const res = await apply(file, META, { ...DEFAULTS, title: true }, false)
      fault = null
      expectUntouched(res, file, before, /left as it was/)
      expect(res.error).not.toContain(dirname(file))                                    // a failure never quotes the path
      expect(zeroWrites).toBeLessThanOrEqual(1)                                         // a write that makes no progress is not retried forever
    })
  }
}

test('staging: the copy is made exclusively in a private folder, flushed and read back before the rename, and the folder is gone afterwards', async () => {
  const apply = await writer(); const file = join(tmp(), 'o.mp3'); await appFile(file)
  const order: string[] = []; let stageDirMode = 0
  const rd = spyOn(fs, 'readSync'); beforeCommit = () => { order.push('flush'); stageDirMode = fs.statSync(dirname(stageOf(file))).mode & 0o777 }
  expect((await apply(file, META, { title: true }, false)).status).toBe('updated')
  const reads = rd.mock.calls.length; rd.mockRestore()
  expect(order).toEqual(['flush']); expect(reads).toBeGreaterThan(0); expect(renameCalls).toBe(1)
  expect(openFlags.length).toBe(1); expect(openFlags[0] & fs.constants.O_EXCL).toBe(fs.constants.O_EXCL); expect(openFlags[0] & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW)
  expect(stageDirMode).toBe(0o700); expect(others(file)).toEqual([])
})

test('staging: a staged copy that is swapped for another file or a link before the rename is never published, and is not removed', async () => {
  const apply = await writer(); const dir = tmp()
  const a = join(dir, 'a.mp3'); await appFile(a); const before = fs.readFileSync(a)
  // During a retry, something replaces the staged file with its own.
  renameErrors = ['EBUSY']; onRenameRefused = () => { const s = stageOf(a); real.unlinkSync(s); real.writeFileSync(s, 'seven b') }
  let res = await apply(a, META, { title: true }, false)
  expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'STAGE_CHANGED' }); expect(fs.readFileSync(a).equals(before)).toBe(true)
  expect(fs.readFileSync(stageOf(a)).toString()).toBe('seven b')                          // not ours: left alone
  fs.rmSync(dirname(stageOf(a)), { recursive: true })
  // Before the first rename, the staged name is turned into a link to another file.
  const victim = join(dir, 'victim.bin'); real.writeFileSync(victim, 'do not touch'); const b = join(dir, 'b.flac'); await appFile(b); const bBefore = fs.readFileSync(b)
  beforeCommit = () => { const s = stageOf(b); real.unlinkSync(s); fs.symlinkSync(victim, s) }
  res = await apply(b, META, { title: true }, false)
  expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'STAGE_CHANGED' })
  expect(fs.readFileSync(b).equals(bBefore)).toBe(true); expect(fs.readFileSync(victim).toString()).toBe('do not touch')
})

// ---- medium 11: rename retries, without blocking -----------------------------------------------------------------------
test('rename: a briefly held file is retried without blocking; a lasting hold fails safely; other errors are not retried', async () => {
  const apply = await writer(); const dir = tmp()
  const a = join(dir, 'a.mp3'); await appFile(a)
  renameErrors = ['EBUSY', 'EPERM']; let ticked = false; onRenameRefused = () => { setTimeout(() => { ticked = true }, 1) }
  expect((await apply(a, META, { title: true }, false)).status).toBe('updated')
  expect(renameCalls).toBe(3); expect(ticked).toBe(true); expect(NodeID3.read(a).title).toBe('New Title')
  renameCalls = 0
  const b = join(dir, 'b.mp3'); await appFile(b); const before = fs.readFileSync(b)
  renameErrors = ['EXDEV']
  const res = await apply(b, META, { title: true }, false)
  expect(res.status).toBe('failed'); expect(res.error).toMatch(/left as it was \(EXDEV\)/); expect(renameCalls).toBe(1); expect(fs.readFileSync(b).equals(before)).toBe(true)
  expect(fs.readdirSync(dir).sort()).toEqual(['a.mp3', 'b.mp3'])
})

// ---- high 3: another writer ---------------------------------------------------------------------------------------------
test('another writer: a file replaced or rewritten after it was read is not overwritten', async () => {
  const apply = await writer(); const dir = tmp()
  for (const how of ['replaced', 'rewritten']) {
    const file = join(dir, `${how}.mp3`); await appFile(file); const original = fs.readFileSync(file)
    const theirs = Buffer.from(original); theirs[theirs.length - 1] ^= 0xff                 // same size, different audio
    beforeCommit = () => { if (how === 'replaced') { real.writeFileSync(file + '.new', theirs); real.renameSync(file + '.new', file) } else { const fd = real.openSync(file, 'r+'); real.writeSync(fd, theirs, 0, theirs.length, 0); real.closeSync(fd) } }
    const res = await apply(file, META, { title: true }, false)
    expect({ status: res.status, refusal: res.refusal }).toEqual({ status: 'failed', refusal: 'CHANGED' })
    expect(fs.readFileSync(file).equals(theirs)).toBe(true)                                // the other writer's file is intact
  }
  expect(fs.readdirSync(dir).sort()).toEqual(['replaced.mp3', 'rewritten.mp3'])
})

test('another writer: a file that changes while it is being read is refused', async () => {
  const apply = await writer(); const file = join(tmp(), 'grow.flac'); await appFile(file)
  const rf = spyOn(fs, 'readFileSync').mockImplementation(((p: any, o: any) => { const out = real.readFileSync(p, o); if (typeof p === 'number') { real.writeFileSync(file, Buffer.concat([out as Buffer, Buffer.from('more')])) } return out }) as any)
  const res = await apply(file, META, { title: true }, true)
  rf.mockRestore()
  expect({ status: res.status, refusal: res.refusal }).toEqual({ status: 'failed', refusal: 'CHANGED' })
})

test('one writer per file: taking a file is one step, only the taker can release it, and downloads and tag writes share it', async () => {
  const apply = await writer(); const { tryHoldFile, isFileHeld } = await retagger(); const { Downloader } = await import(REPO + '/electron/services/downloader.ts')
  const dir = tmp(); const file = join(dir, 'a.mp3'); await appFile(file); const before = fs.readFileSync(file)
  const first = tryHoldFile(file)!
  expect(tryHoldFile(file)).toBeNull(); expect(tryHoldFile(file.toUpperCase() === file ? file : join(dir, 'A.MP3'))).toBe(mac ? null : expect.anything())
  expectUntouched(await apply(file, META, { title: true }, false), file, before, /^Not changed: /, 'BUSY')
  expect((await apply(file, META, { title: true }, true)).status).toBe('preview')          // looking is always allowed
  first(); const second = tryHoldFile(file)!; first()                                      // a stale release does nothing
  expect(isFileHeld(file)).toBe(true); second(); expect(isFileHeld(file)).toBe(false)
  // A tag write holds the file; a download of the same path waits for it instead of taking it too.
  const d: any = new Downloader(); const retag = tryHoldFile(file)!
  let reserved = false; const waiting = d.reserveOutputPath(file, 't1', 'overwrite').then((p: string) => { reserved = true; return p })
  await new Promise(r => setTimeout(r, 30)); expect(reserved).toBe(false)
  retag(); await waiting; expect(reserved).toBe(true)
  // Now the download holds it: a tag write is refused, and "clear all" does not free it under the download.
  expectUntouched(await apply(file, META, { title: true }, false), file, before, /^Not changed: /, 'BUSY')
  d.clearAll(); expect(isFileHeld(file)).toBe(true)
  d.releaseOutputPath(file); expect(isFileHeld(file)).toBe(false)
  const both = await Promise.all([apply(file, META, { title: true }, false), apply(file, { ...META, title: 'Other' }, { title: true }, false)])
  expect(both.map(r => r.status).sort()).toEqual(['failed', 'updated']); expect(both.find(r => r.status === 'failed').refusal).toBe('BUSY')
  expect(NodeID3.read(file).title).toBe('New Title'); expect(fs.readdirSync(dir)).toEqual(['a.mp3'])
})

// ---- links, permissions, attributes -----------------------------------------------------------------------------------
test('links and permissions: a symlink, a hard-linked file and a read-only file are refused, in preview too; a read-only folder fails safely', async () => {
  const apply = await writer(); const dir = tmp(); const target = join(dir, 'real.mp3'); await appFile(target); const before = fs.readFileSync(target)
  const link = join(dir, 'link.mp3'); fs.symlinkSync(target, link)
  for (const dry of [true, false]) { const res = await apply(link, META, { title: true }, dry); expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'LINK' }) }
  expect(fs.lstatSync(link).isSymbolicLink()).toBe(true); expect(fs.readFileSync(target).equals(before)).toBe(true)
  real.unlinkSync(link)
  const hard = join(dir, 'hard.mp3'); fs.linkSync(target, hard)
  for (const dry of [true, false]) { const res = await apply(target, META, { title: true }, dry); expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'HARD_LINKS' }) }
  expect(fs.readFileSync(hard).equals(before)).toBe(true); expect(fs.statSync(target).ino).toBe(fs.statSync(hard).ino)
  real.unlinkSync(hard)
  fs.chmodSync(target, 0o444)
  for (const dry of [true, false]) { const res = await apply(target, META, { title: true }, dry); expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'READ_ONLY' }) }
  expect(fs.readFileSync(target).equals(before)).toBe(true); expect(fs.statSync(target).mode & 0o777).toBe(0o444)
  fs.chmodSync(target, 0o644); fs.chmodSync(dir, 0o555)
  const res = await apply(target, META, { title: true }, false)
  fs.chmodSync(dir, 0o755)
  expect(res.status).toBe('failed'); expect(res.error).toMatch(/left as it was \(EACCES\)/); expect(fs.readFileSync(target).equals(before)).toBe(true); expect(fs.readdirSync(dir)).toEqual(['real.mp3'])
})

test.skipIf(!mac)('attributes (macOS): Finder-style extended attributes, an access list and the mode come through; if they cannot be carried, nothing is written', async () => {
  const apply = await writer(); const dir = tmp()
  const x = (args: string[]) => childProcess.execFileSync(args[0], args.slice(1)).toString()
  for (const ext of ['mp3', 'flac']) {
    const file = join(dir, `a.${ext}`); await appFile(file); fs.chmodSync(file, 0o640)
    x(['/usr/bin/xattr', '-w', 'com.example.rating', 'five', file]); x(['/bin/chmod', '+a', 'everyone allow readattr', file])
    expect((await apply(file, META, { title: true }, false)).status).toBe('updated')
    expect(x(['/usr/bin/xattr', '-p', 'com.example.rating', file]).trim()).toBe('five')
    expect(x(['/bin/ls', '-le', file])).toMatch(/ 0: .* allow readattr/); expect(fs.statSync(file).mode & 0o777).toBe(0o640)
  }
  const file = join(dir, 'fail.mp3'); await appFile(file); const before = fs.readFileSync(file)
  let cpOptions: any
  const cp = spyOn(childProcess, 'execFile').mockImplementation(((_c: any, _a: any, o: any, cb: any) => { cpOptions = o; cb(Object.assign(new Error('timed out'), { killed: true })); return {} as any }) as any)
  const res = await apply(file, META, { title: true }, false)
  cp.mockRestore()
  expect(cpOptions.timeout).toBeGreaterThan(0)                                              // a stalled volume cannot hold the file for ever
  expectUntouched(res, file, before, /left as it was \(ATTRIBUTES\)/, undefined, others(file))
})

// ---- preview ---------------------------------------------------------------------------------------------------------
test('preview builds only the new tags: the file is not written and the audio is not copied', async () => {
  const apply = await writer(); const dir = tmp(); const many = (b: Buffer, n: number) => Buffer.concat(Array.from({ length: n }, () => b))
  const m = join(dir, 'big.mp3'); fs.writeFileSync(m, id3(3, TAG, { audio: many(MPEG, 1200) }))
  const f = join(dir, 'big.flac'); fs.writeFileSync(f, Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old']), true), FLAC_AUDIO, many(MPEG, 1200)]))
  for (const file of [m, f]) {
    const before = fs.statSync(file)
    const cat = spyOn(Buffer, 'concat'); openFlags = []
    const res = await apply(file, META, { ...DEFAULTS, title: true }, true)
    const largest = Math.max(0, ...cat.mock.results.map(r => (r.value as Buffer)?.length || 0)); cat.mockRestore()
    expect(res.status).toBe('preview'); expect(largest).toBeLessThan(64 * 1024); expect(openFlags).toEqual([])
    expect(fs.statSync(file).mtimeMs).toBe(before.mtimeMs); expect(fs.readdirSync(dir).sort()).toEqual(['big.flac', 'big.mp3'])
  }
})

// ---- the read-back checks, tested directly ----------------------------------------------------------------------------
test('read-back checks: a rebuilt block that drops or alters an untouched tag, comment, block or vendor is refused', async () => {
  const s = await internals()
  const mp3 = id3(3, [['TIT2', tx(0, 'Old')], ['TALB', tx(0, 'Album')], ['TCMP', tx(0, '1')]]); const layout = s.inspectMp3(mp3)
  const head = (frames: Fr[]) => id3(3, frames, { audio: Buffer.alloc(0) })
  const replaced = new Set(['TIT2'])
  expect(() => s.verifyMp3Head(mp3, layout, head([['TIT2', tx(0, 'New')], ['TALB', tx(0, 'Album')], ['TCMP', tx(0, '1')]]), replaced)).not.toThrow()
  expect(() => s.verifyMp3Head(mp3, layout, head([['TIT2', tx(0, 'New')], ['TALB', tx(0, 'Album')]]), replaced)).toThrow(/did not keep/)                       // TCMP gone
  expect(() => s.verifyMp3Head(mp3, layout, head([['TIT2', tx(0, 'New')], ['TALB', tx(0, 'album')], ['TCMP', tx(0, '1')]]), replaced)).toThrow(/did not keep/)   // TALB altered
  expect(() => s.verifyMp3Head(mp3, layout, head([['TIT2', tx(0, 'New')], ['TCMP', tx(0, '1')], ['TALB', tx(0, 'Album')]]), replaced)).toThrow(/did not keep/)   // order changed
  const vendor = Buffer.from('fixture vendor'); const cs = [Buffer.from('TITLE=New'), Buffer.from('ARTIST=One')]
  const flac = Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old', 'ARTIST=One'])), block(6, PICTURE, true), FLAC_AUDIO]); const fl = s.inspectFlac(flac)
  const fhead = (comments: Buffer[], v: Buffer, pic: Buffer, extra: Buffer[] = []) => Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(comments, v)), ...extra, block(6, pic, true)])
  expect(() => s.verifyFlacHead(flac, fl, fhead(cs, vendor, PICTURE), cs, vendor)).not.toThrow()
  const pic2 = Buffer.from(PICTURE); pic2[3] ^= 1
  expect(() => s.verifyFlacHead(flac, fl, fhead(cs, vendor, pic2), cs, vendor)).toThrow(/did not keep/)                                    // one picture byte
  expect(() => s.verifyFlacHead(flac, fl, fhead([cs[0]], vendor, PICTURE), cs, vendor)).toThrow(/did not keep/)                            // a comment gone
  expect(() => s.verifyFlacHead(flac, fl, fhead([cs[0], Buffer.from('ARTIST=one')], vendor, PICTURE), cs, vendor)).toThrow(/did not keep/)  // a comment altered
  expect(() => s.verifyFlacHead(flac, fl, fhead(cs, Buffer.from('other vendor'), PICTURE), cs, vendor)).toThrow(/did not keep/)            // the vendor
  expect(() => s.verifyFlacHead(flac, fl, fhead(cs, vendor, PICTURE, [block(2, Buffer.from('new'))]), cs, vendor)).toThrow(/did not keep/)  // an extra block
})

test('audio proofs, directly: MPEG frames chain by their own lengths; the scan for hidden audio does not mistake text for it', async () => {
  const s = await internals()
  expect(s.mpegFrameAt(MPEG, 0)).toMatchObject({ layer: 3, sampleRate: 44100, length: F1 }); expect(s.mpegAudioAt(MPEG, 0)).toBe(true); expect(s.mpegAudioAt(MP3_VBR, 0)).toBe(true)
  expect(s.mpegAudioAt(MPEG, 1)).toBe(false); expect(s.mpegAudioAt(Buffer.concat([MPEG.subarray(0, F1), Buffer.from('TAG'), Buffer.alloc(125)]), 0)).toBe(true)   // one frame then an ID3v1 trailer
  expect(s.flacFrameAt(FLAC_AUDIO, 0)).toEqual({ number: 0 }); expect(s.flacFrameAt(FLAC_AUDIO, FLAC_F1)).toEqual({ number: 1 }); expect(s.flacFrameAt(FLAC_AUDIO, 1)).toBeNull()
  // A byte-order mark (FF FE) before UTF-16 text reads like an MPEG Layer I header. Here its "frame" would even end
  // exactly at the end of the tag frame: it is still recognised as text. The same bytes as Latin-1 are not.
  const bom = Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from('A'.repeat(67), 'utf16le')])        // 1 + 136 bytes
  expect(s.mpegFrameAt(bom, 1)).toMatchObject({ layer: 1, length: 136 }); expect(s.endsInMpegFrame(bom, 0, bom.length)).toBe(false)
  expect(s.endsInMpegFrame(Buffer.concat([Buffer.from([0]), bom.subarray(1)]), 0, bom.length)).toBe(true)
  const hidden = Buffer.concat([Buffer.from([0]), Buffer.from('Old Label'), MPEG.subarray(0, F1)])
  expect(s.endsInMpegFrame(hidden, 0, hidden.length)).toBe(true); expect(s.endsInMpegFrame(hidden, 0, hidden.length - 1)).toBe(false)
  expect(s.hidesFlacAudio(COVER)).toBe(false); expect(s.hidesFlacAudio(Buffer.concat([Buffer.from('LABEL=x'), FLAC_AUDIO.subarray(0, 40)]))).toBe(true)
  expect(s.synchsafe(Buffer.from([0, 0, 0x80, 0]), 0)).toBe(-1); expect(s.synchsafe(Buffer.from([0, 0, 1, 2]), 0)).toBe(130)
})

// ---- medium 6 (v1): the refresh caller --------------------------------------------------------------------------------
test('refresh: a write that fails or is refused reaches the error path, not "completed"; a write that works still completes', async () => {
  const { Downloader } = await import(REPO + '/electron/services/downloader.ts'); const dir = tmp()
  const run = async (file: string, d: any = new Downloader()) => {
    const events: string[] = []; let last: any
    for (const e of ['progress', 'complete', 'error']) d.on(e, (p: any) => { events.push(`${e}:${p.status}`); last = { ...p } })
    await d.refreshExistingFileTags(file, { ...INFO, SNG_TITLE: 'Refreshed' }, { albumContext: { upc: '0602500001400', label: 'Label' } }, { id: 'x', status: 'downloading', progress: 0 })
    return { events, last }
  }
  const ok = join(dir, 'ok.mp3'); await appFile(ok)
  expect((await run(ok)).events).toEqual(['progress:tagging', 'progress:completed', 'complete:completed'])
  expect(NodeID3.read(ok).title).toBe('Refreshed')
  const ro = join(dir, 'ro.mp3'); await appFile(ro); fs.chmodSync(ro, 0o444); const before = fs.readFileSync(ro)
  const bad = await run(ro)
  fs.chmodSync(ro, 0o644)
  expect(bad.events).toEqual(['progress:tagging', 'progress:error', 'error:error'])
  expect(typeof bad.last.error).toBe('string'); expect(bad.last.error.length).toBeGreaterThan(10); expect(fs.readFileSync(ro).equals(before)).toBe(true)
  // A file a download is writing right now is not refreshed underneath it.
  const busy = join(dir, 'busy.mp3'); await appFile(busy); const d: any = new Downloader(); d.holdPath(busy)
  expect((await run(busy, d)).events).toEqual(['progress:tagging', 'progress:error', 'error:error']); expect(NodeID3.read(busy).title).toBe('Song')
})

test('the two readers must agree: if node-id3 reads nothing from a tag the walk can read, the file is refused', async () => {
  const apply = await writer(); const file = join(tmp(), 'u.mp3'); const bytes = id3(3, TAG); fs.writeFileSync(file, bytes)
  const rd = spyOn(NodeID3, 'read').mockImplementation((() => ({ raw: {} })) as any)
  const res = await apply(file, META, { title: true }, false)
  rd.mockRestore()
  expectUntouched(res, file, bytes, /^Not changed: /, 'ID3_UNREADABLE')
})

test('attributes: a staged copy whose owner or mode does not match the original is not used', async () => {
  const apply = await writer(); const file = join(tmp(), 'own.mp3'); await appFile(file); const before = fs.readFileSync(file)
  const realFstat = fs.fstatSync
  const st = spyOn(fs, 'fstatSync').mockImplementation(((fd: number, o: any) => { const s: any = realFstat(fd, o); if (!o?.bigint) { const c = Object.create(Object.getPrototypeOf(s)); Object.assign(c, s); c.uid = s.uid + 1; return c } return s }) as any)
  const res = await apply(file, META, { title: true }, false)
  st.mockRestore()
  expectUntouched(res, file, before, /^Not changed: /, 'ATTRIBUTES')
})

// =====================================================================================================================
// v3
// =====================================================================================================================
const STAMP: any = { title: 'zz title', artist: 'zz artist', album: 'zz album', albumArtist: 'zz aa', trackNumber: '97', trackTotal: '98', discNumber: '96', isrc: 'ZZX9P7654321', upc: '4006381333931', label: 'zz label', copyright: 'zz (c)', year: '', date: '', bpm: '99', genre: 'zz genre', duration: '999', explicit: true, recordType: 'compile', gain: '-1.2', source: 'deezer' }
const EVERY = { ...DEFAULTS, title: true, artist: true, album: true, albumArtist: true, trackNumber: true, trackTotal: true, discNumber: true, isrc: true, bpm: true, genre: true, trackLength: true, explicitLyrics: true, replayGain: true }

test('ordinary app MP3s are never taken for hidden audio: the two reported layouts and a 120-combination sweep, default fields and every field', async () => {
  const apply = await writer(); const dir = tmp(); let n = 0; const refused: string[] = []
  const check = async (genre: string, upc: string, label: string, recordType: string) => {
    const file = join(dir, `${n++}.mp3`)
    await appFile(file, undefined, { ...INFO, _directGenres: [genre] }, { albumContext: { upc, label, recordType } })
    for (const [name, fields] of [['defaults', DEFAULTS], ['every', EVERY]] as const) { const res = await apply(file, STAMP, fields, true); if (res.status !== 'preview') refused.push(`${genre}/${upc.length}/${label.length}/${recordType}/${name}:${res.refusal}`) }
  }
  await check('Classic Rock', '012345678905', 'Label', 'album')                             // BARCODE's text mark lined up with TYER's
  await check('Pop', '0602500001400', 'Blue Records UK', 'album')                           // TCON's lined up with TLEN's
  for (const genre of ['Classic Rock', 'Pop']) for (const upc of ['012345678905', '0602500001400']) for (const recordType of ['album', 'single', 'ep']) for (let len = 4; len < 14; len++) await check(genre, upc, 'Blue Records UK Ltd'.slice(0, len), recordType)
  expect(n).toBe(122); expect(refused).toEqual([])
}, 60000)

test('swallowed audio, MP3: a Layer I, Layer II or other-stream frame taken in by the last tag frame is refused too', async () => {
  const dir = tmp()
  const swallow = (first: Buffer, audio: Buffer) => { const tag = Buffer.concat([frame(3, ['TIT2', tx(0, 'Old')]), frame(3, ['TPUB', Buffer.concat([tx(0, 'Old Label'), first])])]); return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0]), sync(tag.length), tag, audio]) }
  const layer1 = Buffer.concat([Buffer.from([0xff, 0xff, 0x40, 0x00]), Buffer.alloc(132, 5)])   // MPEG-1 Layer I, 128 kbps, 44.1 kHz: 136 bytes
  const layer2 = Buffer.concat([Buffer.from([0xff, 0xfd, 0x80, 0x00]), Buffer.alloc(413, 5)])   // MPEG-1 Layer II, 128 kbps, 44.1 kHz: 417 bytes
  const f48 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x94, 0x00]), Buffer.alloc(380, 9)])      // Layer III at 48 kHz: 384 bytes
  await refusedBoth(join(dir, 'l1.mp3'), swallow(layer1, MPEG), DEFAULTS, 'HIDDEN_AUDIO')
  await refusedBoth(join(dir, 'l2.mp3'), swallow(layer2, MPEG), DEFAULTS, 'HIDDEN_AUDIO')
  await refusedBoth(join(dir, 'mix.mp3'), swallow(MPEG.subarray(0, F1), Buffer.concat([f48, f48, f48, f48])), DEFAULTS, 'HIDDEN_AUDIO')   // 44.1 kHz frame, then 48 kHz audio
  // The check is tied to the audio start: bytes shaped like a frame in a tag that is not next to the audio are just a tag.
  const apply = await writer(); const inner = join(dir, 'inner.mp3')
  fs.writeFileSync(inner, id3(3, [['TPUB', Buffer.concat([tx(0, 'Old Label'), layer2, Buffer.from('more text')])], ['TIT2', tx(0, 'Old')]]))
  expect((await apply(inner, META, DEFAULTS, false)).status).toBe('updated')
})

test('another writer, during the retries: a file rewritten, re-permissioned, or swapped for another inode after the first attempt is not overwritten', async () => {
  const apply = await writer(); const dir = tmp()
  const a = join(dir, 'a.mp3'); await appFile(a); const theirs = Buffer.from(fs.readFileSync(a)); theirs[theirs.length - 1] ^= 0xff
  renameErrors = ['EBUSY']; onRenameRefused = () => { const fd = real.openSync(a, 'r+'); real.writeSync(fd, theirs, 0, theirs.length, 0); real.closeSync(fd) }
  let res = await apply(a, META, { title: true }, false)
  expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'CHANGED' }); expect(fs.readFileSync(a).equals(theirs)).toBe(true)
  const b = join(dir, 'b.mp3'); await appFile(b); const before = fs.readFileSync(b)
  renameErrors = ['EBUSY']; onRenameRefused = () => fs.chmodSync(b, 0o600)                  // only the permissions change
  res = await apply(b, META, { title: true }, false)
  expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'CHANGED' }); expect(fs.readFileSync(b).equals(before)).toBe(true); expect(fs.statSync(b).mode & 0o777).toBe(0o600)
  renameErrors = ['EBUSY']; onRenameRefused = () => fs.chmodSync(b, 0o600)                  // touched again, to the same mode: only its change time moves
  res = await apply(b, META, { title: true }, false)
  expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'CHANGED' }); expect(fs.readFileSync(b).equals(before)).toBe(true)
  // A filesystem with coarse timestamps: everything matches except which file it is.
  for (const field of ['ino', 'dev', 'mode', 'uid', 'mtimeNs'] as const) {
    const c = join(dir, `${field}.mp3`); await appFile(c); const cBefore = fs.readFileSync(c); const realLstat = fs.lstatSync; let calls = 0
    const ls = spyOn(fs, 'lstatSync').mockImplementation(((p: any, o: any) => { const st: any = realLstat(p, o); if (p === c && o?.bigint && ++calls > 1) { const copy = Object.create(Object.getPrototypeOf(st)); Object.assign(copy, st); copy[field] = field === 'mode' ? st.mode ^ 0o020n : st[field] + 1n; return copy } return st }) as any)
    res = await apply(c, META, { title: true }, false)
    ls.mockRestore()
    expect({ s: res.status, r: res.refusal }).toEqual({ s: 'failed', r: 'CHANGED' }); expect(fs.readFileSync(c).equals(cBefore)).toBe(true)
  }
  expect(fs.readdirSync(dir).sort()).toEqual(['a.mp3', 'b.mp3', 'dev.mp3', 'ino.mp3', 'mode.mp3', 'mtimeNs.mp3', 'uid.mp3'])
})

test('a short read is refused: the file is never rebuilt from fewer bytes than it has', async () => {
  const apply = await writer()
  for (const ext of ['mp3', 'flac']) {
    const file = join(tmp(), `s.${ext}`); await appFile(file); const before = fs.readFileSync(file)
    const rf = spyOn(fs, 'readFileSync').mockImplementation(((p: any, o: any) => { const out = real.readFileSync(p, o); return typeof p === 'number' ? (out as Buffer).subarray(0, (out as Buffer).length - 200) : out }) as any)
    const res = await apply(file, META, { title: true }, false)
    rf.mockRestore()
    expectUntouched(res, file, before, /^Not changed: /, 'CHANGED')
  }
})

test('the read-back checks are in the write path: a rebuilt block that lost a tag or altered a picture is refused before anything is staged', async () => {
  const apply = await writer(); const dir = tmp(); const realConcat = Buffer.concat
  const m = join(dir, 'a.mp3'); const mBytes = id3(3, [['TIT2', tx(0, 'Old')], ['TCMP', tx(0, '1')], ['TALB', tx(0, 'Album')]]); fs.writeFileSync(m, mBytes)
  const tcmp = frame(3, ['TCMP', tx(0, '1')])
  let cat = spyOn(Buffer, 'concat').mockImplementation(((list: any, n?: number) => realConcat(list.filter((b: Buffer) => !b.equals(tcmp)), n)) as any)   // the builder "loses" TCMP
  let res = await apply(m, META, { title: true }, false)
  cat.mockRestore()
  expectUntouched(res, m, mBytes, /^Not changed: /, 'NOT_PRESERVED', others(m))
  const f = join(dir, 'a.flac'); const fBytes = Buffer.concat([Buffer.from('fLaC'), SI, block(4, vorbis(['TITLE=Old'])), block(6, PICTURE, true), FLAC_AUDIO]); fs.writeFileSync(f, fBytes)
  cat = spyOn(Buffer, 'concat').mockImplementation(((list: any, n?: number) => realConcat(list.map((b: Buffer) => { if (!b.equals(PICTURE)) return b; const c = Buffer.from(b); c[3] ^= 1; return c }), n)) as any)   // one picture byte
  res = await apply(f, META, { title: true }, false)
  cat.mockRestore()
  expectUntouched(res, f, fBytes, /^Not changed: /, 'NOT_PRESERVED', others(f))
})

test('cancelling: a write that is cancelled while it waits to commit never commits, alone or as a refresh', async () => {
  const apply = await writer(); const { Downloader } = await import(REPO + '/electron/services/downloader.ts'); const dir = tmp()
  const a = join(dir, 'a.mp3'); await appFile(a); const before = fs.readFileSync(a)
  let cancelled = false; renameErrors = ['EBUSY']; onRenameRefused = () => { cancelled = true }
  const res = await apply(a, META, { title: true }, false, { cancelled: () => cancelled })
  expectUntouched(res, a, before, /^Not changed: /, 'CANCELLED')
  expect(renameCalls).toBe(1)
})

test('cancelling a refresh, for real: the row cancel and Clear All both stop it wherever it is, and it ends cancelled, never completed', async () => {
  const { Downloader } = await import(REPO + '/electron/services/downloader.ts'); const dir = tmp(); let n = 0
  // One refresh job, admitted the way the queue admits it; `when` says at which point the cancel lands.
  const run = async (how: 'cancelDownload' | 'clearAll', when: 'before' | 'lookup' | 'reading' | 'retry', unchanged = false) => {
    const file = join(dir, `${n++}.mp3`); await appFile(file)
    const d: any = new Downloader(); const events: string[] = []; const progress: any = { id: `job${n}`, status: 'downloading', progress: 0 }
    const info = { ...INFO, SNG_TITLE: unchanged ? INFO.SNG_TITLE : 'Refreshed' }; const options = { albumContext: {}, metadataSettings: { tags: { title: true } } }
    if (unchanged) { await d.refreshExistingFileTags(file, info, options, { id: 'warm', status: 'downloading', progress: 0 }) }   // bring every tag up to date first
    const before = fs.readFileSync(file)
    for (const e of ['progress', 'complete', 'error']) d.on(e, (p: any) => events.push(`${e}:${p.status}`))
    d.activeDownloads.set(progress.id, progress)
    const cancel = () => (how === 'clearAll' ? d.clearAll() : d.cancelDownload(progress.id))
    if (when === 'before') cancel()
    if (when === 'lookup') d.getGenresForTrack = async () => { cancel(); return ['Rock'] }
    if (when === 'retry') { renameErrors = ['EBUSY']; onRenameRefused = cancel }
    const rf = when === 'reading' ? spyOn(fs, 'readFileSync').mockImplementation(((p: any, o: any) => { if (typeof p === 'number') cancel(); return real.readFileSync(p, o) }) as any) : null
    await d.refreshExistingFileTags(file, info, options, progress)
    rf?.mockRestore()
    return { events, status: progress.status, error: progress.error, untouched: fs.readFileSync(file).equals(before) }
  }
  const stopped = { status: 'error', error: 'Cancelled', untouched: true }
  for (const how of ['cancelDownload', 'clearAll'] as const) {
    expect(await run(how, 'before')).toEqual({ ...stopped, events: [] })                                  // cancelled during the track lookup, before the refresh began
    for (const when of ['lookup', 'retry'] as const) { const r = await run(how, when); expect({ ...r, events: r.events.filter(e => /complete|error:/.test(e)) }).toEqual({ ...stopped, events: [] }) }
    const same = await run(how, 'reading', true)                                                         // nothing to change, cancelled meanwhile
    expect({ ...same, events: same.events.filter(e => /complete|error:/.test(e)) }).toEqual({ ...stopped, events: [] })
  }
  const done = await run('cancelDownload', 'never' as any)                                               // not cancelled: completes as before
  expect(done.events).toEqual(['progress:tagging', 'progress:completed', 'complete:completed']); expect(done.untouched).toBe(false)
}, 20000)

test('waiting for a held file: a cancelled or cleared download stops waiting, never starts once the file is free, and no wait is endless', async () => {
  const { tryHoldFile, isFileHeld } = await retagger(); const { Downloader } = await import(REPO + '/electron/services/downloader.ts')
  const file = join(tmp(), 'a.mp3'); await appFile(file)
  const outcome = (p: Promise<any>, ms = 1500) => Promise.race([p.then(v => `reserved:${v}`, e => `stopped:${e.message}`), new Promise(r => setTimeout(() => r('still waiting'), ms))])
  for (const how of ['cancelDownload', 'clearAll'] as const) {
    const d: any = new Downloader(); const retag = tryHoldFile(file)!
    d.activeDownloads.set('j', { id: 'j', status: 'downloading' })
    const waiting = d.reserveOutputPath(file, 't', 'overwrite', undefined, 'j')
    await new Promise(r => setTimeout(r, 20)); d[how]('j')
    expect(await outcome(waiting)).toBe('stopped:Cancelled')                                  // while the file is still held
    retag(); expect(isFileHeld(file)).toBe(false)
    // Cancelled in the same moment the file comes free: it still does not start.
    const again = tryHoldFile(file)!; d.activeDownloads.set('k', { id: 'k', status: 'downloading' })
    const second = d.reserveOutputPath(file, 't', 'overwrite', undefined, 'k')
    await new Promise(r => setTimeout(r, 20)); d[how]('k'); again()
    expect(await outcome(second)).toBe('stopped:Cancelled'); expect(isFileHeld(file)).toBe(false)
  }
  const d: any = new Downloader(); const held = tryHoldFile(file)!; const was = Downloader.RESERVE_WAIT_MS; Downloader.RESERVE_WAIT_MS = 300
  const late = await outcome(d.reserveOutputPath(file, 't', 'overwrite', undefined, 'z'), 3000)
  Downloader.RESERVE_WAIT_MS = was; held()
  expect(late).toMatch(/^stopped:.*too long/); expect(isFileHeld(file)).toBe(false)
  expect(await outcome(d.reserveOutputPath(file, 't', 'overwrite', undefined, 'z'))).toBe(`reserved:${file}`); d.releaseOutputPath(file)   // a free file is still reserved at once
}, 20000)

test('reports: every value a FLAC key held is shown when it is replaced; an MP3 track number that is not a number is refused', async () => {
  const apply = await writer(); const dir = tmp()
  const f = join(dir, 'a.flac'); fs.writeFileSync(f, flacFile(['ARTIST=A', 'ARTIST=B']))
  const res = await apply(f, META, { artist: true }, false)
  expect(flat(res)).toEqual(['artist:A; B->Art']); expect(texts(fs.readFileSync(f))).toEqual(['ARTIST=Art'])
  // Two release types: when the first is already the one asked for, both are kept, as before this work.
  const two = join(dir, 'two.flac'); const twoBytes = flacFile(['RELEASETYPE=Album', 'RELEASETYPE=Live']); fs.writeFileSync(two, twoBytes)
  const kept = await apply(two, META, { releaseType: true }, false)
  expect({ s: kept.status, u: kept.unchanged }).toEqual({ s: 'skipped', u: ['releaseType'] }); expect(fs.readFileSync(two).equals(twoBytes)).toBe(true)
  expect(flat(await apply(two, META, { releaseType: true, albumLabel: true }, false))).toEqual(['albumLabel:null->New Label']); expect(texts(fs.readFileSync(two)).slice(0, 2)).toEqual(['RELEASETYPE=Album', 'RELEASETYPE=Live'])
  // When the first is a different one, every value being replaced is shown.
  const other = join(dir, 'other.flac'); fs.writeFileSync(other, flacFile(['RELEASETYPE=Live', 'RELEASETYPE=Album']))
  expect(flat(await apply(other, META, { releaseType: true }, false))).toEqual(['releaseType:Live; Album->Album']); expect(texts(fs.readFileSync(other))).toEqual(['RELEASETYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=Album'])
  const m = join(dir, 'a.mp3'); fs.writeFileSync(m, MPEG); NodeID3.write({ title: 'Old', trackNumber: 'n/a' }, m); const before = fs.readFileSync(m)
  expectUntouched(await apply(m, STAMP, { trackNumber: true }, false), m, before, /^Not changed: /, 'NUMBER_FORM', others(m))
  const g = join(dir, 'b.flac'); await refusedBoth(g, flacFile(['TRACKNUMBER=n/a']), { trackNumber: true }, 'NUMBER_FORM', STAMP)
})

test('FLAC keys with several values: a first value that already matches keeps every value, the second release-type name included', async () => {
  const apply = await writer(); const dir = tmp()
  // ARTIST=Art, ARTIST=B with Art asked for: nothing to change, so B stays (as before this work).
  const a = join(dir, 'a.flac'); const aBytes = flacFile(['ARTIST=Art', 'ARTIST=B']); fs.writeFileSync(a, aBytes)
  const res = await apply(a, META, { artist: true }, false)
  expect({ s: res.status, u: res.unchanged }).toEqual({ s: 'skipped', u: ['artist'] }); expect(fs.readFileSync(a).equals(aBytes)).toBe(true)
  // RELEASETYPE=Album with MUSICBRAINZ_ALBUMTYPE=Album, Live: both names already say Album first, so Live stays.
  const r = join(dir, 'r.flac'); const rBytes = flacFile(['RELEASETYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=Live']); fs.writeFileSync(r, rBytes)
  const kept = await apply(r, META, { releaseType: true }, false)
  expect({ s: kept.status, u: kept.unchanged }).toEqual({ s: 'skipped', u: ['releaseType'] }); expect(fs.readFileSync(r).equals(rBytes)).toBe(true)
  // The same file with another field changing still keeps both second-name values.
  await apply(r, META, { releaseType: true, albumLabel: true }, false)
  expect(texts(fs.readFileSync(r)).filter(t => t.startsWith('MUSICBRAINZ_ALBUMTYPE='))).toEqual(['MUSICBRAINZ_ALBUMTYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=Live'])
})

test('Clear All reports every unfinished job cancelled, once, so playlist and artist sync stop waiting', async () => {
  const { Downloader } = await import(REPO + '/electron/services/downloader.ts')
  const d: any = new Downloader(); const seen: string[] = []
  for (const e of ['cancelled', 'complete', 'error']) d.on(e, (p: any) => seen.push(`${e}:${p.id}`))
  d.activeDownloads.set('busy', { id: 'busy', status: 'downloading' })
  d.activeDownloads.set('queued', { id: 'queued', status: 'pending' })
  d.activeDownloads.set('done', { id: 'done', status: 'completed' })
  d.activeDownloads.set('failed', { id: 'failed', status: 'error', error: 'x' })
  d.clearAll()
  expect(seen.sort()).toEqual(['cancelled:busy', 'cancelled:queued'])
  d.clearAll(); expect(seen.length).toBe(2)
})
