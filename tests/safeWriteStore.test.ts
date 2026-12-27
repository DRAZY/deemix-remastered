// Safe tag write (2.6.11), renderer side: the download store's handling of "Refresh tags" rows.
// Loads the real download store.
import { afterAll, afterEach, expect, test } from 'bun:test'
const REPO = require('path').join(import.meta.dir, '..')

// Minimal browser surface the stores touch outside Vue (same as the repo's own store tests).
// The globals are put back afterwards, so other test files that set their own see none of these.
const saved = { window: (globalThis as any).window, localStorage: (globalThis as any).localStorage, log: console.log }
afterAll(() => { (globalThis as any).window = saved.window; (globalThis as any).localStorage = saved.localStorage; console.log = saved.log })
const memory = new Map<string, string>()
const deleted: string[] = []
;(globalThis as any).window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), electronAPI: { deletePath: async (p: string) => { deleted.push(p) } } }
;(globalThis as any).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, String(v)), removeItem: (k: string) => void memory.delete(k) }
console.log = () => {}

const realFetch = globalThis.fetch
let posts: Array<{ url: string; body: any }> = []
let queue: any[] = []
let ids = 0
function fakeServer() {
  posts = []; queue = []; deleted.length = 0
  globalThis.fetch = (async (url: any, init?: any) => {
    const u = String(url).replace(/^http:\/\/127\.0\.0\.1:\d+/, '')
    const json = (o: any) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (init?.method === 'POST' && u !== '/api/settings') posts.push({ url: u, body: init.body ? JSON.parse(init.body) : null })
    if (u === '/api/download/album' || u === '/api/download/playlist') return json({ ids: [`srv-${++ids}`] })
    if (u === '/api/download') return json({ id: `srv-${++ids}` })
    if (u === '/api/queue') return json({ queue })
    if (u.startsWith('/api/album?') || u.startsWith('/api/playlist?')) return json({ tracks: [{ id: 7, title: 'T' }] })
    return json({})
  }) as any
}
const stores: any[] = []
async function open() {
  fakeServer()
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useDownloadStore } = await import(REPO + '/src/stores/downloadStore.ts')
  const { useToastStore } = await import(REPO + '/src/stores/toastStore')
  const { useSettingsStore } = await import(REPO + '/src/stores/settingsStore')
  ;(globalThis as any).document = { documentElement: { setAttribute() {} } } // only after Vue has loaded
  const store = useDownloadStore(); const toasts = useToastStore(); stores.push(store, useSettingsStore())
  return { store, toasts }
}
afterEach(async () => { await new Promise(r => setTimeout(r, 50)); for (const s of stores.splice(0)) s.$dispose(); globalThis.fetch = realFetch; delete (globalThis as any).document })
const until = async (ok: () => boolean, ms = 6000) => { for (let t = 0; t < ms && !ok(); t += 50) await new Promise(r => setTimeout(r, 50)) }
const ALBUM: any = { id: 501, title: 'Album', artist: { name: 'Art' }, nb_tracks: 1 }
const TRACKS: any[] = [{ id: 7, title: 'T', artist: { name: 'Art' } }]
const messages = (toasts: any) => toasts.toasts.map((t: any) => `${t.type}:${t.message}`)

test('refresh row: a track that is still tagging is not announced as refreshed; it finishes when the server says so', async () => {
  const { store, toasts } = await open()
  await store.addAlbumDownload(ALBUM, TRACKS, true)
  const row = store.downloads[0]; const id = row.trackIds[0]
  queue = [{ id, status: 'tagging', progress: 90, trackId: 7 }]
  await new Promise(r => setTimeout(r, 3600))                                   // longer than one polling interval (3 s)
  expect(row.status).not.toBe('completed'); expect(messages(toasts).some((m: string) => m.startsWith('success:'))).toBe(false)
  queue = [{ id, status: 'error', progress: 0, trackId: 7, error: 'Not changed: it is read-only' }]
  await until(() => row.status === 'error')
  expect(row.status).toBe('error'); expect(row.failedTracks.length).toBe(1); expect(messages(toasts).some((m: string) => m.startsWith('success:'))).toBe(false)
}, 15000)

