// #233 "Retrying a failed Qobuz download asks Deezer for it": "Retry failed" sent every failed track to Deezer's
// endpoint (a Qobuz id there is an error or a different song), the Retry button on a Qobuz batch did the same, and
// a retried playlist track lost its position ("000 - ..."). Expected: a retry does the same thing as the first try.
// The real store talks to the real server handlers and the real downloader queue; only the services are faked.
import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { HERE, IMPL, REPO, SETTINGS, fakeDeezer, fakeQobuzFiles, makeServer, services, setGet } from './batchRig'

const memory = new Map<string, string>()
;(globalThis as any).window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), electronAPI: {} }
;(globalThis as any).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, String(v)), removeItem: (k: string) => void memory.delete(k) }
const realLog = console.log
console.log = () => {}
afterAll(() => { console.log = realLog })

const ROUTES: Record<string, string> = {
  '/api/download': 'handleDownload', '/api/download/album': 'handleDownloadAlbum', '/api/download/playlist': 'handleDownloadPlaylist',
  '/api/download/batch': 'handleDownloadBatch', '/api/download/mixed-batch': 'handleMixedBatchDownload',
  '/api/qobuz/download': 'handleQobuzDownload', '/api/qobuz/download-batch': 'handleQobuzDownloadBatch',
  '/api/qobuz/download-album': 'handleQobuzDownloadAlbum', '/api/queue/cancel': 'handleCancelDownload',
}
const realFetch = globalThis.fetch
const realInterval = globalThis.setInterval
let dir = ''
let posts: Array<{ url: string; body: any; status: number }> = []
let cancels: any[] = []                                                          // every cancel the store sent
let asked: any[] = []                                                            // every option set the downloader was given
let undo: Array<() => void> = []
const stores: any[] = []
const qTrack = (id: number) => ({ id, title: `Song ${id}`, isrc: null, duration: 100, performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } })

async function open(opts: { run?: boolean; settings?: Record<string, any>; impl?: string; saved?: any[] } = {}) {
  const { downloader, deezerAuth, qobuzAuth } = await services()
  const { call } = await makeServer(SETTINGS(dir, opts.settings))
  posts = []; asked = []; cancels = []
  const realDownload = downloader.download, realProcess = downloader.processQueue
  downloader.download = function (o: any) { asked.push(o); return realDownload.call(this, o) }
  if (!opts.run) downloader.processQueue = () => {}                              // songs wait in the queue; the test settles them
  deezerAuth.isLoggedIn = () => true
  Object.assign(qobuzAuth, {
    isLoggedIn: () => true, getTrack: async (id: any) => qTrack(Number(id)),
    getFileUrl: async (id: any) => ({ url: `https://files.test/${id}`, formatId: 6 }),
    getAlbum: async () => ({ title: 'LP', artist: { name: 'Various Artists' }, tracks: { items: [31, 32].map(qTrack) } }),
    getPlaylist: async () => ({ name: 'Chill', owner: { name: 'Me' }, tracks: { items: [41, 42].map(qTrack) } }),
  })
  ;(globalThis as any).setInterval = ((fn: any, ms: number) => realInterval(fn, Math.min(ms, 15))) as any
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url).replace(/^http:\/\/(127\.0\.0\.1|localhost):\d+/, '')
    const json = (o: any, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } })
    if (u === '/api/queue') return json({ queue: downloader.getAllProgress() })
    const handler = init?.method === 'POST' ? ROUTES[u] : undefined
    if (!handler) return json({})
    const body = init.body ? JSON.parse(init.body) : {}
    const sent = await call(handler, body)
    if (handler === 'handleCancelDownload') cancels.push(body); else posts.push({ url: u, body, status: sent.status })
    return json(sent.body, sent.status)
  }) as any
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useDownloadStore } = await import(opts.impl === 'base' ? REPO + '/tests/fixtures/legacyDownloadStore.ts' : REPO + '/src/stores/downloadStore.ts')
  const { useToastStore } = await import(REPO + '/src/stores/toastStore')
  const { useSettingsStore } = await import(REPO + '/src/stores/settingsStore')
  ;(globalThis as any).document = { documentElement: { setAttribute() {} } }
  const store = useDownloadStore(); const toasts = useToastStore(); stores.push(store, useSettingsStore())
  if (opts.saved) {                                                              // start up from a saved queue, as the app does
    ;(globalThis as any).window.electronAPI = { getServerPort: async () => 6595, storage: { loadDownloadsState: async () => ({ downloads: opts.saved, downloadHistory: [] }), saveDownloadsState: async () => ({ success: true }) } }
    // The save stub stays: the store's delayed save may still fire after this test, and must find it
    undo.push(() => { (globalThis as any).window.electronAPI.storage.loadDownloadsState = async () => null })
    await store.init()
  }
  const ignore = () => {}
  downloader.on('error', ignore)
  undo.push(() => { downloader.download = realDownload; downloader.processQueue = realProcess; downloader.off('error', ignore); downloader.clearAll() },
    () => { for (const k of ['isLoggedIn', 'getTrack', 'getFileUrl', 'getAlbum', 'getPlaylist']) delete qobuzAuth[k]; delete deezerAuth.isLoggedIn })
  return { store, toasts, downloader, qobuzAuth, deezerAuth }
}
beforeEach(() => { dir = fs.mkdtempSync(join(tmpdir(), 'b233-')) })
afterEach(async () => {
  await new Promise(r => setTimeout(r, 30))
  for (const s of stores.splice(0)) s.$dispose()
  undo.splice(0).reverse().forEach(f => f())
  globalThis.fetch = realFetch; globalThis.setInterval = realInterval; setGet(null); delete (globalThis as any).document
  fs.rmSync(dir, { recursive: true, force: true })
})
const until = async (ok: () => boolean, ms = 4000) => { for (let t = 0; t < ms && !ok(); t += 10) await new Promise(r => setTimeout(r, 10)) }

