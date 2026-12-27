// #223, fill-only retag on top of safe tag writes.
// #223: retag fills empty release tags only, from an album the file names, unless the user ticks Replace existing.
// (Byte-for-byte parity with the earlier writer for overwrite and refresh was proven in the design harness.)
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test'
import { EventEmitter } from 'events'
import * as https from 'https'
import * as fs from 'fs'
import { dirname, join } from 'path'
import { MP3_CBR, FLAC_TONE } from './safeWriteFixtures'
const REPO = join(import.meta.dir, '..')
const NodeID3 = require(REPO + '/node_modules/node-id3')
mock.module('electron', () => ({
  app: { getPath: () => process.env.TMPDIR + '/deemix-probe', getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
const impl = () => import(REPO + '/electron/services/retagger.ts')

// ---- a fake Deezer catalog --------------------------------------------------------------------------------------------
type Tr = [id: number, isrc: string, pos: number, disc?: number]
const A = (title: string, n: string, tracks: Tr[], artist = 'Art', upc = '06025000' + n) => ({ title, artist, upc, label: 'L' + n, date: `20${n.slice(0, 2)}-01-01`, genre: 'G' + n, tracks })
const albums: Record<number, ReturnType<typeof A>> = {
  100: A('Standard', '1100', [[1001, 'A1', 1], [1002, 'B2', 2]]),
  200: A('Deluxe', '1200', [[2001, 'A1', 1], [2002, 'B2', 2], [2003, 'C3', 3]]),
  300: A('Lead Single', '1300', [[3004, 'D4', 1]]),
  400: A('Double LP', '1400', [[4004, 'D4', 1, 1], [4005, 'E5', 1, 2]]),
  500: A('Big Other', '1500', [[5001, 'P1', 1], [5002, 'P2', 2], [5003, 'P3', 3], [5004, 'P4', 4]], 'Other'),
  610: A('Echo', '1610', [[6101, 'E1', 1], [6102, 'E2', 2]]),
  620: A('Echo', '1620', [[6201, 'E1', 1], [6202, 'E2', 2], [6203, 'E3', 3]]),
  700: A('Caf\u00e9  Nights', '1700', [[7001, 'N1', 1]]),
  800: A('No Barcode', '1800', [[8001, 'U1', 1]], 'Art', '')
}
const home: Record<string, number> = { A1: 100, B2: 100, C3: 200, D4: 300, E5: 400, P1: 500, P2: 500, P3: 500, P4: 500, E1: 610, E2: 610, E3: 620, N1: 700, U1: 800 }
const quota = new Set<string>()
const trackObj = (aid: number, t: Tr) => ({ id: t[0], title: 'T' + t[0], isrc: t[1], track_position: t[2], disk_number: t[3] ?? 1, bpm: 120, gain: -8.1, duration: 201, explicit_lyrics: false, artist: { name: albums[aid].artist }, album: { id: aid, title: albums[aid].title } })
function answer(p: string): any {
  if (quota.has(p)) return { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }
  let m: RegExpMatchArray | null
  if ((m = p.match(/^\/track\/isrc:(.+)$/))) { const aid = home[m[1]]; return aid ? trackObj(aid, albums[aid].tracks.find(t => t[1] === m![1])!) : { error: { code: 800 } } }
  if ((m = p.match(/^\/track\/(\d+)$/))) { for (const [aid, a] of Object.entries(albums)) { const t = a.tracks.find(t => String(t[0]) === m![1]); if (t) return trackObj(Number(aid), t) } }
  if ((m = p.match(/^\/album\/(\d+)\/tracks$/))) return { data: albums[Number(m[1])].tracks.map(t => ({ id: t[0], isrc: t[1] })) }
  if ((m = p.match(/^\/album\/(\d+)$/))) { const a = albums[Number(m[1])]; return { id: Number(m[1]), title: a.title, artist: { name: a.artist }, upc: a.upc, label: a.label, release_date: a.date, genres: { data: [{ name: a.genre }] }, nb_tracks: a.tracks.length, record_type: a.tracks.length === 1 ? 'single' : 'album' } }
  return { error: { code: 800 } }
}
const httpsSpy = spyOn(https, 'get').mockImplementation(((url: string, _o: any, cb: (res: any) => void) => {
  const req: any = new EventEmitter(); req.destroy = () => {}
  const res: any = new EventEmitter()
  queueMicrotask(() => { cb(res); res.emit('data', Buffer.from(JSON.stringify(answer(decodeURIComponent(new URL(String(url)).pathname))))); res.emit('end') })
  return req
}) as any)
afterEach(() => quota.clear())
afterAll(() => httpsSpy.mockRestore()) // later test files use https.get themselves

// ---- fixtures: real encoder audio under hand-set tags ------------------------------------------------------------------
const ALL = Object.fromEntries(['title', 'artist', 'album', 'albumArtist', 'trackNumber', 'trackTotal', 'discNumber', 'isrc', 'year', 'date', 'bpm', 'genre', 'trackLength', 'explicitLyrics', 'albumBarcode', 'albumLabel', 'copyright', 'releaseType', 'replayGain'].map(k => [k, true])) as any
const RELEASE = Object.fromEntries(['album', 'albumArtist', 'trackNumber', 'trackTotal', 'discNumber', 'year', 'date', 'genre', 'albumBarcode', 'albumLabel', 'copyright', 'releaseType'].map(k => [k, true])) as any
const DEFAULTS = { albumBarcode: true, albumLabel: true, copyright: true, releaseType: true } as any   // RetagView's default-on fields
const root = () => fs.mkdtempSync(join(process.env.TMPDIR!, 'r223-'))
const txxx = (o: Record<string, string>) => ({ userDefinedText: Object.entries(o).map(([description, value]) => ({ description, value })) })
function mp3(file: string, tags: any) { fs.mkdirSync(dirname(file), { recursive: true }); fs.writeFileSync(file, MP3_CBR); NodeID3.write(tags, file) }
/** An MP3 whose twelve release tags are all present, with values no catalog album has. */
const fullMp3 = (file: string, album: string, isrc: string) => mp3(file, { title: 'Old', artist: 'Art', album, performerInfo: 'Art', trackNumber: '7/9', partOfSet: '1/2', year: '1999', date: '1999-09-09',
  genre: 'MyGenre', publisher: 'MyLabel', copyright: 'MyCopyright', ISRC: isrc, ...txxx({ BARCODE: '0000000000017', RELEASETYPE: 'EP', 'MusicBrainz Album Type': 'EP' }) })
const blockOf = (type: number, data: Buffer, last = false) => { const h = Buffer.alloc(4); h.writeUInt8((last ? 0x80 : 0) | type, 0); h.writeUIntBE(data.length, 1, 3); return Buffer.concat([h, data]) }
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
const flacAudio = (() => { let o = 4; for (;;) { const h = FLAC_TONE[o], len = FLAC_TONE.readUIntBE(o + 1, 3); o += 4 + len; if (h & 0x80) return FLAC_TONE.subarray(o) } })()
function flac(file: string, comments: string[]) {
  fs.mkdirSync(dirname(file), { recursive: true }); const cs = comments.map(c => Buffer.from(c)); const vendor = Buffer.from('fixture')
  fs.writeFileSync(file, Buffer.concat([Buffer.from('fLaC'), blockOf(0, FLAC_TONE.subarray(8, 42)), blockOf(4, Buffer.concat([u32(vendor.length), vendor, u32(cs.length), ...cs.flatMap(c => [u32(c.length), c])]), true), flacAudio]))
}
function flacComments(file: string): string[] {
  const d = fs.readFileSync(file); let o = 4
  for (;;) { const h = d[o], len = d.readUIntBE(o + 1, 3); if ((h & 0x7f) === 4) { const b = d.subarray(o + 4, o + 4 + len); let p = 4 + b.readUInt32LE(0); const n = b.readUInt32LE(p); p += 4; const out: string[] = []; for (let i = 0; i < n; i++) { const l = b.readUInt32LE(p); p += 4; out.push(b.toString('utf8', p, p + l)); p += l } return out } if (h & 0x80) return []; o += 4 + len }
}
const releaseOf = (file: string) => { const t = NodeID3.read(file); const x = (d: string) => (t.userDefinedText || []).find((e: any) => e.description === d)?.value
  return { album: t.album, albumArtist: t.performerInfo, trck: t.trackNumber, tpos: t.partOfSet, year: t.year, date: t.date, genre: t.genre, label: t.publisher, copyright: t.copyright, upc: x('BARCODE'), type: x('RELEASETYPE'), mb: x('MusicBrainz Album Type') } }
const FULL = { albumArtist: 'Art', trck: '7/9', tpos: '1/2', year: '1999', date: '1999-09-09', genre: 'MyGenre', label: 'MyLabel', copyright: 'MyCopyright', upc: '0000000000017', type: 'EP', mb: 'EP' }
const why = (res: any) => Object.fromEntries((res.withheld || []).map((w: any) => [w.field, w.why]))
const META: any = { title: 'New', artist: 'Art', album: 'Double LP', albumArtist: 'Art', trackNumber: '1', trackTotal: '2', discNumber: '2', isrc: 'E5', upc: '060250001400', label: 'L1400', copyright: 'C', year: '2014', date: '2014-01-01', bpm: '120', genre: 'G1400', duration: '201', explicit: false, recordType: 'album', gain: '-8.1', source: 'deezer' }
const fillOnly = { fillOnly: true }

// ---- #223 and the other ways the resolver picks the wrong album --------------------------------------------------------
const scenarios: Array<{ name: string; build: (r: string) => { file: string; picked: string; album: string } }> = [
  { name: '#223: a standard edition beside its deluxe, the library folder picked', build: r => {
    for (const [i, x] of ['A1', 'B2'].entries()) fullMp3(join(r, 'Standard', `${i}.mp3`), 'Standard', x)
    for (const [i, x] of ['A1', 'B2', 'C3'].entries()) fullMp3(join(r, 'Deluxe', `${i}.mp3`), 'Deluxe', x)
    return { file: join(r, 'Standard', '0.mp3'), picked: r, album: 'Standard' } } },
  { name: 'a single elected for an LP track', build: r => {
    for (const [i, x] of ['P1', 'P2', 'P3', 'P4'].entries()) fullMp3(join(r, 'Other', `${i}.mp3`), 'Big Other', x)
    fullMp3(join(r, 'LP', 'CD1', '1.mp3'), 'Double LP', 'D4'); fullMp3(join(r, 'LP', 'CD2', '1.mp3'), 'Double LP', 'E5')
    return { file: join(r, 'LP', 'CD1', '1.mp3'), picked: r, album: 'Double LP' } } },
  { name: 'two editions in CD1 and CD2', build: r => {
    for (const [i, x] of ['A1', 'B2'].entries()) fullMp3(join(r, 'Box', 'CD1', `${i}.mp3`), 'Standard', x)
    for (const [i, x] of ['A1', 'B2', 'C3'].entries()) fullMp3(join(r, 'Box', 'CD2', `${i}.mp3`), 'Deluxe', x)
    return { file: join(r, 'Box', 'CD1', '0.mp3'), picked: join(r, 'Box'), album: 'Standard' } } },
  { name: 'two editions with the same name', build: r => {
    for (const [i, x] of ['E1', 'E2', 'E3'].entries()) fullMp3(join(r, 'Echo Deluxe', `${i}.mp3`), 'Echo', x)
    return { file: join(r, 'Echo Deluxe', '0.mp3'), picked: join(r, 'Echo Deluxe'), album: 'Echo' } } },
  { name: 'a quota error on the only album-exclusive track', build: r => {
    fullMp3(join(r, 'LP', '2.mp3'), 'Double LP', 'E5'); fullMp3(join(r, 'LP', '1.mp3'), 'Double LP', 'D4'); quota.add('/track/isrc:E5')
    return { file: join(r, 'LP', '1.mp3'), picked: join(r, 'LP'), album: 'Double LP' } } }
]
for (const s of scenarios) {
  test(`default, ${s.name}: every release tag the file has is kept`, async () => {
    const { retagFileInFolder } = await impl(); const { file, picked, album } = s.build(root())
    const before = fs.readFileSync(file)
    const res = await retagFileInFolder(file, picked, RELEASE, false)                       // release fields only: nothing may be written
    expect(fs.readFileSync(file).equals(before)).toBe(true); expect(res.status).toBe('skipped'); expect(res.reason).toBe('existing album details kept')
    expect(res.kept.length).toBeGreaterThan(0); expect(res.changes).toEqual([])
    const all = await retagFileInFolder(file, picked, ALL, false)                           // every field: track tags as before, release tags kept
    expect(releaseOf(file)).toEqual({ ...FULL, album })
    expect(all.changes.map((c: any) => c.field).filter((f: string) => f in RELEASE || f === 'isrc')).toEqual([])
    expect(NodeID3.read(file).title).not.toBe('Old')
  })
}

// ---- filling, and the gate on it ----------------------------------------------------------------------------------------
test('fill: a file whose ALBUM tag names the resolved album gets its empty release tags, MP3 and FLAC; preview shows the same and writes nothing', async () => {
  const { retagFileInFolder } = await impl(); const r = root()
  const m = join(r, 'LP', '2.mp3'); mp3(m, { title: 'Old', artist: 'Art', album: 'Double LP', performerInfo: 'Art', trackNumber: '2', ISRC: 'E5' })
  const before = fs.readFileSync(m); const pre = await retagFileInFolder(m, join(r, 'LP'), RELEASE, true)
  expect(pre.status).toBe('preview'); expect(fs.readFileSync(m).equals(before)).toBe(true)
  const res = await retagFileInFolder(m, join(r, 'LP'), RELEASE, false)
  expect(res.changes).toEqual(pre.changes); expect(res.kept).toEqual(['trackNumber']); expect(res.withheld).toEqual([])
  // The number 2 is kept (Deezer says 1); the missing total is added beside it; every other empty release tag is filled.
  expect(releaseOf(m)).toEqual({ album: 'Double LP', albumArtist: 'Art', trck: '2/2', tpos: '2', year: '2014', date: '2014-01-01', genre: 'G1400', label: 'L1400', copyright: undefined, upc: '060250001400', type: 'Album', mb: 'Album' })
  const f = join(r, 'F', '2.flac'); flac(f, ['ALBUM=Double LP', 'ALBUMARTIST=Art', 'ISRC=E5'])
  await retagFileInFolder(f, join(r, 'F'), RELEASE, false)
  expect(flacComments(f).sort()).toEqual(['ALBUM=Double LP', 'ALBUMARTIST=Art', 'ISRC=E5', 'TRACKNUMBER=1', 'TRACKTOTAL=2', 'DISCNUMBER=2', 'YEAR=2014', 'DATE=2014-01-01', 'GENRE=G1400', 'BARCODE=060250001400', 'LABEL=L1400', 'RELEASETYPE=Album', 'MUSICBRAINZ_ALBUMTYPE=Album'].sort())
})

test('gate: empty tags are not filled from an album the file does not name (the #223 layout), nor into a file with no ALBUM tag; the result says why', async () => {
  const { retagFileInFolder, retagFile } = await impl(); const r = root()
  for (const [i, x] of ['A1', 'B2'].entries()) mp3(join(r, 'Standard', `${i}.mp3`), { album: 'Standard', performerInfo: 'Art', trackNumber: String(i + 1), ISRC: x })
  for (const [i, x] of ['A1', 'B2', 'C3'].entries()) mp3(join(r, 'Deluxe', `${i}.mp3`), { album: 'Deluxe', performerInfo: 'Art', trackNumber: String(i + 1), ISRC: x })
  const std = join(r, 'Standard', '0.mp3'); const before = fs.readFileSync(std)
  const res = await retagFileInFolder(std, r, DEFAULTS, false)                              // album itself is not one of the selected fields
  expect(fs.readFileSync(std).equals(before)).toBe(true)
  expect(res).toMatchObject({ status: 'skipped', reason: 'not filled: album', kept: [] }); expect(why(res)).toEqual({ albumBarcode: 'album', albumLabel: 'album', releaseType: 'album' })
  await retagFileInFolder(join(r, 'Deluxe', '0.mp3'), r, DEFAULTS, false)                   // the album the resolver did pick is filled
  expect(releaseOf(join(r, 'Deluxe', '0.mp3')).upc).toBe('060250001200')
  for (const [name, make] of [['bare.mp3', (f: string) => mp3(f, { title: 'Old', artist: 'Art', ISRC: 'D4' })], ['bare.flac', (f: string) => flac(f, ['TITLE=Old', 'ISRC=D4'])]] as const) {
    const file = join(r, 'bare', name); make(file); const b = fs.readFileSync(file)
    const out = await retagFile(file, RELEASE, false)                                       // the standalone path is fill-only too
    expect(fs.readFileSync(file).equals(b)).toBe(true); expect(new Set(Object.values(why(out)))).toEqual(new Set(['album'])); expect(Object.keys(why(out)).length).toBe(11)
  }
})

test('gate: the album comparison ignores case, spacing and Unicode form, and nothing else', async () => {
  const { retagFileInFolder } = await impl(); const r = root()
  const ok = join(r, 'a', 'n.mp3'); mp3(ok, { album: 'cafe\u0301 nights ', performerInfo: 'Art', ISRC: 'N1' })
  await retagFileInFolder(ok, join(r, 'a'), DEFAULTS, false); expect(releaseOf(ok).upc).toBe('060250001700')
  const no = join(r, 'b', 'n.mp3'); mp3(no, { album: 'Cafe Nights', performerInfo: 'Art', ISRC: 'N1' })
  expect(why(await retagFileInFolder(no, join(r, 'b'), DEFAULTS, false)).albumBarcode).toBe('album'); expect(releaseOf(no).upc).toBeUndefined()
  const punct = join(r, 'c', 'p.mp3'); mp3(punct, { album: 'Double LP!' })                  // punctuation is part of the name
  expect(why(await (await impl()).applyMergeFromMeta(punct, META, DEFAULTS, false, fillOnly)).albumBarcode).toBe('album')
})

test('veto: a barcode that names another release, or cannot be checked, and several ALBUM values that disagree, stop every fill', async () => {
  const { retagFileInFolder, applyMergeFromMeta } = await impl(); const r = root()
  // The deluxe "Echo" carries its own barcode; the resolver elects the standard "Echo".
  for (const [i, x] of ['E1', 'E2', 'E3'].entries()) mp3(join(r, 'Echo Deluxe', `${i}.mp3`), { album: 'Echo', performerInfo: 'Art', trackNumber: '3', ISRC: x, ...txxx({ BARCODE: '060250001620' }) })
  const file = join(r, 'Echo Deluxe', '0.mp3'); const before = fs.readFileSync(file)
  const res = await retagFileInFolder(file, join(r, 'Echo Deluxe'), RELEASE, false)
  expect(fs.readFileSync(file).equals(before)).toBe(true); expect(res.reason).toBe('existing album details kept')
  expect(why(res)).toEqual({ albumLabel: 'barcode', date: 'barcode', discNumber: 'barcode', genre: 'barcode', releaseType: 'barcode', trackTotal: 'barcode', year: 'barcode' })
  const direct = async (make: (f: string) => void, name: string, meta: any = META) => { const f = join(r, 'd', name); make(f); const b = fs.readFileSync(f); const out = await applyMergeFromMeta(f, meta, DEFAULTS, false, fillOnly); return { why: why(out), same: fs.readFileSync(f).equals(b), reason: out.reason } }
  const all = (w: string) => ({ albumBarcode: w, albumLabel: w, copyright: w, releaseType: w })
  // The catalog has no barcode for this album: a barcode on the file cannot be confirmed, so nothing is filled.
  expect(await direct(f => mp3(f, { album: 'Double LP', ...txxx({ UPC: '4006381333931' }) }), 'nocat.mp3', { ...META, upc: '' })).toEqual({ why: { albumLabel: 'barcode', copyright: 'barcode', releaseType: 'barcode' }, same: true, reason: 'not filled: barcode' })
  expect(await direct(f => flac(f, ['ALBUM=Double LP', 'EAN=4006381333931']), 'other.flac')).toMatchObject({ why: { albumLabel: 'barcode' }, same: true })
  // The same barcode written without its leading zero is the same release.
  expect((await direct(f => mp3(f, { album: 'Double LP', ...txxx({ UPC: '60250001400' }) }), 'same.mp3')).why).toEqual({})
  // Two ALBUM values that disagree: FLAC comments, and an MP3 with two TALB frames (node-id3 shows only the last).
  expect(await direct(f => flac(f, ['ALBUM=Double LP', 'ALBUM=Something Else']), 'two.flac')).toEqual({ why: all('album'), same: true, reason: 'not filled: album' })
  expect(await direct(f => flac(f, ['ALBUM=Something Else', 'ALBUM=Double LP']), 'owt.flac')).toMatchObject({ why: all('album'), same: true })
  const text = (id: string, v: string) => { const body = Buffer.concat([Buffer.from([0]), Buffer.from(v, 'latin1')]); const h = Buffer.alloc(10); h.write(id, 0, 'latin1'); h.writeUInt32BE(body.length, 4); return Buffer.concat([h, body]) }
  const two = Buffer.concat([text('TALB', 'Something Else'), text('TALB', 'Double LP')])
  expect(await direct(f => { fs.mkdirSync(dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, two.length]), two, MP3_CBR])) }, 'two.mp3')).toEqual({ why: all('album'), same: true, reason: 'not filled: album' })
})