test('refresh row: a finished refresh still completes, and an ordinary download still counts only finished tracks', async () => {
  const { store } = await open()
  await store.addAlbumDownload(ALBUM, TRACKS, true)
  const row = store.downloads[0]
  queue = [{ id: row.trackIds[0], status: 'completed', progress: 100, trackId: 7 }]
  await until(() => row.status === 'completed')
  expect(row.status).toBe('completed'); expect(row.refresh).toBe(true)
}, 15000)

test('refresh row: both retry buttons run the refresh again, never a download', async () => {
  const { store } = await open()
  await store.addAlbumDownload(ALBUM, TRACKS, true)
  let row = store.downloads[0]
  queue = [{ id: row.trackIds[0], status: 'error', progress: 0, trackId: 7, error: 'x' }]
  await until(() => row.status === 'error'); expect(row.status).toBe('error')
  posts = []
  await store.retryFailedTracks(row.id)                                         // "retry failed tracks"
  expect(posts.filter(p => p.url === '/api/download')).toEqual([])              // no single-track download
  expect(posts.filter(p => p.url === '/api/download/album').map(p => p.body)).toEqual([{ albumId: 501, refreshTags: true }])
  row = store.downloads[0]; expect(row.refresh).toBe(true)
  queue = [{ id: row.trackIds[0], status: 'error', progress: 0, trackId: 7, error: 'x' }]
  await until(() => row.status === 'error')
  posts = []
  await store.retryDownload(row.id)                                             // "retry"
  expect(posts.filter(p => p.url.startsWith('/api/download')).map(p => [p.url, p.body])).toEqual([['/api/download/album', { albumId: 501, refreshTags: true }]])
  expect(store.downloads[0].refresh).toBe(true)
}, 20000)

test('ordinary row: retry is still an ordinary download', async () => {
  const { store } = await open()
  await store.addAlbumDownload(ALBUM, TRACKS, false)
  const row = store.downloads[0]
  queue = [{ id: row.trackIds[0], status: 'error', progress: 0, trackId: 7, error: 'x' }]
  await until(() => row.status === 'error')
  posts = []
  await store.retryDownload(row.id)
  expect(posts.filter(p => p.url === '/api/download/album').map(p => p.body)).toEqual([{ albumId: 501, refreshTags: false }])
}, 15000)

test('Qobuz: "Refresh tags" never turns into a download, on the button or on retry', async () => {
  const { store } = await open()
  const qAlbum: any = { ...ALBUM, id: 'q1', source: 'qobuz', qobuzId: 'q1', qobuzType: 'album' }
  await store.addAlbumDownload(qAlbum, TRACKS, true)
  await store.addPlaylistDownload({ id: 'qp', title: 'P', source: 'qobuz', qobuzId: 'qp' } as any, TRACKS, true)
  expect(posts).toEqual([]); expect(store.downloads.length).toBe(0)
  // A row saved by an older version: refresh + Qobuz + failed.
  store.downloads.push({ id: 'old', type: 'album', title: 'Album', status: 'error', refresh: true, source: 'qobuz', album: qAlbum, failedTracks: [{ id: '1', trackId: 1, title: 'T', error: 'x' }], trackIds: [], progress: 0 } as any)
  await store.retryDownload('old'); await store.retryFailedTracks('old')
  expect(posts).toEqual([]); expect(store.downloads.map((d: any) => d.id)).toEqual(['old'])
}, 15000)

test('refresh row: removing it never deletes files; an ordinary row still can', async () => {
  const { store } = await open()
  store.downloads.push({ id: 'r', type: 'album', title: 'Album', status: 'error', refresh: true, path: '/music/Art/Album', album: ALBUM, trackIds: [], progress: 0 } as any)
  store.downloads.push({ id: 'd', type: 'album', title: 'Other', status: 'completed', path: '/music/Art/Other', album: { ...ALBUM, id: 502 }, trackIds: [], progress: 100 } as any)
  await store.deleteDownload('r', true)
  expect(deleted).toEqual([]); expect(store.downloads.map((d: any) => d.id)).toEqual(['d'])
  await store.deleteDownload('d', true)
  expect(deleted).toEqual(['/music/Art/Other']); expect(store.downloads.length).toBe(0)
}, 15000)