/** The server's verdict on the row's songs, in order: 'ok' or 'fail'. The store then sees it through its own polling. */
async function settle(downloader: any, row: any, ...verdicts: Array<'ok' | 'fail'>) {
  row.trackIds.forEach((id: string, i: number) => {
    const p = downloader.getAllProgress().find((x: any) => x.id === id)
    if (verdicts[i] === 'fail') { p.status = 'error'; p.error = 'Download failed' } else { p.status = 'completed'; p.progress = 100 }
  })
  await until(() => row.status === 'error' || row.status === 'completed')
}
/** What matters for where a song comes from and where it lands. */
const how = (o: any) => ({ service: o.service === 'qobuz' ? 'qobuz' : 'deezer', id: String(o.trackId), single: !!o.isSingle, playlist: o.playlistName, owner: o.playlistOwner || undefined, position: o.playlistPosition, album: o.albumContext && { title: o.albumContext.albumTitle, artist: o.albumContext.albumArtist, total: o.albumContext.totalTracks } })
const downloads = () => posts.filter(p => p.url.includes('download'))
const deezerPlaylist = () => fakeDeezer(url => !url.includes('/tracks') ? { id: 5, title: 'Road', creator: { name: 'Me' } } : { data: [{ id: 51, title: 'A' }, { id: 52, title: 'B' }, { id: 53, title: 'C' }] })

// ---- the reported failures ------------------------------------------------------------------------------------

test('#233 a failed track of a Qobuz playlist is retried on Qobuz, as the same playlist track', async () => {
  const { store, downloader } = await open()
  await store.addQobuzAlbumDownload({ type: 'playlist', id: '77', data: { name: 'Chill', owner: { name: 'Me' } } })
  const row = store.downloads[0]
  await settle(downloader, row, 'ok', 'fail')
  expect(row.failedTracks.length).toBe(1)
  const first = how(asked[1]); posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => p.url)).toEqual(['/api/qobuz/download'])
  expect(how(asked[2])).toEqual(first)
  expect(first).toMatchObject({ service: 'qobuz', id: '42', single: false, playlist: 'Chill', owner: 'Me', position: 2 })
  expect(row.status).toBe('downloading')
})