test('numbers: a fill never leaves a track or disc number above its total, whichever half is the fill; a total is never filled without a number', async () => {
  const { applyMergeFromMeta } = await impl(); const r = root(); let i = 0
  const m = async (tags: any, fields: any) => { const f = join(r, `${i++}.mp3`); mp3(f, { album: 'Double LP', ...tags }); const b = fs.readFileSync(f); const res = await applyMergeFromMeta(f, META, fields, false, fillOnly); return { why: why(res), kept: res.kept, trck: NodeID3.read(f).trackNumber, same: fs.readFileSync(f).equals(b) } }
  const both = { trackNumber: true, trackTotal: true }
  expect(await m({}, both)).toEqual({ why: {}, kept: [], trck: '1/2', same: false })                                          // nothing there: both filled
  expect(await m({ trackNumber: '5' }, both)).toEqual({ why: { trackTotal: 'number' }, kept: ['trackNumber'], trck: '5', same: true })   // 5 of 2
  expect(await m({ trackNumber: '/1' }, { ...both, discNumber: true })).toMatchObject({ trck: '1/1', kept: ['trackTotal'] })           // 1 of 1 fits
  expect(await m({}, { trackTotal: true })).toEqual({ why: { trackTotal: 'number' }, kept: [], trck: undefined, same: true })           // no number to go with it
  const f = async (comments: string[], meta: any, fields: any) => { const p = join(r, `${i++}.flac`); flac(p, ['ALBUM=Double LP', ...comments]); const b = fs.readFileSync(p); const res = await applyMergeFromMeta(p, meta, fields, false, fillOnly); return { why: why(res), same: fs.readFileSync(p).equals(b) } }
  expect(await f(['TRACKNUMBER=5'], META, { trackTotal: true })).toEqual({ why: { trackTotal: 'number' }, same: true })
  expect(await f(['TRACKNUMBER=1', 'TRACKNUMBER=5'], META, { trackTotal: true })).toEqual({ why: { trackTotal: 'number' }, same: true })       // every number the file states counts
  expect(await f(['TOTALTRACKS=1'], { ...META, trackNumber: '2' }, { trackNumber: true })).toEqual({ why: { trackNumber: 'number' }, same: true })
  expect(await f(['TOTALDISCS=1'], META, { discNumber: true })).toEqual({ why: { discNumber: 'number' }, same: true })
  expect(await f(['TRACKNUMBER=1'], META, { trackTotal: true })).toEqual({ why: {}, same: false })
})

