// Run by tests/pauseCancelPreparing.test.ts in its own bun process: it replaces a real service module.
// #231 against the real Downloader.
// Deezer and Qobuz lookups and the file servers are stubbed; the queue, the pause and cancel paths, the playlist
// tracker and the playlist file are the real code.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import * as fs from 'fs'
import * as https from 'https'
import { EventEmitter } from 'events'
import { tmpdir } from 'os'
import { join } from 'path'
const REPO = require('path').join(import.meta.dir, '..', '..')
const TREE = require('path').join(import.meta.dir, '..', '..') // the repository itself
const ROOT = fs.mkdtempSync(join(tmpdir(), 'rc231-'))
mock.module('electron', () => ({ app: { getPath: () => ROOT, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() }, safeStorage: { isEncryptionAvailable: () => false } }))
// Qobuz file server: each call is held until the test settles it, and ends at once when its signal aborts.
const qobuzCalls: Array<{ signal: AbortSignal; finish: (path: string) => void; out: string }> = []
mock.module(TREE + '/electron/services/qobuzDownloader.ts', () => ({
  downloadQobuzTrack: (_id: any, _q: any, out: string, _onProgress: any, _fallback: any, signal: AbortSignal) => new Promise((resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop)
    qobuzCalls.push({ signal, out, finish: (path) => { fs.writeFileSync(path, 'audio'); resolve({ path, existing: false, format: 'flac' }) } })
  })
}))
console.log = () => {}
console.warn = () => {}
const realError = console.error
console.error = () => {}

const tick = (ms = 15) => new Promise(r => setTimeout(r, ms))
const until = async (ok: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await tick(5); if (!ok()) throw new Error('timed out waiting') }
let n = 0
const dir = () => { const d = join(ROOT, String(++n)); fs.mkdirSync(d, { recursive: true }); return d }

// Deezer: lookups answer at once unless a test holds one; the file server never answers, and reports an abort.
let holdInfo: Promise<void> | null = null
let holdPacing: Promise<void> | null = null   // "waiting its turn": the pacing wait just before the stream
let streams: Array<{ aborted: boolean }> = []
let restore: Array<() => void> = []
// The playlist tracker's 30-second quiet timer, captured so a test can let the 30 seconds pass.
let quiet: Array<() => void> = []
const thirtySecondsPass = () => { const due = quiet; quiet = []; for (const f of due) f() }
beforeEach(async () => {
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const a: any = deezerAuth
  const saved = { info: a.getTrackInfo, url: a.getTrackUrl, lyrics: a.getLyrics, album: a.getAlbumInfo }
  a.getTrackInfo = async (id: any) => { if (holdInfo) await holdInfo; return { SNG_ID: String(id), SNG_TITLE: 'Song ' + id, ART_NAME: 'Artist', ALB_TITLE: 'Album', ALB_ID: '1', DURATION: '100', TRACK_NUMBER: '1', DISK_NUMBER: '1', ISRC: 'ISRC' + id } }
  a.getTrackUrl = async () => ({ url: 'https://cdn.invalid/x', format: 'MP3_320' })
  a.getLyrics = async () => null
  a.getAlbumInfo = async () => ({})
  streams = []; qobuzCalls.length = 0; holdInfo = null; holdPacing = null; quiet = []
  const get = spyOn(https, 'get').mockImplementation(((_url: any, opts: any) => {
    const req: any = new EventEmitter(); req.destroy = () => {}
    const s = { aborted: false }; streams.push(s)
    opts?.signal?.addEventListener('abort', () => { s.aborted = true; req.emit('error', Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })) })
    return req
  }) as any)
  const realSetTimeout = globalThis.setTimeout
  ;(globalThis as any).setTimeout = ((f: any, ms?: number, ...rest: any[]) => {
    if (ms === 30000) { quiet.push(f); return realSetTimeout(() => {}, 0) }
    return realSetTimeout(f, ms, ...rest)
  }) as any
  restore = [() => get.mockRestore(), () => { globalThis.setTimeout = realSetTimeout }, () => Object.assign(a, { getTrackInfo: saved.info, getTrackUrl: saved.url, getLyrics: saved.lyrics, getAlbumInfo: saved.album })]
})
afterEach(() => { for (const f of restore) f(); restore = [] })

