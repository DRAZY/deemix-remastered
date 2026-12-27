// Run by tests/syncLaunchCancel.test.ts in its own bun process: it replaces a real service module.
// #229 against the real sync engines.
// The Deezer listings and the downloader's download() are stubbed; state is loaded from and saved to real files.
import { afterEach, expect, mock, test } from 'bun:test'
import * as fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
const REPO = require('path').join(import.meta.dir, '..', '..')
const TREE = require('path').join(import.meta.dir, '..', '..') // the repository itself
const ROOT = fs.mkdtempSync(join(tmpdir(), 'rc229-'))
let userData = ROOT
mock.module('electron', () => ({ app: { getPath: () => userData, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() }, safeStorage: { isEncryptionAvailable: () => false } }))
// No request leaves the machine: the public Deezer client answers "no such thing" unless a test stubs the engine's own fetch.
mock.module(TREE + '/electron/services/deezerPublicApi.ts', () => ({
  fetchDeezerPublicJson: async () => ({ error: { message: 'stubbed' } }), fetchDeezerPublicPaginated: async () => [],
  joinChunks: (c: any[]) => c.join(''), DeezerQuotaError: class extends Error {}
}))
console.log = () => {}
console.error = () => {}

const tick = (ms = 15) => new Promise(r => setTimeout(r, ms))
const until = async (ok: () => boolean, ms = 2000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await tick(5); if (!ok()) throw new Error('timed out waiting') }
let n = 0
const freshUserData = () => { userData = join(ROOT, String(++n)); fs.mkdirSync(userData, { recursive: true }); return userData }

const ALL = { includeAlbums: true, includeSingles: true, includeEPs: true, includeCompilations: true, includeFeatures: true, minReleaseDate: null }
const artist = (id: string, more: any = {}) => ({
  id, source: 'deezer', sourceArtistId: id, sourceArtistName: 'Artist ' + id, sourceArtistUrl: '', schedule: 'manual', enabled: true,
  lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, knownAlbumIds: [], failedAlbums: [], partialAlbums: [],
  totalAlbumsDownloaded: 0, totalTracksDownloaded: 0, downloadPath: ROOT, filters: { ...ALL }, firstSyncMode: 'subscribe-forward',
  createdAt: '2026-01-01T00:00:00.000Z', origin: 'manual', lastSeenInFavoritesAt: null, ...more
})
const playlist = (id: string, more: any = {}) => ({
  id, source: 'deezer', sourcePlaylistId: id, sourcePlaylistName: 'Playlist ' + id, sourcePlaylistUrl: '', schedule: 'manual', enabled: true,
  lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, knownTrackIds: [], failedTracks: [], totalTracksDownloaded: 0, m3uPath: null,
  downloadPath: ROOT, createdAt: '2026-01-01T00:00:00.000Z', origin: 'manual', lastSeenInFavoritesAt: null, ...more
})
const album = (id: number, date = '2010-01-01') => ({ id, title: 'Album ' + id, record_type: 'album', release_date: date })

// Both engines behind one face, so every launch and slot test runs against each.
type Kind = 'artists' | 'playlists'
let cleanup: Array<() => void> = []
afterEach(() => { for (const f of cleanup) f(); cleanup = [] })
async function engine(kind: Kind) {
  const eng: any = kind === 'artists' ? (await import(TREE + '/electron/services/artistSync.ts')).artistSync : (await import(TREE + '/electron/services/playlistSync.ts')).playlistSync
  const { downloader } = await import(TREE + '/electron/services/downloader.ts')
  const d: any = downloader
  const saved = { download: d.download, register: d.registerPlaylistForM3U, settings: eng.settingsProvider, listA: eng.fetchDeezerArtistDiscography, tracks: eng.fetchDeezerAlbumTracks, listP: eng.fetchDeezerPlaylist, infoP: eng.fetchDeezerPlaylistInfo }
  // Listings: every call is recorded and held until the test lets it go; `answer` says what it returns.
  const started: string[] = []; const ended: string[] = []; const gates = new Map<string, () => void>()
  let peak = 0
  const face = {
    eng, d, kind, started, ended, held: true as boolean, answer: (_id: string): any => [],
    get peak() { return peak },
    outstanding: () => started.filter(id => !ended.includes(id)),
    release: (id: string) => { const g = gates.get(id); if (!g) throw new Error('not waiting: ' + id); gates.delete(id); g() },
    records: () => (kind === 'artists' ? eng.state.artists : eng.state.playlists) as any[],
    record: (id: string) => face.records().find(r => r.id === id),
    file: () => join(userData, kind === 'artists' ? 'artist-sync.json' : 'playlist-sync.json'),
    seed: (records: any[]) => fs.writeFileSync(face.file(), JSON.stringify(kind === 'artists' ? { artists: records } : { playlists: records })),
    sync: (id: string) => (kind === 'artists' ? eng.syncArtist(id) : eng.syncPlaylist(id)),
    update: (id: string, u: any) => (kind === 'artists' ? eng.updateArtist(id, u) : eng.updatePlaylist(id, u)),
    remove: (id: string) => (kind === 'artists' ? eng.removeArtist(id) : eng.removePlaylist(id)),
    make: (id: string, more: any = {}) => (kind === 'artists' ? artist(id, more) : playlist(id, more))
  }
  const list = async (id: string) => {
    started.push(id); peak = Math.max(peak, face.outstanding().length)
    if (face.held) await new Promise<void>(r => gates.set(id, r))
    ended.push(id)
    const a = face.answer(id); if (a instanceof Error) throw a
    return a
  }
  eng.fetchDeezerArtistDiscography = list
  eng.fetchDeezerPlaylist = async (id: string) => ({ tracks: await list(id) })
  eng.fetchDeezerPlaylistInfo = async () => ({})
  eng.setSettingsProvider(() => ({ maxConcurrentDownloads: 1, createPlaylistFile: false, downloadPath: ROOT }) as any)
  eng.state = kind === 'artists' ? { artists: [] } : { playlists: [] }
  freshUserData()
  cleanup.push(() => {
    if (eng.schedulerInterval) { clearInterval(eng.schedulerInterval); eng.schedulerInterval = null }
    for (const g of gates.values()) g()
    eng.activeSyncs.clear(); eng.cancelRequested?.clear(); if (eng.launchQueue) eng.launchQueue = []
    eng.isInitialized = false
    Object.assign(d, { download: saved.download, registerPlaylistForM3U: saved.register })
    Object.assign(eng, { settingsProvider: saved.settings, fetchDeezerArtistDiscography: saved.listA, fetchDeezerAlbumTracks: saved.tracks, fetchDeezerPlaylist: saved.listP, fetchDeezerPlaylistInfo: saved.infoP })
  })
  return face
}
const KINDS: Kind[] = ['artists', 'playlists']
const synced = (r: any) => r.lastSyncAt !== null