test('existing values: every name a tag can go by counts, a zero is a value, whitespace is not, and ISRC is never rewritten', async () => {
  const { applyMergeFromMeta } = await impl(); const r = root(); let i = 0
  const other = { ...META, upc: '0602500099999', label: 'Other', copyright: 'Other', year: '2011', date: '2011-03-04', trackTotal: '9', recordType: 'single', isrc: 'e5', genre: 'Other' }
  const keptMp3: Array<[any, string]> = [[txxx({ UPC: '1' }), 'albumBarcode'], [txxx({ EAN: '1' }), 'albumBarcode'], [txxx({ barcode: '0' }), 'albumBarcode'], [{ date: '2014-01-01' }, 'date'], [{ recordingTime: '2014' }, 'year'],
    [{ copyright: 'Mine' }, 'copyright'], [txxx({ LABEL: 'Mine' }), 'albumLabel'], [{ publisher: 'Mine' }, 'albumLabel'], [{ trackNumber: '1/3' }, 'trackTotal'], [txxx({ 'MusicBrainz Album Type': 'ep' }), 'releaseType'], [{ genre: 'Mine' }, 'genre'], [{ partOfSet: '/2' }, 'discNumber']]
  for (const [tags, field] of keptMp3) {
    const f = join(r, `${i++}.mp3`); mp3(f, { album: 'Double LP', ...tags }); const before = fs.readFileSync(f)
    const res = await applyMergeFromMeta(f, other, { [field]: true }, false, fillOnly)
    expect([JSON.stringify(tags), res.kept, fs.readFileSync(f).equals(before)]).toEqual([JSON.stringify(tags), [field], true])
  }
  const keptFlac: Array<[string, string]> = [['YEAR=2014', 'year'], ['DATE=2014-01-01', 'year'], ['YEAR=2014', 'date'], ['PUBLISHER=Mine', 'albumLabel'], ['ORGANIZATION=Mine', 'albumLabel'], ['UPC=1', 'albumBarcode'], ['EAN=1', 'albumBarcode'],
    ['TOTALTRACKS=3', 'trackTotal'], ['tracktotal=3', 'trackTotal'], ['TRACKNUMBER=1/3', 'trackTotal'], ['MUSICBRAINZ_ALBUMTYPE=ep', 'releaseType'], ['copyright=Mine', 'copyright'], ['GENRE=Mine', 'genre'], ['ALBUM ARTIST=Mine', 'albumArtist'], ['DISCNUMBER=/2', 'discNumber']]
  for (const [comment, field] of keptFlac) {
    const f = join(r, `${i++}.flac`); flac(f, ['ALBUM=Double LP', comment]); const before = fs.readFileSync(f)
    const res = await applyMergeFromMeta(f, other, { [field]: true }, false, fillOnly)
    expect([comment, field, res.kept, fs.readFileSync(f).equals(before)]).toEqual([comment, field, [field], true])
  }
  const isrc = join(r, 'isrc.flac'); flac(isrc, ['ALBUM=Double LP', 'ISRC=E5']); const ib = fs.readFileSync(isrc)
  expect((await applyMergeFromMeta(isrc, other, { isrc: true }, false, fillOnly)).unchanged).toEqual(['isrc']); expect(fs.readFileSync(isrc).equals(ib)).toBe(true)
  const ws = join(r, 'ws.flac'); flac(ws, ['ALBUM=Double LP', 'LABEL=   '])
  await applyMergeFromMeta(ws, META, { albumLabel: true }, false, fillOnly); expect(flacComments(ws)).toContain('LABEL=L1400')
  // A year alone blocks a date from another year and allows one from the same year.
  const y = join(r, 'y.mp3'); mp3(y, { album: 'Double LP', year: '2010' })
  expect((await applyMergeFromMeta(y, META, { date: true }, false, fillOnly)).kept).toEqual(['date'])
  expect((await applyMergeFromMeta(y, { ...META, date: '2010-07-07' }, { date: true }, false, fillOnly)).changes.map((c: any) => c.field)).toEqual(['date'])
})