async function downloader() {
  const { Downloader } = await import(TREE + '/electron/services/downloader.ts')
  const d: any = new Downloader()
  d.albumInfoFor = async () => ({})
  d.awaitPacingSlot = async () => { if (holdPacing) await holdPacing }
  const events: string[] = []
  for (const e of ['complete', 'error', 'cancelled']) d.on(e, (p: any) => events.push(`${e}:${p.trackId}`))
  return { d, events }
}
const deezer = (trackId: number, out: string, more: any = {}) => ({ trackId, outputPath: out, quality: 'MP3_320', createFolders: false, saveArtwork: false, embedArtwork: false, saveLyrics: false, syncedLyrics: false, overwriteMode: 'overwrite', ...more })
const qobuz = (trackId: number, out: string, more: any = {}) => ({
  trackId, service: 'qobuz', outputPath: out, quality: 'FLAC', createFolders: false, saveArtwork: false, embedArtwork: false, saveLyrics: false, overwriteMode: 'overwrite',
  qobuzMeta: { id: trackId, title: 'Q' + trackId, isrc: null, performer: { name: 'Artist' }, album: { title: 'Album', image: { large: '' }, artist: { name: 'Artist' } } }, ...more
})
const status = (d: any, id: string) => { const p = d.getAllProgress().find((x: any) => x.id === id); return p ? `${p.status}${p.error ? ':' + p.error : ''}` : 'gone' }
const queued = (d: any) => d.downloadQueue.map((q: any) => q.options.trackId)

// ---- the reported failures ------------------------------------------------------------------------------------

test('#231 Pause reaches a Deezer song that is still being prepared: its download does not start, and Resume starts it', async () => {
  const { d, events } = await downloader()
  let release!: () => void; holdInfo = new Promise<void>(r => { release = r })
  const id = await d.download(deezer(7, dir()))
  await tick(); expect(status(d, id)).toBe('downloading')       // being prepared: waiting for its track details
  d.pauseQueue()
  holdInfo = null; release(); await tick(60)
  expect(streams.length).toBe(0)                                  // 29ce2e3: the stream started and the song downloaded while paused
  expect(status(d, id)).toBe('pending'); expect(queued(d)).toEqual([7]); expect(events).toEqual([])
  // Resumed, then paused again while it waits its turn (download pacing): the same.
  let go!: () => void; holdPacing = new Promise<void>(r => { go = r })
  d.resumeQueue(); await tick(40); expect(status(d, id)).toBe('downloading')
  d.pauseQueue(); holdPacing = null; go(); await tick(60)
  expect(streams.length).toBe(0); expect(status(d, id)).toBe('pending'); expect(queued(d)).toEqual([7])
  d.resumeQueue()
  await until(() => streams.length === 1)
  expect(status(d, id)).toBe('downloading'); expect(streams[0].aborted).toBe(false); expect(events).toEqual([])
  d.clearAll()
})

test('#231 Cancel reaches a Deezer song that is still being prepared: its download never starts and it stays cancelled', async () => {
  for (const point of ['waiting its turn', 'looking up its details'] as const) {
    const { d, events } = await downloader()
    let release!: () => void; const held = new Promise<void>(r => { release = r })
    if (point === 'waiting its turn') holdPacing = held; else holdInfo = held
    const out = dir()
    const id = await d.download(deezer(7, out))
    await tick(30); expect(status(d, id)).toBe('downloading')
    d.cancelDownload(id)
    holdPacing = null; holdInfo = null; release(); await tick(60)
    expect(streams.length).toBe(0)                                // 29ce2e3, waiting its turn: the stream started, and with it a full download
    expect(status(d, id)).toBe('error:Cancelled'); expect(events).toEqual(['cancelled:7']); expect(queued(d)).toEqual([])
    expect(fs.readdirSync(out)).toEqual([])                       // not even an empty partial file
    expect(d.currentDownloads).toBe(0); expect(d.downloadAborts.size).toBe(0); expect(d.cancelledDownloadIds.size).toBe(0)
  }
})

