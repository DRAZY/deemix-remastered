// #242: "On app launch" syncs started before the window had signed in with the saved login.
// Run by tests/launchWaitsForLogin.test.ts in its own bun process: it replaces a real service module (deezerPublicApi).
import { afterEach, expect, mock, test } from 'bun:test'
import * as fs from 'fs'
import { request } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
const TREE = join(import.meta.dir, '..', '..') // the repository itself
const ROOT = fs.mkdtempSync(join(tmpdir(), 'rc242-'))
let userData = ROOT
mock.module('electron', () => ({ app: { getPath: () => userData, getVersion: () => '0', getAppPath: () => process.cwd(), isPackaged: false, on() {}, whenReady: () => Promise.resolve() }, safeStorage: { isEncryptionAvailable: () => false } }))
mock.module(TREE + '/electron/services/deezerPublicApi.ts', () => ({
  fetchDeezerPublicJson: async () => ({ error: { message: 'stubbed' } }), fetchDeezerPublicPaginated: async () => [],
  joinChunks: (c: any[]) => c.join(''), DeezerQuotaError: class extends Error {}
}))
console.log = () => {}
console.error = () => {}
console.warn = () => {}

const tick = (ms = 15) => new Promise(r => setTimeout(r, ms))
const until = async (ok: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await tick(5); if (!ok()) throw new Error('timed out waiting') }
let n = 0
const ALL = { includeAlbums: true, includeSingles: true, includeEPs: true, includeCompilations: true, includeFeatures: true, minReleaseDate: null }
const make = (kind: Kind, id: string, more: any = {}) => kind === 'artists'
  ? { id, source: 'deezer', sourceArtistId: id, sourceArtistName: 'A' + id, sourceArtistUrl: '', schedule: 'launch', enabled: true, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, knownAlbumIds: [], failedAlbums: [], partialAlbums: [], totalAlbumsDownloaded: 0, totalTracksDownloaded: 0, downloadPath: ROOT, filters: { ...ALL }, firstSyncMode: 'subscribe-forward', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', origin: 'manual', lastSeenInFavoritesAt: null, ...more }
  : { id, source: 'deezer', sourcePlaylistId: id, sourcePlaylistName: 'P' + id, sourcePlaylistUrl: '', schedule: 'launch', enabled: true, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, knownTrackIds: [], failedTracks: [], totalTracksDownloaded: 0, m3uPath: null, downloadPath: ROOT, createdAt: '2026-01-01T00:00:00.000Z', origin: 'manual', lastSeenInFavoritesAt: null, ...more }

type Kind = 'artists' | 'playlists'
const KINDS: Kind[] = ['artists', 'playlists']
let cleanup: Array<() => void> = []
afterEach(() => { for (const f of cleanup) f(); cleanup = [] })
// A sync engine whose listings are recorded and held until released; state lives in a fresh userData folder.
async function engine(kind: Kind, records: any[]) {
  const eng: any = kind === 'artists' ? (await import(TREE + '/electron/services/artistSync.ts')).artistSync : (await import(TREE + '/electron/services/playlistSync.ts')).playlistSync
  const { downloader } = await import(TREE + '/electron/services/downloader.ts')
  const started: string[] = []; const gates = new Map<string, () => void>()
  const list = async (id: string) => { started.push(id); await new Promise<void>(r => gates.set(id, r)); return [] }
  eng.fetchDeezerArtistDiscography = list
  eng.fetchDeezerPlaylist = async (id: string) => ({ tracks: await list(id) })
  eng.fetchDeezerPlaylistInfo = async () => ({})
  eng.setSettingsProvider(() => ({ maxConcurrentDownloads: 1, createPlaylistFile: false, downloadPath: ROOT }) as any)
  userData = join(ROOT, String(++n)); fs.mkdirSync(userData, { recursive: true })
  fs.writeFileSync(join(userData, kind === 'artists' ? 'artist-sync.json' : 'playlist-sync.json'), JSON.stringify(kind === 'artists' ? { artists: records } : { playlists: records }))
  cleanup.push(() => {
    if (eng.schedulerInterval) { clearInterval(eng.schedulerInterval); eng.schedulerInterval = null }
    eng.activeSyncs.clear(); eng.cancelRequested?.clear(); eng.launchQueue = []; eng.isInitialized = false
  })
  return {
    eng, downloader, started,
    release: (id: string) => { gates.get(id)!(); gates.delete(id) },
    sync: (id: string) => (kind === 'artists' ? eng.syncArtist(id) : eng.syncPlaylist(id))
  }
}
const deferred = () => { let open!: () => void; const p = new Promise<void>(r => { open = r }); return { p, open } }
const four = (kind: Kind) => ['1', '2', '3', '4'].map(id => make(kind, id))

// ---- the fix: the engines hold their launch syncs until they are told the sign-in is answered ----------------------

test('#242 launch syncs wait for the sign-in, then start, never more than three, the fourth when one ends', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind, four(kind))
    const signedIn = deferred()
    await e.eng.init(signedIn.p); await tick(40)
    expect([kind, e.started]).toEqual([kind, []])                        // before the #242 fix: ['1', '2', '3'], before any login
    signedIn.open(); await until(() => e.started.length === 3)
    expect(e.started).toEqual(['1', '2', '3'])
    e.release('2'); await until(() => e.started.length === 4)
    expect(e.started).toEqual(['1', '2', '3', '4'])
    cleanup.splice(0).forEach(f => f())
  }
})