// ---- consent to overwrite ------------------------------------------------------------------------------------------------
test('overwrite needs a real yes: only the boolean true overwrites, at the route parser and at both service entry points', async () => {
  const m = await impl()
  expect(m.parseReplaceExisting({})).toEqual({ ok: true, replaceExisting: false }); expect(m.parseReplaceExisting({ replaceExisting: true })).toEqual({ ok: true, replaceExisting: true })
  expect(m.parseReplaceExisting({ replaceExisting: false })).toEqual({ ok: true, replaceExisting: false })
  for (const v of ['true', 1, null, {}]) expect(m.parseReplaceExisting({ replaceExisting: v }).ok).toBe(false)
  const r = root()
  for (const v of ['true', 1, {}]) {
    const file = join(r, String(typeof v), 'x.mp3'); fullMp3(file, 'Double LP', 'D4'); const before = fs.readFileSync(file)
    await m.retagFileInFolder(file, dirname(file), RELEASE, false, { replaceExisting: v as any }); expect(fs.readFileSync(file).equals(before)).toBe(true)
    await m.retagFile(file, RELEASE, false, { replaceExisting: v as any }); expect(fs.readFileSync(file).equals(before)).toBe(true)
  }
  const file = join(r, 'yes', 'x.mp3'); fullMp3(file, 'Double LP', 'D4')
  expect((await m.retagFile(file, RELEASE, false, { replaceExisting: true })).status).toBe('updated'); expect(releaseOf(file).album).toBe('Lead Single')
})