test('#231 pausing a Qobuz song queues it to resume instead of failing it; Resume downloads it', async () => {
  const { d, events } = await downloader()
  const out = dir()
  const id = await d.download(qobuz(5, out, { createErrorLog: true }))
  await until(() => qobuzCalls.length === 1)
  d.pauseQueue(); await tick(40)
  expect(status(d, id)).toBe('pending')                           // 29ce2e3: 'error', with an error event and an errors.txt line
  expect(events).toEqual([]); expect(queued(d)).toEqual([5])
  d.resumeQueue()
  await until(() => qobuzCalls.length === 2)
  qobuzCalls[1].finish(qobuzCalls[1].out)
  await until(() => events.length > 0)
  expect(events).toEqual(['complete:5']); expect(status(d, id)).toBe('completed')
})

test('#231 the playlist file is not written while the queue is paused with one of its songs still to come', async () => {
  const { d } = await downloader()
  const out = dir()
  fs.writeFileSync(join(out, '001 - Artist - Song 1.mp3'), 'x'); fs.writeFileSync(join(out, '002 - Artist - Song 2.mp3'), 'x')   // both songs exist: each "download" is a skip
  d.registerPlaylistForM3U('pl', 'Mix', out, 2)
  const song = (id: number, position: number) => deezer(id, out, { overwriteMode: 'no', isFromPlaylist: true, playlistName: 'Mix', playlistPosition: position, _m3uTrackerId: 'pl' })
  await d.download(song(1, 1))
  await until(() => d.playlistM3UTracker.get('pl')?.completedEntries.length === 1)
  d.pauseQueue()
  const second = await d.download(song(2, 2))
  expect(status(d, second)).toBe('pending')
  thirtySecondsPass(); thirtySecondsPass()                        // a long pause: the quiet timer fires again and again
  expect(fs.existsSync(join(out, 'Mix.m3u8'))).toBe(false)        // 29ce2e3: written here, with one song
  d.resumeQueue()
  await until(() => fs.existsSync(join(out, 'Mix.m3u8')))
  expect(fs.readFileSync(join(out, 'Mix.m3u8'), 'utf8')).toContain('001 - Artist - Song 1.mp3')
  expect(fs.readFileSync(join(out, 'Mix.m3u8'), 'utf8')).toContain('002 - Artist - Song 2.mp3')
  expect(d.playlistM3UTracker.size).toBe(0)
})

test('#231 the playlist file is not written while one of its songs is still downloading, and has every song once it ends', async () => {
  const { d } = await downloader()
  const out = dir()
  fs.writeFileSync(join(out, '001 - Artist - Song 1.mp3'), 'x'); fs.writeFileSync(join(out, '002 - Artist - Song 2.mp3'), 'x')
  d.registerPlaylistForM3U('pl', 'Mix', out, 2)
  const song = (id: number, position: number) => deezer(id, out, { overwriteMode: 'no', isFromPlaylist: true, playlistName: 'Mix', playlistPosition: position, _m3uTrackerId: 'pl' })
  await d.download(song(1, 1))
  await until(() => d.playlistM3UTracker.get('pl')?.completedEntries.length === 1)
  let release!: () => void; holdInfo = new Promise<void>(r => { release = r })
  const second = await d.download(song(2, 2))
  await tick(); expect(status(d, second)).toBe('downloading')
  thirtySecondsPass(); thirtySecondsPass(); thirtySecondsPass()   // a slow song: well over thirty seconds
  expect(fs.existsSync(join(out, 'Mix.m3u8'))).toBe(false)        // 29ce2e3: written here, without the second song, for good
  holdInfo = null; release()
  await until(() => fs.existsSync(join(out, 'Mix.m3u8')))
  const file = fs.readFileSync(join(out, 'Mix.m3u8'), 'utf8')
  expect(file).toContain('001 - Artist - Song 1.mp3'); expect(file).toContain('002 - Artist - Song 2.mp3')
})

