import { afterEach, expect, mock, test } from 'bun:test'
import fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const dir = join(tmpdir(), 'deemix-test')
mock.module('electron', () => ({
  app: { getPath: () => dir, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
fs.mkdirSync(dir, { recursive: true })

const wait = (ms = 5) => new Promise(r => setTimeout(r, ms))
let undo: (() => void)[] = []
afterEach(async () => { undo.forEach(f => f()); undo = [] })

const engines = {
  artist: { module: async () => (await import('../electron/services/artistSync')).artistSync as any, list: 'artists', sync: 'syncArtist', fetch: 'fetchDeezerArtistDiscography' },
  playlist: { module: async () => (await import('../electron/services/playlistSync')).playlistSync as any, list: 'playlists', sync: 'syncPlaylist', fetch: 'fetchDeezerPlaylist' }
}
const entry = (n: number, over = {}) => ({
  id: `e${n}`, source: 'deezer', sourceArtistId: String(n), sourceArtistName: 'A', sourcePlaylistId: String(n), sourcePlaylistName: 'P',
  schedule: 'launch', enabled: true, lastSyncAt: null, lastSyncStatus: null, firstSyncMode: 'subscribe-forward', filters: {},
  knownAlbumIds: [], failedAlbums: [], partialAlbums: [], knownTrackIds: [], failedTracks: [],
  totalAlbumsDownloaded: 0, totalTracksDownloaded: 0, ...over
})

async function setUp(kind: keyof typeof engines, entries: any[]) {
  const spec = engines[kind], engine = await spec.module()
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const auth = deezerAuth as any
  let loggedIn = false
  auth.isLoggedIn = () => loggedIn
  engine.loadState = async () => {}
  engine.saveState = async () => {}
  engine.state = { [spec.list]: entries }
  undo.push(() => { engine.shutdown(); for (const k of ['loadState', 'saveState', spec.fetch, 'fetchDeezerPlaylistInfo', 'albumPassesFilters']) delete engine[k]; delete auth.isLoggedIn })
  return { engine, spec, logIn: () => { loggedIn = true; auth.emit('login', {}) } }
}

for (const kind of ['artist', 'playlist'] as const) {
  test(`"On launch" ${kind} syncs wait for the login, then all of them run`, async () => {
    const { engine, spec, logIn } = await setUp(kind, [1, 2, 3, 4, 5].map(n => entry(n)))
    const asked: string[] = []
    let active = 0, most = 0
    engine[spec.fetch] = async (id: string) => {
      asked.push(id); most = Math.max(most, ++active); await wait(); active--
      return kind === 'artist' ? [] : { tracks: [] }
    }
    engine.fetchDeezerPlaylistInfo = async () => ({})
    await engine.init()
    await wait(30)
    expect(asked).toEqual([])
    logIn()
    await wait(80)
    expect(asked.sort()).toEqual(['1', '2', '3', '4', '5'])
    expect(most).toBeLessThanOrEqual(3)
    logIn() // logging in again is not a new launch
    await wait(30)
    expect(asked.length).toBe(5)
  })
}

test('"only new releases" still skips the back catalogue when the first check failed', async () => {
  const { engine } = await setUp('artist', [entry(1, { schedule: 'manual' })])
  const { downloader } = await import('../electron/services/downloader')
  const d = downloader as any
  let queued = 0
  d.download = async () => { queued++; throw new Error('counted') }
  engine.fetchDeezerAlbumTracks = async () => [{ id: 1, title: 't' }]
  undo.push(() => { delete d.download; delete engine.fetchDeezerAlbumTracks })
  engine.albumPassesFilters = () => true
  engine.fetchDeezerArtistDiscography = async () => { throw new Error('offline') }
  await engine.syncArtist('e1')
  await engine.syncArtist('e1')
  engine.fetchDeezerArtistDiscography = async () => [{ id: 10, title: 'Old' }, { id: 11, title: 'Older' }]
  await engine.syncArtist('e1')
  expect(queued).toBe(0)
  expect(engine.state.artists[0].knownAlbumIds).toEqual(['10', '11'])
})

test('the unfinished first check survives a backup and ends with a reset', async () => {
  const { engine } = await setUp('artist', [entry(1, { schedule: 'manual' })])
  engine.fetchDeezerArtistDiscography = async () => { throw new Error('offline') }
  await engine.syncArtist('e1')
  await engine.replaceState(JSON.parse(JSON.stringify(engine.state.artists)))
  expect(engine.state.artists[0].firstSyncPending).toBe(true)
  await engine.resetArtist('e1')
  expect(engine.state.artists[0].firstSyncPending).toBe(false)
})