test('#233 a failed track of a Qobuz album is retried on Qobuz, as a track of the album the server resolved', async () => {
  const { store, downloader } = await open()
  // What the page shows (an artist page puts its own artist on the album) is not what the server resolved.
  await store.addQobuzAlbumDownload({ type: 'album', id: 'alb1', data: { title: 'LP (shown)', artist: { name: 'Page Artist' } } })
  const row = store.downloads[0]
  await settle(downloader, row, 'fail', 'ok')
  const first = how(asked[0]); posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => p.url)).toEqual(['/api/qobuz/download'])
  expect(how(asked[2])).toEqual(first)
  expect(first).toMatchObject({ service: 'qobuz', id: '31', single: false, album: { title: 'LP', artist: 'Various Artists', total: 2 } })
})

test('#233 a Qobuz Link Analyzer batch: "Retry failed" and the Retry button both stay on Qobuz', async () => {
  const { store, downloader } = await open()
  await store.addBatchDownload({ trackIds: [11, 12], playlistName: 'Mix', title: 'Mix', totalTracks: 2, service: 'qobuz' })
  let row = store.downloads[0]
  await settle(downloader, row, 'ok', 'fail')
  const first = how(asked[1]); posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => p.url)).toEqual(['/api/qobuz/download'])
  expect(how(asked[2])).toEqual(first)
  expect(first).toMatchObject({ service: 'qobuz', id: '12', playlist: 'Mix', position: 2 })
  await settle(downloader, row, 'fail')
  posts = []
  await store.retryDownload(row.id)                                              // the Retry button: the whole batch again
  expect(downloads().map(p => p.url)).toEqual(['/api/qobuz/download-batch'])
  expect(downloads()[0].body.trackIds).toEqual([11, 12])
})

test('#233 a "both services" batch: each failed track goes back to its own service, in its place', async () => {
  const { store, downloader } = await open()
  await store.addMixedBatchDownload({ tracks: [{ id: 5, service: 'qobuz' }, { id: 6, service: 'deezer' }, { id: 7, service: 'qobuz' }], playlistName: 'Road Trip', title: 'Road Trip', totalTracks: 3 })
  const row = store.downloads[0]
  await settle(downloader, row, 'fail', 'fail', 'ok')
  const first = [how(asked[0]), how(asked[1])]; posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => p.url)).toEqual(['/api/qobuz/download', '/api/download'])
  expect([how(asked[3]), how(asked[4])]).toEqual(first)
  expect(first).toMatchObject([{ service: 'qobuz', id: '5', playlist: 'Road Trip', position: 1 }, { service: 'deezer', id: '6', playlist: 'Road Trip', position: 2 }])
})

test('#233 a failed track of a Deezer playlist keeps its position (and its playlist owner) when retried', async () => {
  deezerPlaylist()
  const { store, downloader } = await open()
  await store.addPlaylistDownload({ id: 5, title: 'Road', creator: { name: 'Me' } } as any, [{ id: 51 }, { id: 52 }, { id: 53 }] as any)
  const row = store.downloads[0]
  await settle(downloader, row, 'ok', 'fail', 'ok')
  const first = how(asked[1]); posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => p.url)).toEqual(['/api/download'])
  expect(how(asked[3])).toEqual(first)
  expect(first).toMatchObject({ service: 'deezer', id: '52', playlist: 'Road', owner: 'Me', position: 2 })
})

test('#233 a failed track of a Deezer Link Analyzer batch keeps its position when retried', async () => {
  const { store, downloader } = await open()
  await store.addBatchDownload({ trackIds: [1, 2, 3], playlistName: 'Mix', title: 'Mix', totalTracks: 3, service: 'deezer' })
  const row = store.downloads[0]
  await settle(downloader, row, 'ok', 'ok', 'fail')
  posts = []
  await store.retryFailedTracks(row.id)
  expect(how(asked[3])).toEqual(how(asked[2]))
  expect(how(asked[3])).toMatchObject({ service: 'deezer', id: '3', playlist: 'Mix', position: 3 })
  await settle(downloader, row, 'fail')                                          // it fails again, and is retried again
  await store.retryFailedTracks(row.id)
  expect(how(asked[4])).toEqual(how(asked[2]))
})