// ---- what the fix must not break ------------------------------------------------------------------------------

test('cancel wins over pause, in either order, for a Qobuz song and for a Deezer song still being prepared', async () => {
  for (const order of ['pause first', 'cancel first'] as const) {
    const stop = (d: any, id: string) => { if (order === 'pause first') { d.pauseQueue(); d.cancelDownload(id) } else { d.cancelDownload(id); d.pauseQueue() } }
    const q = await downloader()
    const qid = await q.d.download(qobuz(5, dir()))
    await until(() => qobuzCalls.length > 0)
    stop(q.d, qid); await tick(40)
    expect(status(q.d, qid)).toBe('error:Cancelled'); expect(queued(q.d)).toEqual([]); expect(q.events).toEqual(['cancelled:5'])
    q.d.resumeQueue(); await tick(40)
    expect(status(q.d, qid)).toBe('error:Cancelled'); expect(q.events).toEqual(['cancelled:5'])   // Resume does not bring it back
    qobuzCalls.length = 0

    const z = await downloader()
    let release!: () => void; holdInfo = new Promise<void>(r => { release = r })
    const zid = await z.d.download(deezer(7, dir()))
    await tick()
    stop(z.d, zid)
    holdInfo = null; release(); await tick(60)
    z.d.resumeQueue(); await tick(40)
    expect(streams.length).toBe(0); expect(status(z.d, zid)).toBe('error:Cancelled'); expect(queued(z.d)).toEqual([]); expect(z.events).toEqual(['cancelled:7'])
    // No pause or cancel mark is left behind by either song.
    for (const d of [q.d, z.d]) expect(d.pausedDownloadIds.size + d.cancelledDownloadIds.size).toBe(0)
  }
})

test('a song paused mid-stream is still queued again and resumed, as before', async () => {
  const { d, events } = await downloader()
  const id = await d.download(deezer(7, dir()))
  await until(() => streams.length === 1)
  d.pauseQueue(); await tick(40)
  expect(streams[0].aborted).toBe(true); expect(status(d, id)).toBe('pending'); expect(queued(d)).toEqual([7]); expect(events).toEqual([])
  d.resumeQueue()
  await until(() => streams.length === 2)
  expect(streams[1].aborted).toBe(false)
  d.clearAll()
})

test('the abort handle of a song is dropped when the song ends, however it ends, and a restarted song keeps its own', async () => {
  const { d } = await downloader()
  const out = dir()
  fs.writeFileSync(join(out, '01 - Song 1.mp3'), 'x')
  await d.download(deezer(1, out, { overwriteMode: 'no' }))                    // ends as a skip, before any stream
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const info = (deezerAuth as any).getTrackInfo
  ;(deezerAuth as any).getTrackInfo = async () => { throw new Error('no such track') }
  await d.download(deezer(2, out))                                             // fails while being prepared
  await tick(60)
  ;(deezerAuth as any).getTrackInfo = info
  expect(d.downloadAborts.size).toBe(0)
  // Paused and resumed while it is still being prepared, and another song ends in the instant this one is queued
  // again, which starts it at once: the new run's handle must survive the old run's cleanup, so that a later pause
  // still reaches it.
  let release!: () => void; holdInfo = new Promise<void>(r => { release = r })
  const id = await d.download(deezer(3, out))
  await tick()
  d.pauseQueue(); d.resumeQueue()
  let again = false
  d.on('progress', (p: any) => { if (p.id === id && p.status === 'pending' && !again) { again = true; holdInfo = new Promise<void>(() => {}); queueMicrotask(() => d.processQueue()) } })
  release(); await tick(60)
  expect(again).toBe(true); expect(status(d, id)).toBe('downloading')      // running again, being prepared
  expect(d.downloadAborts.has(id)).toBe(true)
  d.clearAll()
})

