// Run by tests/artistTitleFiltersSync.test.ts in its own bun process: it replaces a real service module.
// #248 album title include/exclude phrases against the real artist sync engine and the real local server.
// The Deezer listings and the downloader's download() are stubbed; state is loaded from and saved to real files.
import { afterAll, afterEach, expect, mock, test } from 'bun:test'
import * as fs from 'fs'
import { request } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
const TREE = join(import.meta.dir, '..', '..') // the repository itself
const ROOT = fs.mkdtempSync(join(tmpdir(), 'rc248-'))
let userData = ROOT
mock.module('electron', () => ({
  app: { getPath: () => userData, getVersion: () => '0', getAppPath: () => process.cwd(), isPackaged: false, on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
// No request leaves the machine: the public Deezer client answers "no such thing" unless a test stubs the engine's own fetch.
mock.module(TREE + '/electron/services/deezerPublicApi.ts', () => ({
  fetchDeezerPublicJson: async () => ({ error: { message: 'stubbed' } }), fetchDeezerPublicPaginated: async () => [],
  joinChunks: (c: any[]) => c.join(''), DeezerQuotaError: class extends Error {}
}))
console.log = () => {}
console.error = () => {}
console.warn = () => {}

const tick = (ms = 15) => new Promise(r => setTimeout(r, ms))
const until = async (ok: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await tick(5); if (!ok()) throw new Error('timed out waiting') }
let n = 0
const freshUserData = () => { userData = join(ROOT, String(++n)); fs.mkdirSync(userData, { recursive: true }); return userData }
const stateFile = () => join(userData, 'artist-sync.json')
const onDisk = () => JSON.parse(fs.readFileSync(stateFile(), 'utf8'))

const DONE = '2026-01-01T00:00:00.000Z'
const FILTERS = { includeAlbums: true, includeSingles: false, includeEPs: true, includeCompilations: false, includeFeatures: false, minReleaseDate: null }
const artist = (id: string, more: any = {}) => ({
  id, source: 'deezer', sourceArtistId: id, sourceArtistName: 'Artist ' + id, sourceArtistUrl: '', schedule: 'manual', enabled: true,
  lastSyncAt: DONE, lastSyncStatus: 'success', lastSyncError: null, firstSyncCompletedAt: DONE, knownAlbumIds: [], failedAlbums: [], partialAlbums: [],
  totalAlbumsDownloaded: 0, totalTracksDownloaded: 0, downloadPath: ROOT, filters: { ...FILTERS }, firstSyncMode: 'subscribe-forward',
  createdAt: DONE, origin: 'manual', lastSeenInFavoritesAt: null, ...more
})
const album = (id: number, title: string, record_type = 'album') => ({ id, title, record_type, release_date: `2010-01-${String(id % 28 + 1).padStart(2, '0')}` })
const DISCOGRAPHY = [
  album(1, 'Studio One'),
  album(2, 'Live at Wembley'),
  album(3, 'The Remixes'),
  album(4, 'Studio Two (Deluxe)'),
  album(5, 'Live Acoustic Sessions')
]

// The engine with its listings and downloads stubbed. `fails` holds album ids whose tracks fail with a transient error.
let cleanup: Array<() => void> = []
afterEach(() => { for (const f of cleanup.reverse()) f(); cleanup = [] })
async function engine(discography: any[] = DISCOGRAPHY) {
  const eng: any = (await import(TREE + '/electron/services/artistSync.ts')).artistSync
  const { downloader } = await import(TREE + '/electron/services/downloader.ts')
  const d: any = downloader
  const saved = { download: d.download, settings: eng.settingsProvider, list: eng.fetchDeezerArtistDiscography, tracks: eng.fetchDeezerAlbumTracks }
  const face = { eng, d, list: discography, fails: new Set<number>(), fetched: [] as number[], queued: [] as number[] }
  eng.fetchDeezerArtistDiscography = async () => face.list
  // Track id = album id * 100 + n, so a queued track tells which album it belongs to.
  eng.fetchDeezerAlbumTracks = async (albumId: number) => { face.fetched.push(albumId); return [{ id: albumId * 100 + 1, title: 'T', track_position: 1, disk_number: 1 }] }
  let seq = 0
  d.download = async (o: any) => {
    face.queued.push(o.trackId)
    const id = `dl${o.trackId}_${++seq}`
    const albumId = Math.floor(o.trackId / 100)
    setTimeout(() => face.fails.has(albumId)
      ? d.emit('error', { id, error: 'Network timeout', errorDetails: { code: 'NETWORK_ERROR' } })
      : d.emit('complete', { id }), 1)
    return id
  }
  eng.setSettingsProvider(() => ({ maxConcurrentDownloads: 1, downloadPath: ROOT }) as any)
  eng.state = { artists: [] }
  freshUserData()
  cleanup.push(() => {
    if (eng.schedulerInterval) { clearInterval(eng.schedulerInterval); eng.schedulerInterval = null }
    eng.activeSyncs.clear(); eng.cancelRequested?.clear(); eng.launchQueue = []
    eng.isInitialized = false
    Object.assign(d, { download: saved.download })
    Object.assign(eng, { settingsProvider: saved.settings, fetchDeezerArtistDiscography: saved.list, fetchDeezerAlbumTracks: saved.tracks })
  })
  return face
}
const albumsOf = (trackIds: number[]) => [...new Set(trackIds.map(t => Math.floor(t / 100)))].sort((a, b) => a - b)

// ---- sync results ------------------------------------------------------------------------------------------------

test('#248 exclude phrases leave matching albums out of a sync; they are not downloaded and not recorded as known', async () => {
  const e = await engine()
  e.eng.state.artists = [artist('x', { filters: { ...FILTERS, titleExclude: ['live', 'REMIX'] } })]
  const r = await e.eng.syncArtist('x')
  expect(albumsOf(e.queued)).toEqual([1, 4])
  expect(r).toMatchObject({ newAlbums: 2, totalAlbumsSeen: 2, failedAlbums: 0, error: null })
  expect([...e.eng.getArtist('x').knownAlbumIds].sort()).toEqual(['1', '4'])
})

test('#248 include phrases keep only matching albums, and an exclusion still wins', async () => {
  const e = await engine()
  e.eng.state.artists = [artist('x', { filters: { ...FILTERS, titleInclude: ['studio'] } })]
  await e.eng.syncArtist('x')
  expect(albumsOf(e.queued)).toEqual([1, 4])

  const f = await engine()
  f.eng.state.artists = [artist('y', { filters: { ...FILTERS, titleInclude: ['live', 'studio'], titleExclude: ['acoustic', 'deluxe'] } })]
  await f.eng.syncArtist('y')
  expect(albumsOf(f.queued)).toEqual([1, 2])                                  // 4 and 5 match an include but are excluded
})

test('#248 title phrases combine with the release-type filters (both must pass)', async () => {
  const e = await engine([...DISCOGRAPHY, album(6, 'Live Single', 'single'), album(7, 'Studio Single', 'single')])
  e.eng.state.artists = [artist('x', { filters: { ...FILTERS, includeSingles: false, titleExclude: ['live'] } })]
  await e.eng.syncArtist('x')
  expect(albumsOf(e.queued)).toEqual([1, 3, 4])                               // no singles at all, no live albums
})

test('#248 empty or blank lists sync exactly like an entry without them, and leave the saved entry unchanged', async () => {
  const runs: any[] = []
  for (const extra of [{}, { titleInclude: [], titleExclude: [] }, { titleInclude: [''], titleExclude: [' ', '\n'] }]) {
    const e = await engine()
    e.eng.state.artists = [artist('x')]
    await e.eng.updateArtist('x', { filters: { ...FILTERS, ...extra } })
    const r = await e.eng.syncArtist('x')
    const a = e.eng.getArtist('x')
    runs.push({ queued: albumsOf(e.queued), r, known: [...a.knownAlbumIds].sort(), filters: onDisk().artists[0].filters })
    cleanup.splice(0).forEach(f => f())
  }
  expect(runs[0].queued).toEqual([1, 2, 3, 4, 5])
  expect(runs[1]).toEqual(runs[0])
  expect(runs[2]).toEqual(runs[0])
  expect(runs[0].filters).toEqual(FILTERS)                                    // no new keys written for an entry that never used them
  expect(Object.keys(runs[2].filters).sort()).toEqual(Object.keys(FILTERS).sort())
})

// ---- interplay with existing state --------------------------------------------------------------------------------

test('#248 a first "watch for new releases" sync records only the albums the phrases let through', async () => {
  const e = await engine()
  e.eng.state.artists = [artist('x', { firstSyncCompletedAt: null, lastSyncAt: null, lastSyncStatus: null, filters: { ...FILTERS, titleExclude: ['live'] } })]
  await e.eng.syncArtist('x')
  expect(e.queued).toEqual([])
  expect([...e.eng.getArtist('x').knownAlbumIds].sort()).toEqual(['1', '3', '4'])
})

test('#248 an album left out by a phrase and let through later is downloaded as new, the same as with a release-type filter', async () => {
  // Title phrase: first sync captures without "live"; dropping the phrase makes the live albums new.
  const e = await engine()
  e.eng.state.artists = [artist('x', { firstSyncCompletedAt: null, lastSyncAt: null, lastSyncStatus: null, filters: { ...FILTERS, titleExclude: ['live'] } })]
  await e.eng.syncArtist('x')
  await e.eng.updateArtist('x', { filters: { ...FILTERS, titleExclude: [] } })
  await e.eng.syncArtist('x')
  const byTitle = albumsOf(e.queued)
  expect(e.eng.getArtist('x').filters).toEqual(FILTERS)                       // the cleared list is gone, not stored as []
  cleanup.splice(0).forEach(f => f())

  // Release type: first sync captures without singles; turning singles on makes them new.
  const s = await engine([album(1, 'Studio One'), album(2, 'One', 'single'), album(3, 'Two', 'single')])
  s.eng.state.artists = [artist('y', { firstSyncCompletedAt: null, lastSyncAt: null, lastSyncStatus: null })]
  await s.eng.syncArtist('y')
  await s.eng.updateArtist('y', { filters: { ...FILTERS, includeSingles: true } })
  await s.eng.syncArtist('y')
  const byType = albumsOf(s.queued)

  expect(byTitle).toEqual([2, 5])
  expect(byType).toEqual([2, 3])
})

test('#248 an album filtered out mid-retry is dropped from the retry list and not marked known, exactly as a release-type filter does', async () => {
  const outcome = async (filterOut: (f: any) => any, disc: any[]) => {
    const e = await engine(disc)
    e.fails.add(2)
    e.eng.state.artists = [artist('x')]
    await e.eng.syncArtist('x')
    const pending = e.eng.getArtist('x').partialAlbums.map((p: any) => [p.sourceAlbumId, p.attempts])
    e.fails.clear(); e.fetched.length = 0; e.queued.length = 0
    await e.eng.updateArtist('x', { filters: filterOut({ ...FILTERS }) })
    await e.eng.syncArtist('x')
    const a = e.eng.getArtist('x')
    const after = { pending, fetched: [...e.fetched], partial: a.partialAlbums, known: [...a.knownAlbumIds].sort(), onDisk: onDisk().artists[0].partialAlbums }
    cleanup.splice(0).forEach(f => f())
    return after
  }
  // Album 2 is an EP (taken by default) whose track fails, so it waits in the retry list; then the user filters it out.
  const disc = [album(1, 'Studio One'), album(2, 'Live at Wembley', 'ep')]
  const byTitle = await outcome(f => ({ ...f, titleExclude: ['wembley'] }), disc)
  const byType = await outcome(f => ({ ...f, includeEPs: false }), disc)
  expect(byType).toEqual({ pending: [['2', 1]], fetched: [], partial: [], known: ['1'], onDisk: [] })
  expect(byTitle).toEqual(byType)
})

test('#248 lifting the phrase after a mid-retry drop downloads the album again from a fresh retry count', async () => {
  const e = await engine([album(1, 'Studio One'), album(2, 'Live at Wembley')])
  e.fails.add(2)
  e.eng.state.artists = [artist('x')]
  await e.eng.syncArtist('x')
  await e.eng.updateArtist('x', { filters: { ...FILTERS, titleExclude: ['live'] } })
  await e.eng.syncArtist('x')
  await e.eng.updateArtist('x', { filters: { ...FILTERS, titleExclude: [] } })
  e.fetched.length = 0
  await e.eng.syncArtist('x')                                                  // still failing: a new ledger entry, attempt 1
  expect(e.fetched).toEqual([2])
  expect(e.eng.getArtist('x').partialAlbums.map((p: any) => [p.sourceAlbumId, p.attempts])).toEqual([['2', 1]])
  e.fails.clear()
  await e.eng.syncArtist('x')
  expect([...e.eng.getArtist('x').knownAlbumIds].sort()).toEqual(['1', '2'])
  expect(e.eng.getArtist('x').partialAlbums).toEqual([])
})

test('#248 an album already downloaded stays known when a phrase later leaves it out, and is not fetched again when let back in', async () => {
  const e = await engine([album(1, 'Studio One'), album(2, 'Live at Wembley')])
  e.eng.state.artists = [artist('x')]
  await e.eng.syncArtist('x')
  expect([...e.eng.getArtist('x').knownAlbumIds].sort()).toEqual(['1', '2'])
  await e.eng.updateArtist('x', { filters: { ...FILTERS, titleExclude: ['live'] } })
  await e.eng.syncArtist('x')
  expect([...e.eng.getArtist('x').knownAlbumIds].sort()).toEqual(['1', '2'])
  expect([...onDisk().artists[0].knownAlbumIds].sort()).toEqual(['1', '2'])
  await e.eng.updateArtist('x', { filters: { ...FILTERS, titleExclude: [] } })
  e.fetched.length = 0
  await e.eng.syncArtist('x')
  expect(e.fetched).toEqual([])
})

test('#248 a reset clears the history but keeps the title phrases', async () => {
  const e = await engine()
  const filters = { ...FILTERS, titleInclude: ['studio'], titleExclude: ['deluxe'] }
  e.eng.state.artists = [artist('x', { knownAlbumIds: ['1', '4'], filters: { ...filters } })]
  expect(await e.eng.resetArtist('x')).toBe(true)
  expect(e.eng.getArtist('x').knownAlbumIds).toEqual([])
  expect(e.eng.getArtist('x').filters).toEqual(filters)
  expect(onDisk().artists[0].filters).toEqual(filters)
  await e.eng.syncArtist('x')
  expect(albumsOf(e.queued)).toEqual([1])                                      // still filtered after the reset
})

// ---- persistence -----------------------------------------------------------------------------------------------

test('#248 phrases saved through an update are cleaned, written to disk and read back after a restart', async () => {
  const e = await engine()
  e.eng.state.artists = [artist('x')]
  await e.eng.updateArtist('x', { filters: { ...FILTERS, titleInclude: [' Anniversary ', '10,000 Days\n'], titleExclude: ['live', 42, '', 'LIVE', 'x'.repeat(300)] } })
  const want = { ...FILTERS, titleInclude: ['Anniversary', '10,000 Days'], titleExclude: ['live', 'x'.repeat(100)] }
  expect(e.eng.getArtist('x').filters).toEqual(want)
  expect(onDisk().artists[0].filters).toEqual(want)
  e.eng.state = { artists: [] }
  await e.eng.loadState()                                                       // a restart reads the same file
  expect(e.eng.getArtist('x').filters).toEqual(want)
})

test('#248 an update that leaves the phrases out keeps them; one that sends empty lists clears them', async () => {
  const e = await engine()
  e.eng.state.artists = [artist('x', { filters: { ...FILTERS, titleInclude: ['studio'], titleExclude: ['live'] } })]
  await e.eng.updateArtist('x', { filters: { includeSingles: true } })
  expect(e.eng.getArtist('x').filters).toEqual({ ...FILTERS, includeSingles: true, titleInclude: ['studio'], titleExclude: ['live'] })
  await e.eng.updateArtist('x', { filters: { titleInclude: [] } })
  expect(e.eng.getArtist('x').filters).toEqual({ ...FILTERS, includeSingles: true, titleExclude: ['live'] })
})

test('#248 a partial update keeps stored phrases exactly, commas and quotes included, and never splits them', async () => {
  const e = await engine([album(1, '10,000 Days'), album(2, 'Track 10'), album(3, '"Live" at Wembley')])
  const stored = { ...FILTERS, titleInclude: ['10,000 Days', '"Live"'], titleExclude: [','] }
  e.eng.state.artists = [artist('x', { filters: JSON.parse(JSON.stringify(stored)) })]
  await e.eng.updateArtist('x', { schedule: '6h' })
  await e.eng.updateArtist('x', { filters: { includeSingles: true } })
  await e.eng.updateArtist('x', { filters: { ...FILTERS } })                   // the editor with both boxes untouched
  expect(e.eng.getArtist('x').filters).toEqual(stored)
  expect(onDisk().artists[0].filters).toEqual(stored)
  await e.eng.syncArtist('x')
  expect(albumsOf(e.queued)).toEqual([3])                                     // 1 has a comma (excluded), 2 matches neither include
})

test('#248 loading and saving a state file from before this feature leaves every entry as it was', async () => {
  const e = await engine()
  const old = { artists: [artist('a'), artist('b', { filters: { ...FILTERS, includeSingles: true, minReleaseDate: '2020-01-01' } })] }
  // Written the way the engine writes it (two-space JSON), so the file can be compared byte for byte.
  const text = JSON.stringify(old, null, 2)
  fs.writeFileSync(stateFile(), text)
  await e.eng.init()
  await e.eng.shutdown()
  expect(fs.readFileSync(stateFile(), 'utf8')).toBe(text)
  for (const a of onDisk().artists) expect('titleInclude' in a.filters || 'titleExclude' in a.filters).toBe(false)
})

test('#248 a backup round trip keeps the phrases; a restored backup is cleaned like any other input', async () => {
  const e = await engine()
  e.eng.state.artists = [artist('x', { filters: { ...FILTERS, titleInclude: ['Chapter'], titleExclude: ['live', 'ライブ'] } }), artist('y')]
  const backup = JSON.parse(JSON.stringify(e.eng.getArtists()))
  const r = await e.eng.replaceState(backup)
  expect(r).toEqual({ accepted: 2, rejected: 0 })
  expect(e.eng.getArtist('x').filters).toEqual({ ...FILTERS, titleInclude: ['Chapter'], titleExclude: ['live', 'ライブ'] })
  expect(e.eng.getArtist('y').filters).toEqual(FILTERS)                       // an older backup entry gains nothing
  expect(onDisk().artists).toEqual(JSON.parse(JSON.stringify(e.eng.getArtists())))

  await e.eng.replaceState([artist('z', { filters: { ...FILTERS, titleInclude: ['live, remix'], titleExclude: [{}, 'Karaoke', null, ''] } })])
  expect(e.eng.getArtist('z').filters).toEqual({ ...FILTERS, titleInclude: ['live, remix'], titleExclude: ['Karaoke'] })
  await e.eng.replaceState([artist('w', { filters: { ...FILTERS, titleInclude: [], titleExclude: 7 } })])
  expect(e.eng.getArtist('w').filters).toEqual(FILTERS)
})

test('#248 a backup holding "10,000 Days" restores it as one phrase, and the sync does not take "Track 10"', async () => {
  const e = await engine([album(1, '10,000 Days'), album(2, 'Track 10'), album(3, '000 Days Later')])
  const backup = [artist('x', { filters: { ...FILTERS, titleInclude: ['10,000 Days'] } }), artist('y', { filters: { ...FILTERS, titleExclude: [','] } })]
  await e.eng.replaceState(JSON.parse(JSON.stringify(backup)))
  expect(e.eng.getArtist('x').filters.titleInclude).toEqual(['10,000 Days'])
  expect(e.eng.getArtist('y').filters.titleExclude).toEqual([','])            // a lone comma is kept as a phrase
  await e.eng.syncArtist('x')
  expect(albumsOf(e.queued)).toEqual([1])
  e.queued.length = 0
  await e.eng.syncArtist('y')
  expect(albumsOf(e.queued)).toEqual([2, 3])                                  // the comma phrase leaves out "10,000 Days"
})

test('#248 new entries added singly or in bulk get their phrases cleaned, and none when none were given', async () => {
  const e = await engine([])
  const a = await e.eng.addArtist({ sourceArtistId: '1', sourceArtistName: 'A', sourceArtistUrl: '', schedule: 'manual', downloadPath: ROOT, filters: { titleExclude: ['live', ' remix ', '10,000 Days'] } })
  expect(a.filters).toEqual({ ...FILTERS, titleExclude: ['live', 'remix', '10,000 Days'] })
  const [b, c] = await e.eng.addArtistsBulk([
    { sourceArtistId: '2', sourceArtistName: 'B', sourceArtistUrl: '', schedule: 'manual', downloadPath: ROOT, filters: { titleInclude: ['Chapter, Two', 5] } },
    { sourceArtistId: '3', sourceArtistName: 'C', sourceArtistUrl: '', schedule: 'manual', downloadPath: ROOT }
  ])
  expect(b.artist.filters).toEqual({ ...FILTERS, titleInclude: ['Chapter, Two'] })
  expect(c.artist.filters).toEqual(FILTERS)
  await until(() => e.eng.getActiveSyncIds().length === 0)
})

// ---- the renderer's path: the local HTTP server -----------------------------------------------------------------

let server: any
afterAll(async () => { server?.stop(); await tick(20) })
const send = (path: string, method = 'GET', body?: any) =>
  new Promise<{ status: number; json: any }>((resolve) => {
    const port = server.getPort()
    const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, 'x-deemix-token': server.getApiToken(), 'Content-Type': 'application/json' } }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => { let json: any = null; try { json = JSON.parse(text) } catch {} resolve({ status: res.statusCode ?? 0, json }) })
    })
    req.on('error', () => resolve({ status: 0, json: null }))
    if (body !== undefined) req.write(JSON.stringify(body))
    req.end()
  })