// A tick box, a deferred server, and what the view would show.
const box = (value: unknown) => ({ value })
function deferred() {
  const sent: any[] = []; const waiting: Array<{ ok: (v: any) => void; fail: (e: any) => void }> = []
  const post = (body: any) => { sent.push(body); return new Promise<any>((ok, fail) => waiting.push({ ok, fail })) }
  const shown: string[] = []
  const sink = (tag: string) => ({ pending: (p: string) => shown.push(`${tag} pending ${p}`), result: (p: string, d: any) => shown.push(`${tag} result ${p} ${d.status}`), failed: (p: string, m: string) => shown.push(`${tag} failed ${p} ${m}`), done: () => shown.push(`${tag} done`) })
  return { sent, waiting, post, shown, sink }
}
const tick = () => new Promise(r => setTimeout(r, 5))

test('consent is per run: the tick is used up as the run starts, the snapshot is frozen, and only true is consent', async () => {
  const { createRetagRuns } = await import(REPO + '/src/utils/retagRuns.ts')
  const runs = createRetagRuns(); const consent = box(true); const fields: Record<string, boolean> = { albumBarcode: true }
  const run = runs.start('/music/a', fields, consent, false)!
  expect(consent.value).toBe(false)                                                        // unticked in the same step
  fields.album = true                                                                      // the controls change mid-run
  const d = deferred(); const going = runs.drive(run, ['/music/a/1.mp3'], d.post, d.sink('A'), () => false, 0)
  expect(d.sent).toEqual([{ path: '/music/a/1.mp3', folder: '/music/a', fields: { albumBarcode: true }, dryRun: false, replaceExisting: true }])
  d.waiting[0].ok({ status: 'updated' }); await going
  expect(d.shown).toEqual(['A pending /music/a/1.mp3', 'A result /music/a/1.mp3 updated', 'A done'])
  const next = runs.start('/music/a', fields, consent, true)!                              // the next run reads the box as it is now
  expect({ replace: next.replaceExisting, changed: next.modeChanged, preview: next.preview }).toEqual({ replace: false, changed: true, preview: true })
  const p = deferred(); const previewing = runs.drive(next, ['/music/a/1.mp3'], p.post, p.sink('P'), () => false, 0)
  expect(p.sent[0]).toMatchObject({ dryRun: true, replaceExisting: false }); p.waiting[0].ok({ status: 'preview' }); await previewing   // a preview is sent as a preview
  for (const v of ['true', 1, {}, null, undefined]) { const r = createRetagRuns().start('/x', {}, box(v), false)!; expect(r.replaceExisting).toBe(false) }
})