// ---- #229: "On app launch" entries past the third ---------------------------------------------------------------

test('#229 every "On app launch" sync runs, never more than three at a time', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind)
    e.seed(['1', '2', '3', '4', '5'].map(id => e.make(id, { schedule: 'launch', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z', lastSyncAt: null })))
    await e.eng.init()
    await tick(30)
    expect(e.started).toEqual(['1', '2', '3'])
    e.release('2'); await until(() => e.ended.includes('2')); await tick(30)
    expect(e.started).toEqual(['1', '2', '3', '4'])                 // 29ce2e3: the fourth and fifth never start, on this launch or any other
    e.release('1'); e.release('3'); e.release('4')
    await until(() => e.started.length === 5)
    e.release('5')
    await until(() => e.records().every(synced) && e.eng.getActiveSyncIds().length === 0)   // the date is set a moment before the slot is freed
    expect(e.started).toEqual(['1', '2', '3', '4', '5']); expect(e.peak).toBe(3); expect(e.eng.getActiveSyncIds()).toEqual([])
    const onDisk = JSON.parse(fs.readFileSync(e.file(), 'utf8'))
    expect((onDisk.artists || onDisk.playlists).every(synced)).toBe(true)
  }
})

test('a launch sync that was disabled, set to another schedule or removed while it waited does not start', async () => {
  for (const kind of KINDS) {
    for (const change of ['disable', 'reschedule', 'remove'] as const) {
      const e = await engine(kind)
      e.seed(['1', '2', '3', '4', '5'].map(id => e.make(id, { schedule: 'launch', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z' })))
      await e.eng.init(); await tick(30)
      if (change === 'disable') await e.update('4', { enabled: false })
      if (change === 'reschedule') await e.update('4', { schedule: 'manual' })
      if (change === 'remove') await e.remove('4')
      e.release('1'); await until(() => e.started.includes('5'))
      e.release('2'); e.release('3'); e.release('5')
      await until(() => e.eng.getActiveSyncIds().length === 0); await tick(30)
      expect(e.started).toEqual(['1', '2', '3', '5'])                 // the fifth still gets its turn; the fourth is left alone
      cleanup.splice(0).forEach(f => f())
    }
  }
})

test('launch syncs still waiting do not start after a backup restore replaced the list, or after shutdown', async () => {
  for (const kind of KINDS) {
    for (const what of ['restore', 'shutdown'] as const) {
      const e = await engine(kind)
      e.seed(['1', '2', '3', '4'].map(id => e.make(id, { schedule: 'launch', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z' })))
      await e.eng.init(); await tick(30)
      // The restored list has an entry with the waiting id: also "On app launch", also enabled, but another one.
      if (what === 'restore') await e.eng.replaceState([e.make('4', kind === 'artists' ? { schedule: 'launch', sourceArtistId: '99', lastSyncAt: '2026-01-01T00:00:00.000Z', lastSyncStatus: 'success' } : { schedule: 'launch', sourcePlaylistId: '99', lastSyncAt: '2026-01-01T00:00:00.000Z', lastSyncStatus: 'success' })])
      else await e.eng.shutdown()
      e.release('1'); e.release('2'); e.release('3')
      await until(() => e.eng.getActiveSyncIds().length === 0); await tick(30)
      expect(e.started).toEqual(['1', '2', '3'])                      // neither '4' nor the restored '99'
      cleanup.splice(0).forEach(f => f())
    }
  }
})

// ---- #229: a slot is freed only by its own sync ending ----------------------------------------------------------

test('cancelling or removing a running sync does not free its slot early: a fourth sync never runs beside three', async () => {
  for (const [kind, how] of [['playlists', 'cancel'], ['playlists', 'remove'], ['artists', 'remove']] as const) {
    const e = await engine(kind)
    e.seed(['1', '2', '3', '4', '5'].map(id => e.make(id, { schedule: 'launch', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z' })))
    await e.eng.init(); await tick(30)
    if (how === 'cancel') e.eng.cancelSync('1'); else await e.remove('1')
    expect(e.eng.isSyncing('1')).toBe(true)                           // 29ce2e3: false at once, while its listing request is still out
    e.release('2'); await until(() => e.started.includes('4')); await tick(30)
    expect(e.started).toEqual(['1', '2', '3', '4']); expect(e.outstanding()).toEqual(['1', '3', '4'])
    e.release('1'); await until(() => e.started.includes('5')); await tick(30)
    expect(e.eng.isSyncing('1')).toBe(false)
    e.release('3'); e.release('4'); e.release('5')
    await until(() => e.eng.getActiveSyncIds().length === 0)
    expect(e.peak).toBe(3)
    cleanup.splice(0).forEach(f => f())
  }
})

test('#229 cancelling a playlist sync stops it: nothing more is queued, songs it never reached are not failures, the next sync takes them up', async () => {
  const e = await engine('playlists')
  e.held = false; e.answer = () => [1, 2, 3].map(id => ({ id, title: 'T' + id, artist: { name: 'A' } }))
  const queued: number[] = []
  e.d.download = async (o: any) => { queued.push(o.trackId); return 'dl' + o.trackId }
  e.eng.state.playlists = [playlist('p')]
  const run = e.sync('p')
  await until(() => queued.length === 1)
  e.eng.cancelSync('p')
  expect(e.eng.isSyncing('p')).toBe(true); expect(e.eng.getActiveSyncIds()).toEqual(['p'])   // 29ce2e3: [] at once, and the sync runs on to the last song
  e.d.emit('complete', { id: 'dl1' })
  const result = await run
  expect(queued).toEqual([1])
  expect(e.record('p').knownTrackIds).toEqual(['1']); expect(e.record('p').failedTracks).toEqual([]); expect(result.failedTracks).toBe(0)
  expect(e.eng.isSyncing('p')).toBe(false)
  // The cancel does not carry over: the next sync downloads the rest.
  const again = e.sync('p')
  await until(() => queued.length === 2); e.d.emit('complete', { id: 'dl2' })
  await until(() => queued.length === 3); e.d.emit('complete', { id: 'dl3' })
  await again
  expect(queued).toEqual([1, 2, 3]); expect(e.record('p').knownTrackIds).toEqual(['1', '2', '3'])
  expect(JSON.parse(fs.readFileSync(e.file(), 'utf8')).playlists[0].knownTrackIds).toEqual(['1', '2', '3'])
})

test('a playlist sync cancelled while its list is being read queues nothing, fails nothing and starts no playlist file', async () => {
  const e = await engine('playlists')
  e.answer = () => [1, 2, 3].map(id => ({ id, title: 'T' + id, artist: { name: 'A' } }))
  e.eng.setSettingsProvider(() => ({ maxConcurrentDownloads: 2, createPlaylistFile: true, downloadPath: ROOT }) as any)
  const queued: number[] = []; const files: string[] = []
  e.d.download = async (o: any) => { queued.push(o.trackId); return 'dl' + o.trackId }
  e.d.registerPlaylistForM3U = (id: string) => { files.push(id) }
  e.eng.state.playlists = [playlist('p', { knownTrackIds: ['1'] })]
  const run = e.sync('p')
  await until(() => e.started.length === 1)
  e.eng.cancelSync('p')
  e.release('p')
  const result = await run
  expect(queued).toEqual([]); expect(files).toEqual([]); expect(result.failedTracks).toBe(0)
  expect(e.record('p').failedTracks).toEqual([]); expect(e.record('p').knownTrackIds).toEqual(['1']); expect(e.eng.isSyncing('p')).toBe(false)
})

// ---- #229: a failed first check ---------------------------------------------------------------------------------

// One artist, its discography answer set per sync; `looked` lists the albums whose tracks a sync went to fetch,
// which is the first step of downloading an album.
async function artists() {
  const e = await engine('artists')
  e.held = false
  const looked: number[] = []
  e.eng.fetchDeezerAlbumTracks = async (id: number) => { looked.push(id); return [] }
  return { e, looked, lookedNow: () => looked.splice(0) }
}

test('#229 a first check that fails stays a first check: "Watch for new releases only" never downloads the back catalogue', async () => {
  const { e, lookedNow } = await artists()
  e.answer = () => new Error('Quota limit exceeded')
  const added = await e.eng.addArtist({ sourceArtistId: '7', sourceArtistName: 'Seven', sourceArtistUrl: '', schedule: '24h', downloadPath: ROOT })
  await until(() => e.record(added.id).lastSyncStatus === 'error' && !e.eng.isSyncing(added.id))
  expect(e.record(added.id).knownAlbumIds).toEqual([])
  // The next check works. Two albums exist; none of them is new.
  e.answer = () => [album(10), album(11, '2012-01-01')]
  await e.sync(added.id)
  expect(lookedNow()).toEqual([])                                      // 29ce2e3: [10, 11], the whole back catalogue
  expect(e.record(added.id).knownAlbumIds.sort()).toEqual(['10', '11']); expect(e.record(added.id).lastSyncStatus).toBe('success')
  // From then on a new release is downloaded, and only it.
  e.answer = () => [album(10), album(11, '2012-01-01'), album(12, '2026-12-01')]
  await e.sync(added.id)
  expect(lookedNow()).toEqual([12])
  // And all of it survives a restart.
  e.eng.state = { artists: [] }; await e.eng.loadState()
  expect(typeof e.record(added.id).firstSyncCompletedAt).toBe('string'); expect(e.record(added.id).knownAlbumIds.sort()).toEqual(['10', '11', '12'])
})

test('a failed first check is remembered across a restart, a backup and a bulk add', async () => {
  const { e, lookedNow } = await artists()
  e.answer = () => new Error('offline')
  const [{ artist: bulk }] = await e.eng.addArtistsBulk([{ sourceArtistId: '8', sourceArtistName: 'Eight', sourceArtistUrl: '', schedule: '24h', downloadPath: ROOT }])
  await until(() => e.record(bulk.id).lastSyncStatus === 'error' && !e.eng.isSyncing(bulk.id))
  // restart
  e.eng.state = { artists: [] }; await e.eng.loadState()
  // backup and restore (what the backup holds is what GET /api/sync/artists returns: the records as they are)
  await e.eng.replaceState(JSON.parse(JSON.stringify(e.eng.getArtists())))
  e.answer = () => [album(10), album(11)]
  await e.sync(bulk.id)
  expect(lookedNow()).toEqual([]); expect(e.record(bulk.id).knownAlbumIds.sort()).toEqual(['10', '11'])
})

test('entries saved by older versions: an established subscription keeps downloading new and pending albums, a never-synced one is still a first sync, an unclear one waits for the user', async () => {
  const OLD = '2026-11-01T00:00:00.000Z'
  // What an older version saved, without firstSyncCompletedAt; the artist has albums 10 and 11, 10 being the one in the record where there is one.
  const cases: Array<[string, any, { looked: number[]; known?: string[]; error?: RegExp }]> = [
    ['never synced', {}, { looked: [], known: ['10', '11'] }],
    ['albums known, last check failed', { lastSyncAt: OLD, lastSyncStatus: 'error', lastSyncError: 'offline', knownAlbumIds: ['10'] }, { looked: [11] }],
    ['a pending album, nothing known, last sync failed', { lastSyncAt: OLD, lastSyncStatus: 'error', lastSyncError: '1 album(s) failed', partialAlbums: [{ sourceAlbumId: '10', title: 'Album 10', releaseDate: null, failedTrackIds: [1], attempts: 1, lastReason: 'x' }] }, { looked: [10, 11] }],
    ['a pending album, restored without a last-sync date', { lastSyncAt: null, partialAlbums: [{ sourceAlbumId: '10', title: 'Album 10', releaseDate: null, failedTrackIds: [1], attempts: 1, lastReason: 'x' }] }, { looked: [10, 11] }],
    ['a failed album, nothing known', { lastSyncAt: OLD, lastSyncStatus: 'error', lastSyncError: '1 album(s) failed', failedAlbums: [{ sourceAlbumId: '10', title: 'Album 10', releaseDate: null, error: 'x' }] }, { looked: [10, 11] }],
    ['albums downloaded once, list since reset by hand', { lastSyncAt: null, totalAlbumsDownloaded: 2 }, { looked: [10, 11] }],
    ['last sync succeeded with nothing matching', { lastSyncAt: OLD, lastSyncStatus: 'success' }, { looked: [10, 11] }],
    ['reset (force sync): status cleared, date kept', { lastSyncAt: OLD, lastSyncStatus: null }, { looked: [10, 11] }],
    ['only a failed check to show', { lastSyncAt: OLD, lastSyncStatus: 'error', lastSyncError: 'Quota limit exceeded' }, { looked: [], known: [], error: /unclear which albums are new/ }],
    ['only a failed check to show, but set to download the back catalogue', { lastSyncAt: OLD, lastSyncStatus: 'error', lastSyncError: 'offline', firstSyncMode: 'download-backlog' }, { looked: [10, 11] }],
  ]
  for (const via of ['read from the saved file', 'restored from a backup'] as const) for (const [name, saved, want] of cases) {
    const { e, lookedNow } = await artists()
    const record: any = artist('a', saved); delete record.firstSyncCompletedAt
    if (via === 'read from the saved file') { e.seed([record]); await e.eng.loadState() } else await e.eng.replaceState([record])
    e.answer = () => [album(10), album(11, '2012-01-01')]
    const result = await e.sync('a')
    expect([name, lookedNow()]).toEqual([name, want.looked])
    if (want.known) expect([name, [...e.record('a').knownAlbumIds].sort()]).toEqual([name, want.known])
    if (want.error) {
      expect(result.error).toMatch(want.error); expect(e.record('a').lastSyncError).toMatch(want.error); expect(e.record('a').lastSyncStatus).toBe('error')
      expect(e.record('a').firstSyncCompletedAt).toBeUndefined()
      // It stays that way, sync after sync, until the user decides: a reset (right-click Sync) downloads everything.
      await e.sync('a'); expect(lookedNow()).toEqual([]); expect(e.record('a').knownAlbumIds).toEqual([])
      await e.eng.resetArtist('a'); await e.sync('a'); expect(lookedNow()).toEqual([10, 11])
    } else {
      expect([name, result.error]).toEqual([name, null]); expect([name, typeof e.record('a').firstSyncCompletedAt]).toEqual([name, 'string'])
    }
    cleanup.splice(0).forEach(f => f())
  }
})

// ---- Clear All (29ce2e3 made it report every unfinished download as cancelled) -----------------------------------

test('Clear All while a sync waits on a download: the sync queues no further track, and ends', async () => {
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const info = (deezerAuth as any).getTrackInfo
  ;(deezerAuth as any).getTrackInfo = () => new Promise(() => {})        // every download stays "being prepared"
  cleanup.push(() => { (deezerAuth as any).getTrackInfo = info })
  for (const kind of KINDS) {
    const e = await engine(kind)
    e.held = false
    const tracks = [1, 2, 3].map(id => ({ id, title: 'T' + id, artist: { name: 'A' } }))
    e.answer = () => (kind === 'artists' ? [album(10)] : tracks)
    e.eng.fetchDeezerAlbumTracks = async () => tracks
    const queued: number[] = []
    const real = e.d.download.bind(e.d)                                // the real queue: Clear All acts on real jobs
    e.d.download = async (o: any) => { queued.push(o.trackId); return real(o) }
    if (kind === 'artists') e.eng.state.artists = [artist('x', { firstSyncCompletedAt: '2026-01-01T00:00:00.000Z', lastSyncAt: '2026-01-01T00:00:00.000Z', lastSyncStatus: 'success' })]
    else e.eng.state.playlists = [playlist('x')]
    const run = e.sync('x')
    await until(() => queued.length === 1 && e.d.getAllProgress()[0]?.status === 'downloading')
    e.d.clearAll()
    await tick(80)
    expect([kind, queued]).toEqual([kind, [1]])                        // 29ce2e3: [1, 2], and one more with every further Clear All
    await run
    expect(e.eng.isSyncing('x')).toBe(false); expect(e.d.getAllProgress()).toEqual([])
    expect(kind === 'artists' ? e.record('x').knownAlbumIds : e.record('x').knownTrackIds).toEqual([])   // nothing was downloaded, so nothing is known: the next sync takes it all up
    // And it does: a sync started after the Clear All runs normally.
    const again = e.sync('x')
    await until(() => queued.length === 2)
    expect([kind, queued]).toEqual([kind, [1, 1]])
    e.d.clearAll(); await again
    cleanup.splice(1).forEach(f => f())
  }
})

test('Clear All drops the launch syncs still waiting, and syncs still reading their list queue nothing', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind)
    e.answer = () => (kind === 'artists' ? [album(10)] : [{ id: 1, title: 'T', artist: { name: 'A' } }])
    const looked: number[] = []; const queued: number[] = []
    e.eng.fetchDeezerAlbumTracks = async (id: number) => { looked.push(id); return [] }
    e.d.download = async (o: any) => { queued.push(o.trackId); return 'dl' + o.trackId }
    e.seed(['1', '2', '3', '4'].map(id => e.make(id, { schedule: 'launch', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z', lastSyncAt: '2026-01-01T00:00:00.000Z', lastSyncStatus: 'success' })))
    await e.eng.init(); await tick(30)
    e.d.clearAll()
    expect(e.eng.getActiveSyncIds().length).toBe(3)                    // still theirs until each one ends
    e.release('1'); e.release('2'); e.release('3')
    await until(() => e.eng.getActiveSyncIds().length === 0); await tick(30)
    expect([kind, e.started]).toEqual([kind, ['1', '2', '3']]); expect([kind, queued, looked]).toEqual([kind, [], []])
    cleanup.splice(0).forEach(f => f())
  }
})

// ---- Clear All, the producers around a sync ---------------------------------------------------------------------

test('Clear All ends a whole Sync All run: the subscription after the one in progress is not started', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind)
    const done = '2026-01-01T00:00:00.000Z'
    if (kind === 'artists') e.eng.state.artists = ['x', 'y', 'z'].map(id => artist(id, { firstSyncCompletedAt: done, lastSyncAt: done, lastSyncStatus: 'success' }))
    else e.eng.state.playlists = ['x', 'y', 'z'].map(id => playlist(id))
    const all = e.eng.syncAll()
    await until(() => e.started.length === 1)
    e.d.clearAll()
    e.release('x')
    await all; await tick(30)
    expect([kind, e.started]).toEqual([kind, ['x']])                   // 2329d94: ['x', 'y'], and 'z' after the next Clear All
    expect(e.eng.getActiveSyncIds()).toEqual([])
    cleanup.splice(0).forEach(f => f())
  }
})

test('Clear All while new entries are being saved, or while the sync list is still loading at startup: their syncs do not start', async () => {
  for (const kind of KINDS) {
    for (const what of ['add', 'bulk add', 'startup'] as const) {
      const e = await engine(kind)
      let release!: () => void; const held = new Promise<void>(r => { release = r })
      const one = (id: string) => (kind === 'artists' ? { sourceArtistId: id, sourceArtistName: 'N' + id, sourceArtistUrl: '', schedule: '24h', downloadPath: ROOT } : { source: 'deezer', sourcePlaylistId: id, sourcePlaylistName: 'N' + id, sourcePlaylistUrl: '', schedule: '24h', downloadPath: ROOT })
      let pending: Promise<any>
      if (what === 'startup') {
        e.seed(['1', '2'].map(id => e.make(id, { schedule: 'launch', firstSyncCompletedAt: '2026-01-01T00:00:00.000Z' })))
        const load = e.eng.loadState.bind(e.eng); e.eng.loadState = async () => { await held; return load() }
        cleanup.push(() => { delete e.eng.loadState })
        pending = e.eng.init()
      } else {
        const save = e.eng.saveState.bind(e.eng); e.eng.saveState = async () => { await held; return save() }
        cleanup.push(() => { delete e.eng.saveState })
        pending = what === 'add' ? (kind === 'artists' ? e.eng.addArtist(one('7')) : e.eng.addPlaylist(one('7'))) : (kind === 'artists' ? e.eng.addArtistsBulk([one('7'), one('8')]) : e.eng.addPlaylistsBulk([one('7'), one('8')]))
      }
      await tick()
      e.d.clearAll()
      release(); await pending; await tick(30)
      expect([kind, what, e.started]).toEqual([kind, what, []])
      expect(e.records().length).toBe(what === 'add' ? 1 : 2)          // the entries themselves are kept
      cleanup.splice(0).forEach(f => f())
    }
  }
})

test('a sync stopped by Clear All is not started again by the scheduler a minute later', async () => {
  for (const kind of KINDS) {
    const e = await engine(kind)
    const ticks: Array<() => void> = []
    const realSetInterval = globalThis.setInterval
    ;(globalThis as any).setInterval = ((f: any, ms?: number, ...rest: any[]) => { if (ms === 60000) { ticks.push(f); return realSetInterval(() => {}, 1 << 30) } return realSetInterval(f, ms, ...rest) }) as any
    cleanup.push(() => { globalThis.setInterval = realSetInterval })
    const long = '2020-01-01T00:00:00.000Z'
    e.seed([e.make('x', { schedule: '1h', lastSyncAt: long, lastSyncStatus: 'success', firstSyncCompletedAt: long })])
    await e.eng.init()
    ticks[0](); await until(() => e.started.length === 1)              // due: the scheduler starts it
    e.d.clearAll(); e.release('x')
    await until(() => e.eng.getActiveSyncIds().length === 0)
    ticks[0](); await tick(30)
    expect([kind, e.started]).toEqual([kind, ['x']])
    expect(e.record('x').lastSyncStatus).toBe('success')              // and what earlier syncs recorded is left alone
    cleanup.splice(0).forEach(f => f())
  }
})

// ---- a cancelled attempt is never charged -------------------------------------------------------------------------

test('artists: Clear All or a cancel during an album does not use up a retry, mark the album known or drop what earlier syncs recorded', async () => {
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const info = (deezerAuth as any).getTrackInfo
  ;(deezerAuth as any).getTrackInfo = () => new Promise(() => {})
  cleanup.push(() => { (deezerAuth as any).getTrackInfo = info })
  for (const how of ['Clear All', 'Cancel, then the song in progress is cancelled too', 'only the song is cancelled'] as const) {
    const e = await engine('artists')
    e.held = false
    const tracks = [1, 2, 3].map(id => ({ id, title: 'T' + id, artist: { name: 'A' } }))
    e.answer = () => [album(10)]
    e.eng.fetchDeezerAlbumTracks = async () => tracks
    const queued: string[] = []
    const real = e.d.download.bind(e.d)
    e.d.download = async (o: any) => { const id = await real(o); queued.push(id); return id }
    const before = '2026-11-01T00:00:00.000Z'
    const ledger = { sourceAlbumId: '10', title: 'Album 10', releaseDate: '2010-01-01', failedTrackIds: [1, 2, 3], attempts: 2, lastReason: 'Download timed out' }
    const failedBefore = [{ sourceAlbumId: '10', title: 'Album 10', releaseDate: '2010-01-01', error: '3 track(s) failed — retrying (attempt 2/3)' }]
    e.eng.state.artists = [artist('x', { firstSyncCompletedAt: before, lastSyncAt: before, lastSyncStatus: 'error', lastSyncError: '1 album(s) failed', partialAlbums: [{ ...ledger }], failedAlbums: failedBefore.map(f => ({ ...f })) })]
    const run = e.sync('x')
    await until(() => queued.length === 1 && e.d.getAllProgress()[0]?.status === 'downloading')
    if (how === 'Clear All') e.d.clearAll()
    else { if (how !== 'only the song is cancelled') e.eng.cancelSync('x'); e.d.cancelDownload(queued[0]) }
    if (how === 'only the song is cancelled') { await until(() => queued.length === 2); e.d.cancelDownload(queued[1]); await until(() => queued.length === 3); e.d.cancelDownload(queued[2]) }
    await run
    const a = e.record('x')
    expect([how, a.knownAlbumIds]).toEqual([how, []])                  // 2329d94: ['10'], "failed after 3 attempts", with nothing downloaded
    expect([how, a.partialAlbums]).toEqual([how, [ledger]])
    if (how !== 'only the song is cancelled') {
      expect([how, a.failedAlbums, a.lastSyncStatus, a.lastSyncError]).toEqual([how, failedBefore, 'error', '1 album(s) failed'])
      expect(queued.length).toBe(1)
    }
    expect(a.lastSyncAt > before).toBe(true); expect(e.eng.isSyncing('x')).toBe(false)
    e.d.clearAll(); cleanup.splice(1).forEach(f => f())
  }
})

test('playlists: a sync stopped by Clear All or Cancel keeps earlier failures, does not report success and points at no playlist file that was never written', async () => {
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const info = (deezerAuth as any).getTrackInfo
  ;(deezerAuth as any).getTrackInfo = () => new Promise(() => {})
  cleanup.push(() => { (deezerAuth as any).getTrackInfo = info })
  for (const how of ['Clear All', 'Cancel'] as const) {
    const e = await engine('playlists')
    e.held = false
    e.answer = () => [1, 2, 3].map(id => ({ id, title: 'T' + id, artist: { name: 'A' } }))
    e.eng.setSettingsProvider(() => ({ maxConcurrentDownloads: 2, createPlaylistFile: true, downloadPath: ROOT }) as any)
    const queued: string[] = []
    const real = e.d.download.bind(e.d)
    e.d.download = async (o: any) => { const id = await real(o); queued.push(id); return id }
    const failedBefore = [{ sourceTrackId: '1', title: 'T1', artist: 'A', error: 'Download timed out' }, { sourceTrackId: '3', title: 'T3', artist: 'A', error: 'Track unavailable' }]
    e.eng.state.playlists = [playlist('x', { lastSyncAt: '2026-11-01T00:00:00.000Z', lastSyncStatus: 'partial', lastSyncError: '2 track(s) failed', failedTracks: failedBefore.map(f => ({ ...f })) })]
    const run = e.sync('x')
    await until(() => queued.length === 2)
    // One of the two songs in progress arrives; the other is stopped.
    e.d.getAllProgress().find((p: any) => p.id === queued[0]).status = 'completed'; e.d.emit('complete', { id: queued[0] })
    await until(() => queued.length === 3)
    if (how === 'Clear All') e.d.clearAll(); else { e.eng.cancelSync('x'); e.d.cancelDownload(queued[1]); e.d.cancelDownload(queued[2]) }
    const result = await run
    const p = e.record('x')
    expect([how, p.knownTrackIds]).toEqual([how, ['1']])              // the song that did arrive is kept
    expect([how, p.failedTracks]).toEqual([how, [failedBefore[1]]])   // the earlier failure that has now arrived goes; the other stays. 2329d94: replaced by "Download cancelled" lines, or emptied
    expect([how, p.lastSyncStatus, p.lastSyncError]).toEqual([how, 'partial', '2 track(s) failed'])
    expect([how, result.failedTracks]).toEqual([how, 0])
    if (how === 'Clear All') expect([p.m3uPath, result.m3uPath]).toEqual([null, null])   // Clear All dropped the file in the making
    e.d.clearAll(); cleanup.splice(1).forEach(f => f())
  }
})

test('playlists: one song cancelled in the queue is not a failed track, and the sync carries on with the rest', async () => {
  const e = await engine('playlists')
  e.held = false; e.answer = () => [1, 2].map(id => ({ id, title: 'T' + id, artist: { name: 'A' } }))
  const queued: number[] = []
  e.d.download = async (o: any) => { queued.push(o.trackId); return 'dl' + o.trackId }
  e.eng.state.playlists = [playlist('x')]
  const run = e.sync('x')
  await until(() => queued.length === 1); e.d.emit('cancelled', { id: 'dl1' })
  await until(() => queued.length === 2); e.d.emit('complete', { id: 'dl2' })
  await run
  expect(e.record('x').failedTracks).toEqual([]); expect(e.record('x').knownTrackIds).toEqual(['2']); expect(e.record('x').lastSyncStatus).toBe('success')
})

// ---- older entries and an outage; force ----------------------------------------------------------------------------

test('an older entry is classified when it is loaded, so an outage on its first check after the upgrade does not blur it', async () => {
  const OLD = '2026-11-01T00:00:00.000Z'
  const cases: Array<[string, any, number[]]> = [
    ['last sync succeeded with nothing matching: established', { lastSyncAt: OLD, lastSyncStatus: 'success' }, [10, 11]],
    ['never synced: still a first sync', {}, []],
    ['a pending album that has since left the list: established', { lastSyncAt: OLD, lastSyncStatus: 'error', lastSyncError: '1 album(s) failed', partialAlbums: [{ sourceAlbumId: '99', title: 'Gone', releaseDate: null, failedTrackIds: [1], attempts: 1, lastReason: 'x' }] }, [10, 11]],
  ]
  for (const [name, saved, looked] of cases) {
    const { e, lookedNow } = await artists()
    const record: any = artist('a', saved); delete record.firstSyncCompletedAt
    e.seed([record]); await e.eng.loadState()
    e.answer = () => new Error('offline')
    expect((await e.sync('a')).error).toBe('offline')
    e.eng.state = { artists: [] }; await e.eng.loadState()             // and a restart in between
    e.answer = () => [album(10), album(11, '2012-01-01')]
    const result = await e.sync('a')
    expect([name, result.error, lookedNow()]).toEqual([name, null, looked])   // without the fix: "unclear which albums are new", for good
    cleanup.splice(0).forEach(f => f())
  }
})

test('force sync (a reset) downloads everything, also for an entry whose first check has not succeeded yet', async () => {
  const { e, lookedNow } = await artists()
  e.answer = () => new Error('offline')
  const added = await e.eng.addArtist({ sourceArtistId: '7', sourceArtistName: 'Seven', sourceArtistUrl: '', schedule: 'manual', downloadPath: ROOT })
  await until(() => e.record(added.id).lastSyncStatus === 'error' && !e.eng.isSyncing(added.id))
  e.answer = () => [album(10), album(11)]
  await e.eng.resetArtist(added.id); await e.sync(added.id)             // what right-click Sync does
  expect(lookedNow()).toEqual([10, 11])
})

// ---- a list that never arrives --------------------------------------------------------------------------------------

test('a playlist whose list never arrives gives its slot back: on Cancel, on Clear All, and by itself after the time limit', async () => {
  const { spotifyAPI } = await import(TREE + '/electron/services/spotifyAPI.ts')
  const sp: any = spotifyAPI; const savedSp = { has: sp.hasCredentials, get: sp.getPlaylist }
  sp.hasCredentials = () => true; sp.getPlaylist = () => new Promise(() => {})
  cleanup.push(() => { sp.hasCredentials = savedSp.has; sp.getPlaylist = savedSp.get })
  for (const source of ['deezer', 'spotify'] as const) {
    for (const how of ['Cancel', 'Clear All', 'time limit'] as const) {
      const e = await engine('playlists')
      const x = `x-${source}-${how}`; const others = [2, 3, 4].map(i => `${i}-${source}-${how}`)   // ids of their own: runs of an earlier round end late
      const Engine = e.eng.constructor; const limit = Engine.PREPARE_QUIET_MS
      cleanup.push(() => { Engine.PREPARE_QUIET_MS = limit })
      if (how === 'time limit') Engine.PREPARE_QUIET_MS = 300
      const before = { knownTrackIds: ['1'], failedTracks: [{ sourceTrackId: '2', title: 'T', artist: 'A', error: 'x' }], lastSyncStatus: 'partial', lastSyncError: '1 track(s) failed' }
      e.seed([e.make(x, { source, schedule: 'launch', ...before }), ...others.map(id => e.make(id, { schedule: 'launch' }))])
      const ends: any[] = []; const onEnd = (id: string, r: any) => { if (id === x) ends.push([id, typeof r === 'string' ? r : r.error]) }
      e.eng.on('sync:complete', onEnd); e.eng.on('sync:error', onEnd)
      cleanup.push(() => { e.eng.off('sync:complete', onEnd); e.eng.off('sync:error', onEnd) })
      await e.eng.init(); await tick(30)
      expect(e.eng.getActiveSyncIds()).toEqual([x, others[0], others[1]])   // three slots taken, the fourth waits; x's list never arrives
      if (how === 'Cancel') e.eng.cancelSync(x)
      if (how === 'Clear All') e.d.clearAll()
      await until(() => !e.eng.isSyncing(x), 3000)                   // without the fix: never
      const p = e.record(x)
      if (how === 'time limit') {
        expect(ends).toEqual([[x, 'The playlist took too long to read. Try again later.']]); expect(p.lastSyncStatus).toBe('error')
        await until(() => e.started.includes(others[2]))                     // and the launch sync behind it gets the slot
      } else {
        expect(ends[0]).toEqual([x, null])
        expect({ knownTrackIds: p.knownTrackIds, failedTracks: p.failedTracks, lastSyncStatus: p.lastSyncStatus, lastSyncError: p.lastSyncError }).toEqual(before)
        expect(typeof p.lastSyncAt).toBe('string')
        if (how === 'Cancel') await until(() => e.started.includes(others[2]))
      }
      cleanup.splice(1).forEach(f => f())
    }
  }
})

// ---- matching a Spotify playlist on Deezer: progress, no progress, and stopping -----------------------------------

// A Spotify playlist of `count` tracks; each Deezer lookup is answered by `lookup(n)` (1-based), which may never
// resolve. The real conversion loop runs (100 ms between tracks, by its own rule).
async function spotifySync(count: number, lookup: (n: number) => Promise<void>) {
  const e = await engine('playlists')
  const { spotifyAPI } = await import(TREE + '/electron/services/spotifyAPI.ts')
  const { spotifyConverter } = await import(TREE + '/electron/services/spotifyConverter.ts')
  const sp: any = spotifyAPI; const cv: any = spotifyConverter
  const saved = { has: sp.hasCredentials, get: sp.getPlaylist, one: cv.convertTrack, progress: e.d.getAllProgress }
  const items = Array.from({ length: count }, (_, i) => ({ track: { id: 's' + (i + 1), name: 'T' + (i + 1), artists: [{ name: 'A' }] } }))
  const lookups: number[] = []; const queued: number[] = []
  sp.hasCredentials = () => true
  sp.getPlaylist = async () => ({ images: [], tracks: { items, total: count } })
  cv.convertTrack = async (t: any) => { const n = Number(t.id.slice(1)); lookups.push(n); await lookup(n); return { spotifyTrack: t, deezerTrack: { id: 1000 + n } } }
  e.d.download = async (o: any) => { queued.push(o.trackId); return 'dl' + o.trackId }
  e.d.getAllProgress = () => queued.map(id => ({ id: 'dl' + id, status: 'completed' }))   // every download ends at once
  const Engine = e.eng.constructor; const limit = Engine.PREPARE_QUIET_MS
  Engine.PREPARE_QUIET_MS = 400
  cleanup.push(() => { Engine.PREPARE_QUIET_MS = limit; sp.hasCredentials = saved.has; sp.getPlaylist = saved.get; cv.convertTrack = saved.one; e.d.getAllProgress = saved.progress })
  e.held = false
  e.eng.state.playlists = [playlist('x', { source: 'spotify' })]
  return { e, lookups, queued, sp }
}

test('a long Spotify playlist that keeps being matched is never cut off: the limit is on silence, not on the whole', async () => {
  const { e, lookups, queued } = await spotifySync(8, () => tick(60))          // 8 x (100 ms + 60 ms) is three times the 400 ms limit
  const result = await e.sync('x')
  expect(result.error).toBe(null)                                            // with a limit on the whole: "took too long", again on every retry
  expect(lookups.length).toBe(8); expect(queued.length).toBe(8)
  expect(e.record('x').knownTrackIds.length).toBe(8); expect(e.record('x').lastSyncStatus).toBe('success')
}, 15000)

test('a Spotify playlist whose matching stops making progress gives its slot back, and the matching does not carry on behind it', async () => {
  let late!: () => void
  const { e, lookups, queued } = await spotifySync(6, n => (n === 3 ? new Promise<void>(r => { late = r }) : tick(20)))   // the third lookup hangs
  const result = await e.sync('x')
  expect(result.error).toBe('The playlist took too long to read. Try again later.')
  expect(e.eng.isSyncing('x')).toBe(false); expect(queued).toEqual([]); expect(e.record('x').knownTrackIds).toEqual([])
  late(); await tick(400)                                                    // the hung lookup answers after all
  expect(lookups).toEqual([1, 2, 3])                                         // and nothing more is asked
}, 15000)

test('cancelling a Spotify playlist while it is being matched ends the sync at once and stops the matching', async () => {
  const { e, lookups, queued } = await spotifySync(30, () => tick(20))
  const run = e.sync('x')
  await until(() => lookups.length === 3)
  e.eng.cancelSync('x')
  const result = await run
  expect(result.error).toBe(null); expect(queued).toEqual([]); expect(e.eng.isSyncing('x')).toBe(false)
  const asked = lookups.length
  await tick(600)
  expect(lookups.length).toBeLessThanOrEqual(asked + 1); expect(lookups.length).toBeLessThan(10)
}, 15000)

test('a Spotify playlist whose second read of the list never arrives gives its slot back on Cancel', async () => {
  const { e, queued, sp } = await spotifySync(2, () => tick(5))
  const first = sp.getPlaylist; let reads = 0
  sp.getPlaylist = (id: string) => (++reads === 1 ? first(id) : new Promise(() => {}))
  const run = e.sync('x')
  await until(() => reads === 2)
  e.eng.cancelSync('x')
  const outcome = await Promise.race([run.then(() => 'ended'), tick(1500).then(() => 'still holding its slot')])
  expect(outcome).toBe('ended'); expect(e.eng.isSyncing('x')).toBe(false); expect(queued).toEqual([])
})

// ---- cancelling only the sync, the way the Cancel button does ------------------------------------------------------

test('artists: cancelling the sync alone, while the queue is paused, does not use up the last retry or mark the album known', async () => {
  const { deezerAuth } = await import(TREE + '/electron/services/deezerAuth.ts')
  const info = (deezerAuth as any).getTrackInfo
  ;(deezerAuth as any).getTrackInfo = () => new Promise(() => {})
  // The engine stops waiting for a song after five minutes; here the test lets those five minutes pass.
  const fiveMinutes: Array<() => void> = []
  const realSetTimeout = globalThis.setTimeout
  ;(globalThis as any).setTimeout = ((f: any, ms?: number, ...rest: any[]) => { if (ms === 5 * 60 * 1000) { fiveMinutes.push(f); return realSetTimeout(() => {}, 1 << 30) } return realSetTimeout(f, ms, ...rest) }) as any
  cleanup.push(() => { (deezerAuth as any).getTrackInfo = info; globalThis.setTimeout = realSetTimeout })
  const e = await engine('artists')
  e.held = false
  e.answer = () => [album(10)]
  // One song, so the only thing the album has to show when the sync ends is that song "timing out".
  e.eng.fetchDeezerAlbumTracks = async () => [{ id: 1, title: 'T1', artist: { name: 'A' } }]
  const queued: number[] = []
  const real = e.d.download.bind(e.d)
  e.d.download = async (o: any) => { queued.push(o.trackId); return real(o) }
  const before = '2026-11-01T00:00:00.000Z'
  const ledger = { sourceAlbumId: '10', title: 'Album 10', releaseDate: '2010-01-01', failedTrackIds: [1], attempts: 2, lastReason: 'Download timed out' }
  e.eng.state.artists = [artist('x', { firstSyncCompletedAt: before, lastSyncAt: before, lastSyncStatus: 'error', lastSyncError: '1 album(s) failed', partialAlbums: [{ ...ledger }] })]
  const run = e.sync('x')
  await until(() => queued.length === 1 && fiveMinutes.length === 1)
  e.d.pauseQueue()                       // the song in progress stays in the queue, neither finished nor failed
  e.eng.cancelSync('x')                  // POST /api/sync/artists/cancel does exactly this, and nothing to the download
  fiveMinutes.splice(0).forEach(f => f())
  await run
  const a = e.record('x')
  expect(a.knownAlbumIds).toEqual([])                                        // f4930a4: ['10'], "failed after 3 attempts", with the song still pending
  expect(a.partialAlbums).toEqual([ledger]); expect(queued).toEqual([1])
  expect(e.d.getAllProgress().some((p: any) => p.status !== 'completed' && p.status !== 'error')).toBe(true)   // the song is still there
  e.d.resumeQueue(); e.d.clearAll()
})
