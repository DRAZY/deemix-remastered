import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Minimal browser surface the stores touch outside Vue.
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}
;(globalThis as any).document = (globalThis as any).document ?? {
  createElement: () => ({}),
  documentElement: { setAttribute() {}, removeAttribute() {}, classList: { add() {}, remove() {}, toggle() {} }, style: { setProperty() {} } }
}
;(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k)
}

const realFetch = globalThis.fetch
let sent: { path: string; body: any }[] = []
beforeEach(() => {
  sent = []
  memory.clear()
  globalThis.fetch = (async (url: any, init?: any) => {
    const { pathname } = new URL(String(url))
    if (/^\/api\/(qobuz\/)?download/.test(pathname)) sent.push({ path: pathname, body: JSON.parse(init.body) })
    return Response.json({ id: 'dl_9', downloadId: 'dl_9', ids: ['dl_9'], tracks: [], queue: [] })
  }) as any
})
afterAll(async () => {
  // Loading settings pushes them to the server a moment later; don't leave that to the next test file.
  const { SETTINGS_PUSH_DELAY_MS } = await import('../src/stores/downloadStore')
  await new Promise(r => setTimeout(r, SETTINGS_PUSH_DELAY_MS + 100))
  globalThis.fetch = realFetch
})

async function store(...rows: any[]) {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useDownloadStore } = await import('../src/stores/downloadStore')
  const downloads = useDownloadStore()
  downloads.downloads = rows.map(r => ({ id: 'row', title: 'T', status: 'error', progress: 0, addedAt: '', ...r }))
  return downloads
}

test('failed tracks are retried on the service they came from, in the same place', async () => {
  const failed = (over = {}) => [{ id: 'dl_1', trackId: 12345, title: 't', ...over }]
  const qobuzAlbum = { type: 'album', source: 'qobuz', totalTracks: 9, artist: 'A', album: { id: 'abc', title: 'Alb', source: 'qobuz', qobuzType: 'album' } }
  await (await store({ ...qobuzAlbum, failedTracks: failed() })).retryFailedTracks('row')
  await (await store({ ...qobuzAlbum, title: 'Mix', album: { id: '77', title: 'Mix', qobuzType: 'playlist' }, failedTracks: failed({ position: 4 }) })).retryFailedTracks('row')
  await (await store({ type: 'playlist', playlist: { id: 1, title: 'P' }, source: 'deezer', failedTracks: failed({ position: 7 }) })).retryFailedTracks('row')
  // A row with songs from both services goes by each song.
  const mixed = { type: 'playlist', sources: ['deezer', 'qobuz'], batchConfig: { trackIds: [12345], playlistName: 'M' } }
  await (await store({ ...mixed, failedTracks: failed({ source: 'qobuz', position: 2 }) })).retryFailedTracks('row')
  expect(sent).toEqual([
    { path: '/api/qobuz/download', body: { trackId: 12345, partOfAlbum: true, album: { title: 'Alb', artist: 'A', totalTracks: 9 } } },
    { path: '/api/qobuz/download', body: { trackId: 12345, playlistName: 'Mix', playlistPosition: 4 } },
    { path: '/api/download', body: { trackId: 12345, playlistName: 'P', playlistPosition: 7 } },
    { path: '/api/qobuz/download', body: { trackId: 12345, playlistName: 'M', playlistPosition: 2 } }
  ])
})

test('a batch is retried on its own service', async () => {
  const batch = { trackIds: [1, 2], playlistName: 'B', title: 'B', totalTracks: 2 }
  const downloads = await store()
  await downloads.addBatchDownload({ ...batch, service: 'qobuz' })
  await downloads.addMixedBatchDownload({ ...batch, tracks: [{ id: 1, service: 'deezer' }, { id: 2, service: 'qobuz' }] })
  for (const row of [...downloads.downloads]) { row.status = 'error'; await downloads.retryDownload(row.id) }
  const first = sent.slice(0, 2), again = sent.slice(2)
  expect(first.map(s => s.path)).toEqual(['/api/qobuz/download-batch', '/api/download/mixed-batch'])
  expect(again).toEqual([first[1], first[0]])
})

test('a Qobuz batch saved by an older version goes to Qobuz too', async () => {
  await (await store({ type: 'playlist', source: 'qobuz', batchConfig: { trackIds: [1], playlistName: 'B' } })).retryDownload('row')
  expect(sent.map(s => s.path)).toEqual(['/api/qobuz/download-batch'])
})

test('retrying "Refresh tags" refreshes tags instead of downloading', async () => {
  const album = { type: 'album', refresh: true, album: { id: 5, title: 'R', artist: { name: 'a' } } }
  await (await store(album)).retryDownload('row')
  await (await store({ ...album, failedTracks: [{ id: 'dl_1', trackId: 3, title: 't' }] })).retryFailedTracks('row')
  await (await store({ type: 'playlist', refresh: true, playlist: { id: 6, title: 'P' } })).retryDownload('row')
  expect(sent).toEqual([
    { path: '/api/download/album', body: { albumId: 5, refreshTags: true } },
    { path: '/api/download/album', body: { albumId: 5, refreshTags: true } },
    { path: '/api/download/playlist', body: { playlistId: 6, refreshTags: true } }
  ])
})

test('a "Refresh tags" row interrupted by closing the app can be retried', async () => {
  memory.set('downloads', JSON.stringify([{ id: 'row', type: 'album', refresh: true, title: 'R', status: 'downloading', album: { id: 5 } }]))
  const downloads = await store()
  await downloads.init()
  expect(downloads.downloads[0].status).toBe('error')
})

test('the server passes the playlist name and position on', async () => {
  const { DeemixServer } = await import('../electron/server')
  const { downloader } = await import('../electron/services/downloader')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const { qobuzAuth } = await import('../electron/services/qobuzAuth')
  const queued: any[] = []
  const d = downloader as any, a = deezerAuth as any, q = qobuzAuth as any
  d.download = async (o: any) => { queued.push(o); return 'dl' }
  a.isLoggedIn = q.isLoggedIn = () => true
  try {
    const server: any = Object.assign(Object.create(DeemixServer.prototype), {
      settings: { downloadPath: join(tmpdir(), 'deemix-test'), quality: 'MP3_320' },
      parseBody: async () => ({ trackId: 12345, playlistName: 'P', playlistPosition: 7 }),
      sendJSON() {}
    })
    await server.handleDownload({}, {})
    await server.handleQobuzDownload({}, {})
  } finally {
    delete d.download; delete a.isLoggedIn; delete q.isLoggedIn
  }
  expect(queued.map(o => [o.service, o.playlistName, o.playlistPosition, o.isSingle])).toEqual([[undefined, 'P', 7, false], ['qobuz', 'P', 7, false]])
})