test('#248 phrases go through the server on add, edit, read and restore, cleaned on the way in', async () => {
  const e = await engine([])
  const { DeemixServer } = await import(TREE + '/electron/server.ts')
  server = new DeemixServer('127.0.0.1', 30000 + Math.floor(Math.random() * 10000))
  await server.start()

  const added = await send('/api/sync/artists', 'POST', { sourceArtistId: '77', sourceArtistName: 'Seventy', schedule: 'manual', downloadPath: ROOT, filters: { titleExclude: ['live', 'remix', 'karaoke'] } })
  expect(added.status).toBe(200)
  const id = added.json.artist.id
  expect(added.json.artist.filters.titleExclude).toEqual(['live', 'remix', 'karaoke'])
  await until(() => e.eng.getActiveSyncIds().length === 0)

  // The edit window sends each changed box as the phrase list it split; the server cleans and caps, never splits.
  const many = Array.from({ length: 70 }, (_, i) => 'p' + i)
  const edited = await send('/api/sync/artists', 'PUT', { id, filters: { ...FILTERS, titleInclude: many, titleExclude: [' Deluxe ', 3, null, 'y'.repeat(250)] } })
  expect(edited.status).toBe(200)
  const listed = (await send('/api/sync/artists')).json.artists.find((a: any) => a.id === id)
  expect(listed.filters.titleInclude.length).toBe(50)
  expect(listed.filters.titleExclude).toEqual(['Deluxe', 'y'.repeat(100)])

  const restored = await send('/api/sync/artists/restore', 'POST', { artists: [listed] })
  expect(restored.json).toMatchObject({ success: true, accepted: 1, rejected: 0 })
  const back = (await send('/api/sync/artists')).json.artists[0]
  expect(back.filters).toEqual(listed.filters)

  // A quoted phrase through a backup and a partial update stays one phrase.
  await send('/api/sync/artists', 'PUT', { id, filters: { ...FILTERS, titleInclude: ['10,000 Days'], titleExclude: [','] } })
  const withComma = (await send('/api/sync/artists')).json.artists[0]
  await send('/api/sync/artists/restore', 'POST', { artists: [withComma] })
  await send('/api/sync/artists', 'PUT', { id, schedule: '6h', filters: { includeSingles: false } })
  const kept = (await send('/api/sync/artists')).json.artists[0].filters
  expect([kept.titleInclude, kept.titleExclude]).toEqual([['10,000 Days'], [',']])

  // A huge element fits in one request; it is read without failing and saved cut to one 100-character phrase.
  const huge = await send('/api/sync/artists', 'PUT', { id, filters: { ...FILTERS, titleExclude: ['a,'.repeat(150000) + 'live'] } })
  expect(huge.status).toBe(200)
  expect((await send('/api/sync/artists')).json.artists[0].filters.titleExclude).toEqual(['a,'.repeat(50)])

  // Clearing both boxes in the modal: the entry is saved as it was before it had phrases.
  await send('/api/sync/artists', 'PUT', { id, filters: { ...FILTERS, titleInclude: [''], titleExclude: [''] } })
  expect((await send('/api/sync/artists')).json.artists[0].filters).toEqual(FILTERS)
})