// Qobuz end to end, in real files: the retried song is written where the first try would have put it.
test('#233 in real files: the retried Qobuz playlist song lands in the playlist, numbered by its position', async () => {
  fakeQobuzFiles()
  const { store, qobuzAuth, deezerAuth } = await open({ run: true })
  deezerAuth.getTrackInfo = async () => { throw new Error('Deezer was asked for a Qobuz id') }   // never the network
  undo.push(() => { delete deezerAuth.getTrackInfo })
  let refuse = true
  const getFileUrl = qobuzAuth.getFileUrl
  qobuzAuth.getFileUrl = async (id: any) => { if (String(id) === '42' && refuse) throw new Error('Qobuz: not available right now'); return getFileUrl(id) }
  await store.addQobuzAlbumDownload({ type: 'playlist', id: '77', data: { name: 'Chill', owner: { name: 'Me' } } })
  const row = store.downloads[0]
  await until(() => row.status === 'error')
  expect(fs.readdirSync(dir).filter(f => f.endsWith('.flac'))).toEqual(['001 - Song 41.flac'])
  refuse = false
  await store.retryFailedTracks(row.id)
  await until(() => row.status === 'completed')
  expect(row.status).toBe('completed')
  expect(fs.readdirSync(dir).filter(f => f.endsWith('.flac')).sort()).toEqual(['001 - Song 41.flac', '002 - Song 42.flac'])
})

// ---- what the earlier attempts broke (reviews: four MEDIUM) ----------------------------------------------------

test('#233 a retry one service refuses: the accepted track goes on, the refused one stays failed, nothing is cancelled', async () => {
  const { store, downloader, qobuzAuth } = await open()
  await store.addMixedBatchDownload({ tracks: [{ id: 6, service: 'deezer' }, { id: 5, service: 'qobuz' }], playlistName: 'Road Trip', title: 'Road Trip', totalTracks: 2 })
  const row = store.downloads[0]
  await settle(downloader, row, 'fail', 'fail')
  qobuzAuth.isLoggedIn = () => false                                             // the Qobuz session ran out
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.status])).toEqual([['/api/download', 200], ['/api/qobuz/download', 401]])
  expect(cancels).toEqual([])
  expect(row.status).toBe('downloading')
  expect(row.failedTracks.map((f: any) => String(f.trackId))).toEqual(['5'])
  await new Promise(r => setTimeout(r, 80))                                      // several polls later, the accepted song still running
  expect(row.status).toBe('downloading')                                         // the row waits for it
  expect(store.downloadHistory.length).toBe(1)                                   // nothing new in history yet
  await settle(downloader, row, 'ok')                                            // the accepted song finishes
  expect(row.status).toBe('error')                                               // the row is not done: one song is still failed
  expect(row.failedTracks.map((f: any) => String(f.trackId))).toEqual(['5'])
  expect({ failed: store.downloadHistory[0].failedTracks, of: store.downloadHistory[0].totalTracks }).toEqual({ failed: 1, of: 2 })
  qobuzAuth.isLoggedIn = () => true                                              // signed in again
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.status, p.body.playlistPosition])).toEqual([['/api/qobuz/download', 200, 2]])
  await settle(downloader, row, 'ok')
  expect(row.status).toBe('completed')
  expect(row.failedTracks).toEqual([])
})

test('#233 a retry nothing accepts leaves the row exactly as it was', async () => {
  const { store, downloader, qobuzAuth, toasts } = await open()
  await store.addBatchDownload({ trackIds: [11, 12], playlistName: 'Mix', title: 'Mix', totalTracks: 2, service: 'qobuz' })
  const row = store.downloads[0]
  await settle(downloader, row, 'fail', 'fail')
  const before = JSON.stringify(row)
  qobuzAuth.isLoggedIn = () => false
  await store.retryFailedTracks(row.id)
  expect(JSON.stringify(row)).toBe(before)
  expect(cancels).toEqual([])
  expect(toasts.toasts.some((t: any) => t.type === 'error')).toBe(true)
})