test('the playlist file is still written thirty quiet seconds after its last song when nothing of it is left to wait for', async () => {
  const { d } = await downloader()
  const out = dir()
  fs.writeFileSync(join(out, '001 - Artist - Song 1.mp3'), 'x')
  d.registerPlaylistForM3U('pl', 'Mix', out, 3)                               // three expected; one arrives, one is cancelled, one never comes
  const song = (id: number, position: number) => deezer(id, out, { overwriteMode: 'no', isFromPlaylist: true, playlistName: 'Mix', playlistPosition: position, _m3uTrackerId: 'pl' })
  await d.download(song(1, 1))
  await until(() => d.playlistM3UTracker.get('pl')?.completedEntries.length === 1)
  let release!: () => void; holdInfo = new Promise<void>(r => { release = r })
  const second = await d.download(song(2, 2))
  await tick()
  d.cancelDownload(second)
  holdInfo = null; release(); await tick(60)
  expect(fs.existsSync(join(out, 'Mix.m3u8'))).toBe(false)
  thirtySecondsPass()
  expect(fs.readFileSync(join(out, 'Mix.m3u8'), 'utf8')).toContain('001 - Artist - Song 1.mp3')
  expect(d.playlistM3UTracker.size).toBe(0)
})

// ---- a song that ends on its own while stopped: failed preparation, duplicate match ------------------------------

test('#231 a lookup that fails after Cancel or Pause: the song stays cancelled, or goes back to the queue; it is not reported as an error', async () => {
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const a: any = deezerAuth; const working = a.getTrackInfo
  for (const how of ['cancel', 'pause', 'pause then cancel'] as const) {
    const { d, events } = await downloader()
    let fail!: () => void; const held = new Promise<void>((_, reject) => { fail = () => reject(new Error('Deezer did not answer')) })
    a.getTrackInfo = async () => { await held; return null }
    const out = dir()
    d.registerPlaylistForM3U('pl', 'Mix', out, 1)
    const id = await d.download(deezer(7, out, { createErrorLog: true, isFromPlaylist: true, playlistName: 'Mix', playlistPosition: 1, _m3uTrackerId: 'pl' }))
    await tick()
    if (how !== 'cancel') d.pauseQueue()
    if (how !== 'pause') d.cancelDownload(id)
    fail(); await tick(60)
    a.getTrackInfo = working
    if (how === 'pause') {
      expect(status(d, id)).toBe('pending'); expect(queued(d)).toEqual([7]); expect(events).toEqual([])   // 2329d94: 'error', and the song is lost from the queue
      d.resumeQueue(); await until(() => streams.length === 1)
    } else {
      expect(status(d, id)).toBe('error:Cancelled'); expect(events).toEqual(['cancelled:7']); expect(queued(d)).toEqual([])   // 2329d94: ['cancelled:7', 'error:7']
      expect(d.playlistM3UTracker.size).toBe(0)                       // its playlist file still counts it, as before
    }
    expect(d.cancelledDownloadIds.size + d.pausedDownloadIds.size).toBe(0)
    d.clearAll()
  }
})