test('#242 a sync that ends while the launch syncs wait does not start them early', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind, [...four(kind), make(kind, 'm', { schedule: 'manual' })])
    const signedIn = deferred()
    await e.eng.init(signedIn.p)
    void e.sync('m'); await until(() => e.started.includes('m'))
    e.release('m'); await until(() => e.eng.getActiveSyncIds().length === 0); await tick(40)
    expect([kind, e.started]).toEqual([kind, ['m']])
    signedIn.open(); await until(() => e.started.length === 4)
    expect(e.started).toEqual(['m', '1', '2', '3'])
    cleanup.splice(0).forEach(f => f())
  }
})

test('#242 Clear All, a backup restore or shutdown while the launch syncs wait drops them (the #229 rules hold through the wait)', async () => {
  for (const kind of KINDS) {
    for (const what of ['clear', 'restore', 'shutdown'] as const) {
      const e = await engine(kind, four(kind))
      const signedIn = deferred()
      await e.eng.init(signedIn.p); await tick(20)
      if (what === 'clear') e.downloader.clearAll()
      if (what === 'restore') await e.eng.replaceState(four(kind))
      if (what === 'shutdown') await e.eng.shutdown()
      signedIn.open(); await tick(60)
      expect([kind, what, e.started]).toEqual([kind, what, []])
      cleanup.splice(0).forEach(f => f())
    }
  }
})

// ---- what already worked keeps working ----------------------------------------------------------------------

test('init() without a sign-in to wait for starts the launch syncs at once, as before', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind, four(kind))
    await e.eng.init(); await tick(40)
    expect([kind, e.started]).toEqual([kind, ['1', '2', '3']])
    cleanup.splice(0).forEach(f => f())
  }
})

// ---- the server's side: when the sign-in counts as answered ---------------------------------------------------------

async function withServer(run: (server: any, send: (path: string, body?: any) => Promise<number>) => Promise<void>) {
  const { DeemixServer } = await import(TREE + '/electron/server.ts')
  const server: any = new DeemixServer('127.0.0.1', 30000 + Math.floor(Math.random() * 20000))
  await server.start()
  const port = server.getPort()
  const send = (path: string, body?: any) => new Promise<number>((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', headers: { Host: `127.0.0.1:${port}`, 'X-Deemix-Token': server.getApiToken(), 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)) })
    req.on('error', () => resolve(0))
    if (body) req.write(JSON.stringify(body))
    req.end()
  })
  try { await run(server, send) } finally { server.stop() }
}
const state = (p: Promise<void>) => { const s = { done: false }; p.then(() => { s.done = true }); return s }

test('#242 the sign-in is answered by the window\'s status check (no saved login: Qobuz only, or not signed in)', async () => {
  await withServer(async (server, send) => {
    const s = state(server.whenSignedIn(60_000))
    expect(await send('/api/queue')).toBe(200); await tick(20)
    expect(s.done).toBe(false)                                           // other requests do not count
    expect(await send('/api/auth/status')).toBe(200); await tick(20)
    expect(s.done).toBe(true)
  })
})

test('#242 the sign-in is answered by a login with the saved ARL, also when it fails', async () => {
  await withServer(async (server, send) => {
    const s = state(server.whenSignedIn(60_000))
    expect(await send('/api/auth/login', { arl: 'too-short' })).toBe(401); await tick(20)   // rejected before any request to Deezer
    expect(s.done).toBe(true)
  })
})

test('#242 a window that never asks holds the launch syncs only for the bounded wait', async () => {
  await withServer(async (server) => {
    const s = state(server.whenSignedIn(150))
    await tick(60); expect(s.done).toBe(false)
    await tick(200); expect(s.done).toBe(true)
  })
})

test('#242 main.ts hands both engines the same bounded sign-in wait, made before either engine starts', () => {
  const main = fs.readFileSync(TREE + '/electron/main.ts', 'utf8')
  const made = main.match(/const (\w+) = server!?\.whenSignedIn\((\d[\d_]*)\)/)
  expect(made).not.toBeNull()
  const ms = Number(made![2].replace(/_/g, ''))
  expect(ms).toBeGreaterThanOrEqual(15_000); expect(ms).toBeLessThanOrEqual(120_000)   // longer than a slow login, never unbounded
  const at = main.indexOf(made![0])
  expect(main.indexOf(`playlistSync.init(${made![1]})`)).toBeGreaterThan(at)
  expect(main.indexOf(`artistSync.init(${made![1]})`)).toBeGreaterThan(at)
  expect(main).not.toMatch(/Sync\.init\(\)/)
})