// The queue gives a song that is already waiting the job it has, whichever row asks. The request stays the row's own.
test('#233 the same song in two playlists: each row retries it as its own playlist track', async () => {
  const { store, downloader } = await open()
  await store.addBatchDownload({ trackIds: [6, 7], playlistName: 'First', title: 'First', totalTracks: 2, service: 'deezer' })
  const first = store.downloads[0]
  await store.addBatchDownload({ trackIds: [9, 6], playlistName: 'Second', title: 'Second', totalTracks: 2, service: 'deezer' })
  const second = store.downloads[0]
  expect(second.trackIds[1]).toBe(first.trackIds[0])                             // one job, two rows
  await settle(downloader, first, 'fail', 'ok')
  await settle(downloader, second, 'ok', 'fail')
  posts = []
  await store.retryFailedTracks(second.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/download', { trackId: 6, playlistName: 'Second', playlistPosition: 2 }]])
})

test('#233 a song twice in one playlist keeps both places; the same number on Deezer and Qobuz keeps both services', async () => {
  const { store, downloader } = await open()
  await store.addBatchDownload({ trackIds: [8, 8], playlistName: 'Twice', title: 'Twice', totalTracks: 2, service: 'deezer' })
  let row = store.downloads[0]
  await settle(downloader, row, 'fail', 'fail')
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => p.body.playlistPosition)).toEqual([1, 2])
  await store.addBatchDownload({ trackIds: [18, 18], playlistName: 'Twice Q', title: 'Twice Q', totalTracks: 2, service: 'qobuz' })
  row = store.downloads[0]
  await settle(downloader, row, 'fail', 'fail')
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body.playlistPosition])).toEqual([['/api/qobuz/download', 1], ['/api/qobuz/download', 2]])
  await store.addMixedBatchDownload({ tracks: [{ id: 17, service: 'deezer' }, { id: 17, service: 'qobuz' }], playlistName: 'Both', title: 'Both', totalTracks: 2 })
  row = store.downloads[0]
  await settle(downloader, row, 'fail', 'fail')
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body.playlistPosition])).toEqual([['/api/download', 1], ['/api/qobuz/download', 2]])
})

// Rows saved by 2.6.11 and earlier. Each is made by the 2.6.11 store (tests/fixtures/legacyDownloadStore.ts), saved as the app saves it,
// and loaded by the store under test through its real start-up.
async function savedByBase(make: (store: any) => Promise<void>, ...verdicts: Array<'ok' | 'fail'>) {
  const old = await open({ impl: 'base' })
  await make(old.store)
  await settle(old.downloader, old.store.downloads[0], ...verdicts)
  const saved = JSON.parse(JSON.stringify(old.store.downloads))
  for (const s of stores.splice(0)) s.$dispose()
  const now = await open({ saved })
  return { ...now, row: now.store.downloads[0] }
}

test('#233 an older Deezer batch failure is retried alone, in its place', async () => {
  const { store, row } = await savedByBase(s => s.addBatchDownload({ trackIds: [1, 2, 3], playlistName: 'Mix', title: 'Mix', totalTracks: 3, service: 'deezer' }), 'ok', 'fail', 'ok')
  expect(row.failedTracks[0].retry).toBeUndefined()                              // it really is an older record
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/download', { trackId: 2, playlistName: 'Mix', playlistPosition: 2 }]])
  expect(store.downloads.map((d: any) => d.id)).toEqual([row.id])
})