test('#231 a song paused while it waits for a file another job holds too long goes back to the queue (Deezer and Qobuz alike)', async () => {
  const { Downloader } = await import(TREE + '/electron/services/downloader.ts')
  const { tryHoldFile } = await import(TREE + '/electron/services/retagger.ts')
  const limit = Downloader.RESERVE_WAIT_MS; Downloader.RESERVE_WAIT_MS = 100
  restore.push(() => { Downloader.RESERVE_WAIT_MS = limit })
  for (const service of ['deezer', 'qobuz'] as const) {
    const { d, events } = await downloader()
    const out = dir()
    const file = join(out, service === 'deezer' ? '01 - Song 7.mp3' : '01 - Q5.flac')
    fs.writeFileSync(file, 'x'); const release = tryHoldFile(file)!
    const id = await d.download(service === 'deezer' ? deezer(7, out) : qobuz(5, out))
    await tick(40); expect(status(d, id)).toBe('downloading')
    d.pauseQueue()
    await tick(500)                                                   // the wait gives up meanwhile
    release()
    expect([service, status(d, id), events]).toEqual([service, 'pending', []])   // 2329d94, Deezer: 'error'
    d.clearAll()
  }
})

test('#231 a song cancelled or paused just before it turns out to be a library duplicate is not reported as completed', async () => {
  const { libraryIndex } = await import(TREE + '/electron/services/libraryIndex.ts')
  const li: any = libraryIndex; const saved = { load: li.ensureLoaded, find: li.findExisting }
  restore.push(() => { li.ensureLoaded = saved.load; li.findExisting = saved.find })
  for (const service of ['deezer', 'qobuz'] as const) {
    for (const how of ['cancel', 'pause'] as const) {
      const { d, events } = await downloader()
      const out = dir(); const have = join(out, 'have.mp3'); fs.writeFileSync(have, 'x')
      let release!: () => void; const held = new Promise<void>(r => { release = r })
      li.ensureLoaded = async () => { await held }; li.findExisting = () => have
      const id = await d.download(service === 'deezer' ? deezer(7, out, { skipDuplicateTracks: true }) : qobuz(5, out, { skipDuplicateTracks: true, qobuzMeta: { id: 5, title: 'Q5', isrc: 'QZ1', performer: { name: 'Artist' }, album: { title: 'Album', image: { large: '' }, artist: { name: 'Artist' } } } }))
      await tick(30); expect(status(d, id)).toBe('downloading')
      if (how === 'cancel') d.cancelDownload(id); else d.pauseQueue()
      li.ensureLoaded = async () => {}
      release(); await tick(60)
      const track = service === 'deezer' ? 7 : 5
      if (how === 'cancel') expect([service, status(d, id), events]).toEqual([service, 'error:Cancelled', ['cancelled:' + track]])   // 2329d94: 'completed:Cancelled' and a complete event
      else {
        expect([service, status(d, id), events, queued(d)]).toEqual([service, 'pending', [], [track]])
        d.resumeQueue(); await until(() => events.length === 1)
        expect([service, status(d, id), events]).toEqual([service, 'completed', ['complete:' + track]])   // resumed: skipped as the duplicate it is
      }
      expect(d.cancelledDownloadIds.size + d.pausedDownloadIds.size).toBe(0)
      d.clearAll()
    }
  }
})

test('paused, then cancelled, then the preparation fails after its file was reserved: the song stays cancelled and is never queued again', async () => {
  const { d, events } = await downloader()
  let fail!: () => void; holdPacing = new Promise<void>((_, reject) => { fail = () => reject(new Error('disk is full')) })
  const id = await d.download(deezer(7, dir(), { createErrorLog: true }))
  await tick(30); expect(status(d, id)).toBe('downloading')
  d.pauseQueue(); d.cancelDownload(id)
  holdPacing = null; fail(); await tick(60)
  expect(status(d, id)).toBe('error:Cancelled'); expect(queued(d)).toEqual([]); expect(events).toEqual(['cancelled:7'])
  d.resumeQueue(); await tick(40)
  expect(streams.length).toBe(0); expect(status(d, id)).toBe('error:Cancelled'); expect(events).toEqual(['cancelled:7'])
  expect(d.pausedDownloadIds.size + d.cancelledDownloadIds.size).toBe(0)
})
