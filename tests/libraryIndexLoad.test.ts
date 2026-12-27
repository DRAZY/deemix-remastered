// #237: the library index is wiped while "Skip tracks already in my library" is off.
// Each test builds a new index object, which is what a restart gives the app, and uses only what the downloader uses: ensureLoaded(), findExisting() and add().
// add(isrc, path) is what a download does when it skipped a file that was already there; add(isrc, path, format)
// is what it does when it wrote the file (libraryIndexDownloads.test.ts checks the downloader makes exactly that distinction).
import { afterAll, expect, mock, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const REPO = require('path').join(import.meta.dir, '..')
const HERE = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'deemix-test-'))
let userData = ''
mock.module('electron', () => ({
  app: { getPath: () => userData, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
const log = console.log
console.log = () => {}
afterAll(() => { console.log = log })
const parseJson = JSON.parse // the tests' own reads, kept apart from the ones a test counts

/** Twelve real MPEG-1 Layer III frame headers at this bitrate, which is what the app reads a file's quality from. */
function mp3(kbps: 128 | 320): Buffer {
  const frame = Buffer.alloc(Math.floor(144 * kbps * 1000 / 44100))
  frame.set([0xff, 0xfb, (kbps === 320 ? 14 : 9) << 4, 0x44])
  return Buffer.concat(Array.from({ length: 12 }, () => frame))
}

const SAVED = ['SAVED0000001', 'SAVED0000002', 'SAVED0000003']
/**
 * A user-data folder holding an index of three songs whose files exist (plus any `more`), and a new index object:
 * a restart. Nothing has loaded the index, as when "Skip tracks already in my library" is off.
 */
async function restart(savedText?: string, more: Record<string, string | Buffer> = {}) {
  userData = mkdtempSync(join(tmpdir(), 'idx237-'))
  const here = userData
  const music = mkdtempSync(join(tmpdir(), 'idx237-music-'))
  const file = join(userData, 'library-index.json')
  const song = (name: string, bytes: string | Buffer = 'audio') => { const p = join(music, name); writeFileSync(p, bytes); return p }
  const byIsrc: Record<string, any> = {}
  for (const isrc of SAVED) byIsrc[isrc] = { path: song(isrc + '.flac'), addedAt: '2026-01-01T00:00:00.000Z' }
  for (const [isrc, name] of Object.entries(more)) byIsrc[isrc] = { path: typeof name === 'string' ? song(name) : song(isrc + '.mp3', name), addedAt: '2026-01-01T00:00:00.000Z' }
  const text = savedText ?? JSON.stringify({ version: 1, byIsrc }, null, 2)
  if (savedText !== '') writeFileSync(file, text)
  const { libraryIndex } = await import(REPO + '/electron/services/libraryIndex.ts')
  const fresh = () => { userData = here; return new (libraryIndex.constructor as any)() }
  const index = fresh()
  const onDisk = (): Record<string, any> => { try { return parseJson(readFileSync(file, 'utf8')).byIsrc } catch { return {} } }
  /** Waits until the file holds every one of these, or two seconds. Then lets a save that is still running finish. */
  const saved = async (...isrcs: string[]) => {
    for (let t = 0; t < 2000 && !isrcs.every(i => i in onDisk()); t += 10) await new Promise(r => setTimeout(r, 10))
    await new Promise(r => setTimeout(r, 60))
    return Object.keys(onDisk()).sort()
  }
  /** The next run of the app, this time with the option on: the index is loaded before it is asked anything. */
  const nextRunWithTheOptionOn = async () => { await new Promise(r => setTimeout(r, 80)); const next = fresh(); await next.ensureLoaded(); return next }
  return { index, song, file, text, saved, onDisk, nextRunWithTheOptionOn, music }
}

test('#237 as reported: with the option off, the first download after a restart is added to the saved index', async () => {
  const { index, song, saved, onDisk } = await restart()
  // What a finished download does (downloader.ts:1803, :1156), whatever the option says. Nothing loaded the index.
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  expect(await saved('NEWSONG00001')).toEqual(['NEWSONG00001', ...SAVED])
  expect(onDisk().SAVED0000001.addedAt).toBe('2026-01-01T00:00:00.000Z') // the saved entries themselves, untouched
})

test('#237: five downloads finishing together right after a restart all land, beside the saved ones', async () => {
  const { index, song, saved } = await restart()
  const fresh = ['NEW000000001', 'NEW000000002', 'NEW000000003', 'NEW000000004', 'NEW000000005']
  for (const isrc of fresh) index.add(isrc, song(isrc + '.mp3'), 'MP3_320')
  expect(await saved(...fresh)).toEqual([...fresh, ...SAVED])
})

test('#237: the saved index is read once, however many downloads finish before it is loaded', async () => {
  const { index, song, saved, text } = await restart()
  // A second read finishing later replaces what an earlier one let in. Count the reads by their parse.
  let reads = 0
  JSON.parse = ((s: string, ...rest: any[]) => { if (s === text) reads++; return (parseJson as any)(s, ...rest) }) as any
  try {
    index.add('NEW000000001', song('a.mp3'))
    const lookup = index.ensureLoaded()                    // the skip option's own load, at the same moment
    index.add('NEW000000002', song('b.mp3'), 'MP3_320')
    await lookup
    await index.ensureLoaded()
    expect(await saved('NEW000000001', 'NEW000000002')).toEqual(['NEW000000001', 'NEW000000002', ...SAVED])
  } finally { JSON.parse = parseJson }
  expect(reads).toBe(1)
})

test('#237: a download recorded before the load is found by the next lookup, and so are the saved ones', async () => {
  const { index, song, saved } = await restart()
  const fresh = song('fresh.flac')
  index.add('NEWSONG00001', fresh)
  await saved('NEWSONG00001')
  await index.ensureLoaded()
  expect(index.findExisting('NEWSONG00001')).toBe(fresh)
  expect(index.findExisting('SAVED0000002')).toBeTruthy()
  expect(index.count()).toBe(4)
})

test('#237: a song the saved index already has, at a file that still exists, keeps its saved entry', async () => {
  const { index, song, saved, onDisk } = await restart()
  const before = onDisk().SAVED0000001.path
  index.add('SAVED0000001', song('again.flac'))
  index.add('NEWSONG00001', song('new.flac'))
  await saved('NEWSONG00001')
  expect(onDisk().SAVED0000001.path).toBe(before)
})

// ---- Keeping the saved index must not keep what a download has since made untrue (review of the first version). ----
// Each starts with the option off and nothing loaded, then looks the song up in the next run with the option on.
test('#237: a download written over another recording\'s file: the other recording is no longer "already in the library"', async () => {
  const { index, saved, onDisk, nextRunWithTheOptionOn } = await restart()
  const path = onDisk().SAVED0000001.path
  index.add('REPLACEMENT1', path, 'MP3_320') // a different recording, written to the same path
  await saved('REPLACEMENT1')
  const next = await nextRunWithTheOptionOn()
  expect(next.findExisting('SAVED0000001')).toBeNull()
  expect(next.findExisting('REPLACEMENT1')).toBe(path)
})

test('#237: the same when the recording written over it has no ISRC', async () => {
  const { index, song, saved, onDisk, nextRunWithTheOptionOn } = await restart()
  const path = onDisk().SAVED0000001.path
  index.add(null, path, 'FLAC')
  index.add('NEWSONG00001', song('new.flac'), 'FLAC') // only so there is a save to wait for
  await saved('NEWSONG00001')
  const next = await nextRunWithTheOptionOn()
  expect(next.findExisting('SAVED0000001')).toBeNull()
  expect(next.findExisting('SAVED0000002')).toBeTruthy()
})

test('#237: a download skipped because a file was already at its path takes nothing away from the index', async () => {
  const { index, saved, onDisk, nextRunWithTheOptionOn } = await restart()
  const path = onDisk().SAVED0000001.path
  index.add('SAMENAME0001', path) // skipped: the file there was not written by this download
  await saved('SAMENAME0001')
  const next = await nextRunWithTheOptionOn()
  expect(next.findExisting('SAVED0000001')).toBe(path)
})

test('#237: a FLAC downloaded elsewhere for a song indexed as MP3 becomes the indexed copy', async () => {
  const { index, song, saved, nextRunWithTheOptionOn } = await restart(undefined, { UPGRADED0001: 'low.mp3' })
  const flac = song('better.flac')
  index.add('UPGRADED0001', flac, 'FLAC')
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  await saved('NEWSONG00001')
  expect((await nextRunWithTheOptionOn()).findExisting('UPGRADED0001')).toBe(flac)
})

test('#237: a 320 MP3 downloaded elsewhere for a song indexed as a 128 MP3 becomes the indexed copy', async () => {
  const { index, song, saved, nextRunWithTheOptionOn } = await restart(undefined, { UPGRADED0001: mp3(128) })
  const better = song('better.mp3', mp3(320))
  index.add('UPGRADED0001', better, 'MP3_320')
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  await saved('NEWSONG00001')
  expect((await nextRunWithTheOptionOn()).findExisting('UPGRADED0001')).toBe(better)
})

test('#237: a lower or equal copy downloaded elsewhere does not replace the indexed one', async () => {
  const { index, song, saved, onDisk, nextRunWithTheOptionOn } = await restart(undefined, { HIGHEST00001: mp3(320) })
  const flacPath = onDisk().SAVED0000001.path, mp3Path = onDisk().HIGHEST00001.path
  index.add('SAVED0000001', song('lower.mp3', mp3(320)), 'MP3_320') // FLAC indexed, MP3 written elsewhere
  index.add('SAVED0000002', song('same.flac'), 'FLAC')              // FLAC indexed, FLAC written elsewhere
  index.add('HIGHEST00001', song('lower128.mp3', mp3(128)), 'MP3_128')
  index.add('HIGHEST00001', song('unknown.mp3'), 'MP3_OTHER')       // a format the app cannot rank
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  await saved('NEWSONG00001')
  const next = await nextRunWithTheOptionOn()
  expect(next.findExisting('SAVED0000001')).toBe(flacPath)
  expect(next.findExisting('SAVED0000002')).toBe(onDisk().SAVED0000002.path)
  expect(onDisk().SAVED0000002.path.endsWith('SAVED0000002.flac')).toBe(true)
  expect(next.findExisting('HIGHEST00001')).toBe(mp3Path)
})

test('#237: a skipped download never moves a mapping, whatever the file at its path is', async () => {
  const { index, song, saved, onDisk, nextRunWithTheOptionOn } = await restart(undefined, { UPGRADED0001: 'low.mp3' })
  const before = onDisk().UPGRADED0001.path
  index.add('UPGRADED0001', song('found.flac')) // a FLAC that was already there: skipped, not written
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  await saved('NEWSONG00001')
  expect((await nextRunWithTheOptionOn()).findExisting('UPGRADED0001')).toBe(before)
})

// These two pass on the base too: the paths that already worked keep working.
test('the option on: load, look up, download, as before', async () => {
  const { index, song, saved } = await restart()
  await index.ensureLoaded()
  expect(index.findExisting('NOTTHERE0001')).toBeNull()
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  expect(await saved('NEWSONG00001')).toEqual(['NEWSONG00001', ...SAVED])
})

test('no saved index yet: the first download creates it', async () => {
  const { index, song, saved } = await restart('')
  index.add('NEWSONG00001', song('new.flac'), 'FLAC')
  expect(await saved('NEWSONG00001')).toEqual(['NEWSONG00001'])
})