test('#233 an older Qobuz batch failure is retried alone on Qobuz, in its place; the finished song is not sent again', async () => {
  const { store, row } = await savedByBase(s => s.addBatchDownload({ trackIds: [11, 12], playlistName: 'Mix', title: 'Mix', totalTracks: 2, service: 'qobuz' }), 'ok', 'fail')
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/qobuz/download', { trackId: 12, playlistName: 'Mix', playlistPosition: 2 }]])
  expect(store.downloads.map((d: any) => d.id)).toEqual([row.id])
})

test('#233 an older "both services" failure goes to the service its track list recorded, in its place', async () => {
  const { store, row } = await savedByBase(s => s.addMixedBatchDownload({ tracks: [{ id: 6, service: 'deezer' }, { id: 5, service: 'qobuz' }], playlistName: 'Road Trip', title: 'Road Trip', totalTracks: 2 }), 'ok', 'fail')
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/qobuz/download', { trackId: 5, playlistName: 'Road Trip', playlistPosition: 2 }]])
})

// The oldest "both services" rows (2.4.0) recorded no service per track at all.
test('#233 an older "both services" failure with no recorded service is not guessed: nothing is sent and it stays listed', async () => {
  const made = await savedByBase(s => s.addMixedBatchDownload({ tracks: [{ id: 6, service: 'deezer' }, { id: 5, service: 'qobuz' }], playlistName: 'Road Trip', title: 'Road Trip', totalTracks: 2 }), 'ok', 'fail')
  const saved = JSON.parse(JSON.stringify(made.store.downloads)).map((d: any) => { delete d.tracks; delete d.sources; return d })
  for (const s of stores.splice(0)) s.$dispose()
  const { store } = await open({ saved })
  await store.retryFailedTracks(saved[0].id)
  expect(downloads()).toEqual([])
  expect(store.downloads.map((d: any) => [d.status, d.failedTracks.length])).toEqual([['error', 1]])
})

// Review of v2: a place is taken only from the exact list a row was made from, and only for a song that is in it once.
test('#233 an older Deezer playlist failure has no trustworthy place on record: it is not sent to a guessed one, and stays listed', async () => {
  deezerPlaylist()
  // The Link Analyzer made such rows from placeholder tracks, so the ids the row collected are not in playlist order.
  const { store, row } = await savedByBase(s => s.addPlaylistDownload({ id: 5, title: 'Road', creator: { name: 'Me' } } as any, Array(3).fill({ id: 0, title: '' }) as any), 'ok', 'fail', 'ok')
  await store.retryFailedTracks(row.id)
  expect(downloads()).toEqual([])
  expect(store.downloads.map((d: any) => [d.status, d.failedTracks.length])).toEqual([['error', 1]])
})

test('#233 an older batch failure of a song that is in the batch twice is not sent to a guessed place; the others go to theirs', async () => {
  const { store, row } = await savedByBase(s => s.addBatchDownload({ trackIds: [8, 9, 8], playlistName: 'Mix', title: 'Mix', totalTracks: 3, service: 'deezer' }), 'fail', 'fail', 'fail')
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/download', { trackId: 9, playlistName: 'Mix', playlistPosition: 2 }]])
  expect(row.failedTracks.map((f: any) => String(f.trackId))).toEqual(['8', '8'])
})

// Review of v2: once the accepted song runs, the row's track list no longer holds the refused one.
test('#233 an older failure a service refuses can still be retried later, after the row has moved on', async () => {
  const { store, row, downloader, qobuzAuth } = await savedByBase(s => s.addMixedBatchDownload({ tracks: [{ id: 6, service: 'deezer' }, { id: 5, service: 'qobuz' }], playlistName: 'Road Trip', title: 'Road Trip', totalTracks: 2 }), 'fail', 'fail')
  qobuzAuth.isLoggedIn = () => false
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.status])).toEqual([['/api/download', 200], ['/api/qobuz/download', 401]])
  await settle(downloader, row, 'ok')
  expect([row.status, row.failedTracks.map((f: any) => String(f.trackId))]).toEqual(['error', ['5']])
  qobuzAuth.isLoggedIn = () => true
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/qobuz/download', { trackId: 5, playlistName: 'Road Trip', playlistPosition: 2 }]])
})