test('two retries started together: only the first runs, so one tick never authorises two runs', async () => {
  const { createRetagRuns } = await import(REPO + '/src/utils/retagRuns.ts')
  const runs = createRetagRuns(); const consent = box(true); const d = deferred()
  const first = runs.start('/m', { title: true }, consent, false)!
  const going = runs.drive(first, ['/m/1.mp3'], d.post, d.sink('first'), () => false, 0)
  const second = runs.start('/m', { title: true }, consent, false)                         // the other row's retry, pressed while the first is out
  expect(second).toBeNull(); expect(d.sent.length).toBe(1); expect(d.sent[0].replaceExisting).toBe(true)
  consent.value = true                                                                     // ticking again does not start anything either
  expect(runs.start('/m', { title: true }, consent, false)).toBeNull(); expect(consent.value).toBe(true)
  d.waiting[0].fail(new Error('timeout')); await going
  expect(d.shown).toEqual(['first pending /m/1.mp3', 'first failed /m/1.mp3 timeout', 'first done'])
  const third = runs.start('/m', { title: true }, box(false), false)!                      // once it is back, a retry runs, fill-only
  expect(third.replaceExisting).toBe(false)
})

test('a mode switch before the first run finishes: the older run is superseded, sends nothing more and shows nothing', async () => {
  const { createRetagRuns } = await import(REPO + '/src/utils/retagRuns.ts')
  const runs = createRetagRuns(); const d = deferred()
  const old = runs.start('/m', { title: true }, box(true), false)!                         // an overwrite run, two files
  const going = runs.drive(old, ['/m/1.mp3', '/m/2.mp3'], d.post, d.sink('old'), () => false, 0)
  runs.invalidate()                                                                        // the user rescans, then starts a fill-only run
  const fresh = runs.start('/m', { title: true }, box(false), false)!
  expect(fresh.modeChanged).toBe(false); expect(runs.isCurrent(old)).toBe(false)
  const going2 = runs.drive(fresh, ['/m/1.mp3'], d.post, d.sink('new'), () => false, 0)
  d.waiting[0].ok({ status: 'updated' }); await going                                      // the old run's answer comes back late
  d.waiting[1].ok({ status: 'skipped' }); await going2
  expect(d.sent.map((b: any) => [b.path, b.replaceExisting])).toEqual([['/m/1.mp3', true], ['/m/1.mp3', false]])   // /m/2.mp3 was never sent for the old run
  expect(d.shown).toEqual(['old pending /m/1.mp3', 'new pending /m/1.mp3', 'new result /m/1.mp3 skipped', 'new done'])
  // Without a rescan: a finished run is superseded by the next one too, whatever its mode.
  const a = runs.start('/m', {}, box(false), true)!; await runs.drive(a, [], d.post, d.sink('a'), () => false, 0)
  const b = runs.start('/m', {}, box(true), true)!
  expect({ changed: b.modeChanged, oldCurrent: runs.isCurrent(a), newCurrent: runs.isCurrent(b) }).toEqual({ changed: true, oldCurrent: false, newCurrent: true })
  // Stopping: the stop check ends the run before the next file, and it still reports done.
  const d2 = deferred(); let stop = false; const c = createRetagRuns(); const run = c.start('/m', {}, box(false), false)!
  const g = c.drive(run, ['/m/1.mp3', '/m/2.mp3'], d2.post, d2.sink('c'), () => stop, 0)
  stop = true; d2.waiting[0].ok({ status: 'updated' }); await g
  expect(d2.shown).toEqual(['c pending /m/1.mp3', 'c result /m/1.mp3 updated', 'c done']); await tick()
  // A folder picked with no new run started: the run in flight shows nothing when its answer comes back.
  const d3 = deferred(); const e = createRetagRuns(); const lone = e.start('/m', {}, box(false), false)!
  const g3 = e.drive(lone, ['/m/1.mp3', '/m/2.mp3'], d3.post, d3.sink('e'), () => false, 0)
  e.invalidate(); d3.waiting[0].ok({ status: 'updated' }); await g3
  expect(d3.shown).toEqual(['e pending /m/1.mp3']); expect(d3.sent.length).toBe(1)
  // Superseded between two files (after the first was shown): the second is never sent.
  const d4 = deferred(); const h = createRetagRuns(); const two = h.start('/m', {}, box(true), false)!
  const g4 = h.drive(two, ['/m/1.mp3', '/m/2.mp3'], d4.post, d4.sink('h'), () => false, 40)
  d4.waiting[0].ok({ status: 'updated' }); await tick(); h.invalidate(); await g4
  expect(d4.sent.length).toBe(1); expect(d4.shown).toEqual(['h pending /m/1.mp3', 'h result /m/1.mp3 updated'])
})
