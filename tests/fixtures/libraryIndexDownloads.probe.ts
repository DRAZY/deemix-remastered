// #237, the downloader's side: it tells the index "I wrote this file, in this format" only when it did.
// The real downloader with the real index beside it; only the network is a stand-in.
// Each test starts from a saved index in which RECORDINGA01 is the song at a path, "restarts" (nothing loaded,
// "Skip tracks already in my library" off), runs one download that ends at that same path, restarts again and asks.
import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import https from 'https'
import fs from 'fs'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { tmpdir } from 'os'
import { join } from 'path'

const REPO = require('path').join(import.meta.dir, '..', '..')
let userData = ''
mock.module('electron', () => ({
  app: { getPath: () => userData, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
const realGet = https.get
let fakeGet: ((...args: any[]) => any) | null = null
const get = (...args: any[]) => (fakeGet ?? (realGet as any))(...args)
mock.module('https', () => ({ ...https, get, default: { ...https, get } }))
const quiet = { log: console.log, error: console.error, warn: console.warn }
console.log = () => {}; console.error = () => {}; console.warn = () => {}
afterAll(() => { console.log = quiet.log; console.error = quiet.error; console.warn = quiet.warn })

let dir = ''
let undo: (() => void)[] = []
const load = async () => ({
  ...(await import(REPO + '/electron/services/downloader.ts')) as { downloader: any },
  ...(await import(REPO + '/electron/services/libraryIndex.ts')) as { libraryIndex: any },
  ...(await import(REPO + '/electron/services/qobuzAuth')) as { qobuzAuth: any },
  ...(await import(REPO + '/electron/services/deezerAuth')) as { deezerAuth: any }
})
/** What a restart does to the index: a new, unloaded one in place of the old. */
async function restart() { const { libraryIndex } = await load(); Object.assign(libraryIndex, new libraryIndex.constructor()) }
beforeEach(async () => {
  dir = fs.mkdtempSync(join(tmpdir(), 'dl237-')); userData = fs.mkdtempSync(join(tmpdir(), 'dl237-data-'))
  const { downloader, qobuzAuth } = await load()
  qobuzAuth.isLoggedIn = () => true
  const ignore = () => {}
  downloader.on('error', ignore)
  undo = [() => { delete qobuzAuth.isLoggedIn; delete qobuzAuth.getFileUrl }, () => downloader.off('error', ignore), () => downloader.clearAll()]
})
afterEach(() => { fakeGet = null; undo.forEach(f => f()) })

/** The file server answers every request with these bytes. */
function server(bytes: string) {
  fakeGet = (_url, opts, cb) => {
    const req = Object.assign(new EventEmitter(), { destroy() {} })
    const res: any = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-length': String(bytes.length) } })
    opts.signal?.addEventListener('abort', () => res.destroy(new Error('aborted')))
    queueMicrotask(() => { cb(res); res.end(bytes) })
    return req
  }
}
/** The earlier run: RECORDINGA01 is the file at `path`. Then a restart. */
async function indexed(path: string) {
  fs.mkdirSync(join(path, '..'), { recursive: true }); fs.writeFileSync(path, 'OLD')
  fs.writeFileSync(join(userData, 'library-index.json'), JSON.stringify({ version: 1, byIsrc: { RECORDINGA01: { path, addedAt: '2026-01-01T00:00:00.000Z' } } }))
  await restart()
}
/** The earlier run had RECORDINGB02 as a real 128 kbps MP3 in another folder. Then a restart. */
async function hadAs128Mp3() {
  const frame = Buffer.alloc(Math.floor(144 * 128 * 1000 / 44100)); frame.set([0xff, 0xfb, 9 << 4, 0x44])
  const low = join(userData, 'low.mp3'); fs.writeFileSync(low, Buffer.concat(Array.from({ length: 12 }, () => frame)))
  fs.writeFileSync(join(userData, 'library-index.json'), JSON.stringify({ version: 1, byIsrc: { RECORDINGB02: { path: low, addedAt: '2026-01-01T00:00:00.000Z' } } }))
  await restart()
}
async function finished(id: string) {
  const { downloader } = await load()
  for (let i = 0; i < 400; i++) {
    const row = downloader.getAllProgress().find((p: any) => p.id === id)
    if (row.status === 'completed' || row.status === 'error') return row
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('the download did not finish')
}
/** The next run, with the option on: what does the index say about the old recording, and the new one? */
async function nextRun(expected?: string) {
  const saved = () => { try { return JSON.parse(fs.readFileSync(join(userData, 'library-index.json'), 'utf8')).byIsrc } catch { return {} } }
  const there = () => expected ? saved().RECORDINGB02?.path === expected : 'RECORDINGB02' in saved()
  for (let t = 0; t < 1500 && !there(); t += 10) await new Promise(r => setTimeout(r, 10))
  await new Promise(r => setTimeout(r, 60))
  await restart()
  const { libraryIndex } = await load()
  await libraryIndex.ensureLoaded()
  return { old: libraryIndex.findExisting('RECORDINGA01'), now: libraryIndex.findExisting('RECORDINGB02') }
}

const qobuzOptions = (over = {}) => ({
  trackId: 2, service: 'qobuz', outputPath: dir, quality: 'FLAC', overwriteMode: 'overwrite', isSingle: true,
  qobuzMeta: { id: 2, title: 'Song', isrc: 'RECORDINGB02', performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } },
  folderSettings: {}, trackTemplates: { trackNameTemplate: '%artist% - %title%' }, ...over
}) as any
async function qobuzOffers(formatId: number) { const { qobuzAuth } = await load(); qobuzAuth.getFileUrl = async (id: any) => ({ url: `https://files.test/${id}`, formatId }) }

test('Qobuz: a download written over another recording\'s file takes that recording out of the index', async () => {
  const path = join(dir, 'Artist - Song.flac')
  await indexed(path); await qobuzOffers(6); server('NEW')
  const { downloader } = await load()
  expect((await finished(await downloader.download(qobuzOptions()))).status).toBe('completed')
  expect(fs.readFileSync(path, 'utf8').includes('NEW')).toBe(true)
  expect(await nextRun()).toEqual({ old: null, now: path })
})

test('Qobuz: a download skipped because the file is already there leaves the index\'s recording alone', async () => {
  const path = join(dir, 'Artist - Song.flac')
  await indexed(path); await qobuzOffers(6); server('NEW')
  const { downloader } = await load()
  expect((await finished(await downloader.download(qobuzOptions({ overwriteMode: 'no' })))).status).toBe('completed')
  expect(fs.readFileSync(path, 'utf8')).toBe('OLD')
  expect((await nextRun()).old).toBe(path)
})

test('Qobuz: FLAC asked for, MP3 delivered, an MP3 already there and kept: the index\'s recording is left alone', async () => {
  const path = join(dir, 'Artist - Song.mp3')
  await indexed(path); await qobuzOffers(5); server('NEW')
  const { downloader } = await load()
  expect((await finished(await downloader.download(qobuzOptions({ overwriteMode: 'no' })))).status).toBe('completed')
  expect(fs.readFileSync(path, 'utf8')).toBe('OLD')
  expect((await nextRun()).old).toBe(path)
})

// ---- Deezer ----
const INFO = { SNG_ID: '77', SNG_TITLE: 'Song', ART_NAME: 'Artist', ALB_TITLE: 'Album', ISRC: 'RECORDINGB02', DURATION: 10, TRACK_NUMBER: 1, DISK_NUMBER: 1, TRACKS_COUNT: 1, DISKS_COUNT: 1 }
const deezerOptions = (over = {}) => ({
  trackId: 77, outputPath: dir, quality: 'MP3_320', overwriteMode: 'overwrite', isSingle: true, saveArtwork: false, embedArtwork: false,
  folderSettings: {}, trackTemplates: { trackNameTemplate: '%artist% - %title%' }, ...over
}) as any
async function deezer() {
  const { deezerAuth, downloader } = await load()
  const was = { info: deezerAuth.getTrackInfo, url: deezerAuth.getTrackUrl, album: deezerAuth.getAlbumInfo, lookup: downloader.albumInfoFor }
  deezerAuth.getTrackInfo = async () => ({ ...INFO })
  deezerAuth.getTrackUrl = async () => ({ url: 'https://files.test/77', format: 'MP3_320' })
  deezerAuth.getAlbumInfo = async () => ({})
  downloader.albumInfoFor = async () => ({})
  undo.push(() => { deezerAuth.getTrackInfo = was.info; deezerAuth.getTrackUrl = was.url; deezerAuth.getAlbumInfo = was.album; downloader.albumInfoFor = was.lookup })
  return downloader.buildOutputPath({ ...INFO }, deezerOptions(), 'MP3_320') as string
}

test('Deezer: a download written over another recording\'s file takes that recording out of the index', async () => {
  const path = await deezer()
  await indexed(path); server('N'.repeat(5000))
  const { downloader } = await load()
  const row = await finished(await downloader.download(deezerOptions()))
  expect(row.status).toBe('completed'); expect(row.path).toBe(path)
  expect(fs.readFileSync(path, 'utf8')).not.toBe('OLD')
  expect(await nextRun()).toEqual({ old: null, now: path })
})

test('Deezer: a download skipped because the file is already there leaves the index\'s recording alone', async () => {
  const path = await deezer()
  await indexed(path); server('N'.repeat(5000))
  const { downloader } = await load()
  expect((await finished(await downloader.download(deezerOptions({ overwriteMode: 'no' })))).status).toBe('completed')
  expect(fs.readFileSync(path, 'utf8')).toBe('OLD')
  expect((await nextRun()).old).toBe(path)
})

// ---- the format it reports is the one it wrote ----
test('Qobuz: a FLAC written for a song indexed elsewhere as a 128 MP3 becomes the indexed copy', async () => {
  await hadAs128Mp3(); await qobuzOffers(6); server('NEW')
  const { downloader } = await load()
  const path = join(dir, 'Artist - Song.flac')
  expect((await finished(await downloader.download(qobuzOptions()))).status).toBe('completed')
  expect((await nextRun(path)).now).toBe(path)
})

test('Deezer: a 320 MP3 written for a song indexed elsewhere as a 128 MP3 becomes the indexed copy', async () => {
  const path = await deezer()
  await hadAs128Mp3(); server('N'.repeat(5000))
  const { downloader } = await load()
  expect((await finished(await downloader.download(deezerOptions()))).status).toBe('completed')
  expect((await nextRun(path)).now).toBe(path)
})

test('Deezer: album-scoped ISRC skips the same release but keeps an intro on another release', async () => {
  const path = await deezer(); server('N'.repeat(5000))
  const existing = join(dir, 'already.mp3')
  const frame = Buffer.alloc(Math.floor(144 * 320 * 1000 / 44100)); frame.set([0xff, 0xfb, 14 << 4, 0x44])
  fs.writeFileSync(existing, Buffer.concat(Array.from({ length: 12 }, () => frame)))
  const { downloader, libraryIndex } = await load()
  await libraryIndex.ensureLoaded()
  libraryIndex.add(INFO.ISRC, existing, 'MP3_320', '123456789012')
  const opts = (upc: string, scoped = true) => deezerOptions({
    skipDuplicateTracks: true, skipDuplicateTracksWithinAlbum: scoped,
    albumContext: { albumId: 1, albumTitle: 'Album', albumArtist: 'Artist', upc }
  })
  expect((await finished(await downloader.download(opts('123456789012')))).skippedAsDuplicate).toBe(true)
  expect((await finished(await downloader.download(opts('123456789013', false)))).skippedAsDuplicate).toBe(true)
  const other = await finished(await downloader.download(opts('123456789013')))
  expect(other.status).toBe('completed')
  expect(other.skippedAsDuplicate).not.toBe(true)
  expect(other.path).toBe(path)
})

test('Qobuz: album-scoped ISRC needs a matching barcode and honors the master skip toggle', async () => {
  await qobuzOffers(6); server('NEW')
  const existing = join(dir, 'already.flac'); fs.writeFileSync(existing, 'OLD')
  const { downloader, libraryIndex } = await load()
  await libraryIndex.ensureLoaded()
  libraryIndex.add('RECORDINGB02', existing, 'FLAC', '123456789012')
  const opts = (upc: string | undefined, enabled = true) => qobuzOptions({
    skipDuplicateTracks: enabled, skipDuplicateTracksWithinAlbum: true,
    qobuzMeta: { id: 2, title: 'Song', isrc: 'RECORDINGB02', performer: { name: 'Artist' },
      album: { title: 'Album', image: {}, artist: { name: 'Artist' }, upc } }
  })
  expect((await finished(await downloader.download(opts('123456789012')))).skippedAsDuplicate).toBe(true)
  expect((await finished(await downloader.download(opts(undefined)))).skippedAsDuplicate).not.toBe(true)
  expect((await finished(await downloader.download(opts('123456789012', false)))).skippedAsDuplicate).not.toBe(true)
})