test('#233 an older Qobuz album failure is not guessed: nothing is sent, and the row and its failed track stay', async () => {
  const { store, row, toasts } = await savedByBase(s => s.addQobuzAlbumDownload({ type: 'album', id: 'alb1', data: { title: 'LP', artist: { name: 'Various Artists' } } }), 'fail', 'ok')
  await store.retryFailedTracks(row.id)
  expect(downloads()).toEqual([])
  expect(store.downloads.map((d: any) => [d.id, d.status, d.failedTracks.length])).toEqual([[row.id, 'error', 1]])
  expect(toasts.toasts.some((t: any) => t.type === 'error')).toBe(true)
})

test('#233 unchanged: a Deezer album track is retried by album id', async () => {
  fakeDeezer(url => !url.includes('/tracks') ? { id: 9, title: 'LP', artist: { name: 'A' } } : { data: [{ id: 91, title: 'A', track_position: 1, disk_number: 1 }, { id: 92, title: 'B', track_position: 2, disk_number: 1 }] })
  const { store, downloader } = await open()
  await store.addAlbumDownload({ id: 9, title: 'LP', artist: { name: 'A' } } as any, [{ id: 91 }, { id: 92 }] as any)
  const row = store.downloads[0]
  await settle(downloader, row, 'ok', 'fail')
  posts = []
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/download', { trackId: 92, albumId: 9 }]])
})

test('#233 a position must be a whole number above zero; anything else is ignored, on both services', async () => {
  const { downloader } = await open()
  const { call } = await makeServer(SETTINGS(dir))
  for (const handler of ['handleDownload', 'handleQobuzDownload']) {
    for (const bad of [0, -1, 1.5, true, [7], '0xA', '7', null]) {
      asked = []
      await call(handler, { trackId: 6, playlistName: 'Mix', playlistPosition: bad })
      expect([handler, bad, asked[0].playlistPosition]).toEqual([handler, bad, undefined])
      expect(asked[0].playlistName).toBe('Mix')
    }
    asked = []
    await call(handler, { trackId: 8, playlistName: 'Mix', playlistPosition: 12 })
    expect(asked[0].playlistPosition).toBe(12)
  }
  downloader.clearAll()
})

// ---- #205 through the store (it needs this file's store rig) ---------------------------------------------------
// The first #205 attempt made a failed row vanish when its Retry could not load the list (release review, HIGH 2).
test('#205 Retry on a failed playlist whose list Deezer keeps refusing leaves a failed row that says why', async () => {
  let refuse = false
  const next = 'https://api.deezer.com/next'
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, title: `T${from + i}` }))
  fakeDeezer(url => !url.includes('/tracks') ? { id: 5, title: 'Long', creator: { name: 'Me' } }
    : Number(new URL(url).searchParams.get('index') || 0) === 0 ? { data: page(1, 100), next }
    : refuse ? { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } } : { data: page(101, 50) })
  const realTimeout = globalThis.setTimeout
  ;(globalThis as any).setTimeout = ((fn: any, ms = 0, ...a: any[]) => realTimeout(fn, Math.min(ms, 20), ...a)) as any   // retry back-off, quickly
  undo.push(() => { globalThis.setTimeout = realTimeout })
  const { store, downloader } = await open()
  await store.addPlaylistDownload({ id: 5, title: 'Long', creator: { name: 'Me' } } as any, [] as any)
  let row = store.downloads[0]
  expect(row.totalTracks).toBe(150)
  await settle(downloader, row, ...Array.from({ length: 150 }, (_, i) => (i === 0 ? 'fail' : 'ok') as 'ok' | 'fail'))
  refuse = true
  await store.retryDownload(row.id)                                              // the Retry button
  expect(store.downloads.length).toBe(1)
  row = store.downloads[0]
  expect(row.status).toBe('error')
  expect(row.error).toContain('Deezer is limiting requests')
  expect(row.title).toBe('Long')
}, 20000)

// ---- rows the 2.6.11 store had already retried -----------------------------------------------------------------
// 2.6.11 sent every "Retry failed" to Deezer and then recorded the retried song as Deezer's in the row's track list.
// The row is made, failed, retried and failed again by that store, saved, and loaded by the store under test.
async function savedByBaseAfterItsOwnRetry(make: (store: any) => Promise<void>, ...verdicts: Array<'ok' | 'fail'>) {
  fakeDeezer(() => ({ error: { type: 'DataException', message: 'no data', code: 800 } }))   // no album to look up; never the network
  const old = await open({ impl: 'base' })
  await make(old.store)
  const first = old.store.downloads[0]
  await settle(old.downloader, first, ...verdicts)
  posts = []
  await old.store.retryFailedTracks(first.id)
  expect(downloads().every(p => p.url === '/api/download' && p.status === 200)).toBe(true)   // it went to Deezer, and was taken
  await settle(old.downloader, first, ...first.trackIds.map(() => 'fail' as const))
  const saved = JSON.parse(JSON.stringify(old.store.downloads))
  for (const s of stores.splice(0)) s.$dispose()
  const now = await open({ saved })
  return { ...now, row: now.store.downloads[0] }
}
const listed = (store: any) => store.downloads.map((d: any) => [d.status, d.failedTracks.length])

test('#233 a Qobuz album failure 2.6.11 already retried on Deezer is not sent to Deezer again: it stays listed', async () => {
  const { store, row } = await savedByBaseAfterItsOwnRetry(s => s.addQobuzAlbumDownload({ type: 'album', id: 'alb1', data: { title: 'LP', artist: { name: 'Various Artists' } } }), 'ok', 'fail')
  expect(row.tracks.map((t: any) => t.source)).toEqual(['deezer'])                // what 2.6.11 left on the row
  await store.retryFailedTracks(row.id)
  expect(downloads()).toEqual([])
  expect(listed(store)).toEqual([['error', 1]])
})

test('#233 the same for a Qobuz playlist failure', async () => {
  const { store, row } = await savedByBaseAfterItsOwnRetry(s => s.addQobuzAlbumDownload({ type: 'playlist', id: '77', data: { name: 'Chill', owner: { name: 'Me' } } }), 'ok', 'fail')
  await store.retryFailedTracks(row.id)
  expect(downloads()).toEqual([])
  expect(listed(store)).toEqual([['error', 1]])
})

test('#233 a Qobuz batch failure 2.6.11 already retried on Deezer goes to Qobuz, in its place', async () => {
  const { store, row } = await savedByBaseAfterItsOwnRetry(s => s.addBatchDownload({ trackIds: [11, 12], playlistName: 'Mix', title: 'Mix', totalTracks: 2, service: 'qobuz' }), 'ok', 'fail')
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/qobuz/download', { trackId: 12, playlistName: 'Mix', playlistPosition: 2 }]])
})

test('#233 a "both services" failure 2.6.11 already retried has no trustworthy service left: nothing is sent, it stays listed', async () => {
  const { store, row } = await savedByBaseAfterItsOwnRetry(s => s.addMixedBatchDownload({ tracks: [{ id: 6, service: 'deezer' }, { id: 5, service: 'qobuz' }], playlistName: 'Road Trip', title: 'Road Trip', totalTracks: 2 }), 'ok', 'fail')
  await store.retryFailedTracks(row.id)
  expect(downloads()).toEqual([])
  expect(listed(store)).toEqual([['error', 1]])
})

test('#233 unchanged: a Deezer batch failure 2.6.11 already retried still goes to Deezer, in its place', async () => {
  const { store, row } = await savedByBaseAfterItsOwnRetry(s => s.addBatchDownload({ trackIds: [1, 2, 3], playlistName: 'Mix', title: 'Mix', totalTracks: 3, service: 'deezer' }), 'ok', 'fail', 'ok')
  await store.retryFailedTracks(row.id)
  expect(downloads().map(p => [p.url, p.body])).toEqual([['/api/download', { trackId: 2, playlistName: 'Mix', playlistPosition: 2 }]])
})
