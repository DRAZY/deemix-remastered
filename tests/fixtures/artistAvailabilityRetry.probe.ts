import { test, expect, mock, afterEach } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { EventEmitter } from 'events'

let userData = ''
mock.module('electron', () => ({ app: { getPath: () => userData, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() }, safeStorage: { isEncryptionAvailable: () => false } }))
const service = (name: string) => join(import.meta.dir, '../../electron/services', name + '.ts')
mock.module(service('deezerPublicApi'), () => ({
  fetchDeezerPublicJson: async () => ({ error: { message: 'stubbed' } }),
  fetchDeezerPublicPaginated: async () => [], joinChunks: (c: any[]) => c.join(''), DeezerQuotaError: class extends Error {}
}))
const queued: number[] = []
let errorCode = ''
const dl = Object.assign(new EventEmitter(), {
  clearGeneration: 0,
  download: async (o: any) => {
    queued.push(o.trackId)
    if (o.trackId === 2 && errorCode) throw Object.assign(new Error(errorCode), { code: errorCode })
    return String(o.trackId)
  },
  getAllProgress: () => [{ id: '1', status: 'completed' }, { id: '2', status: 'completed' }]
})
mock.module(service('downloader'), () => ({ downloader: dl }))
afterEach(() => { if (userData) rmSync(userData, { recursive: true, force: true }) })
async function setup(retry: boolean | undefined, known = false) {
  userData = mkdtempSync(join(tmpdir(), 'artist-availability-'))
  const { artistSync, DEFAULT_ARTIST_FILTERS } = await import('../../electron/services/artistSync')
  const e: any = new (artistSync.constructor as any)()
  const now = new Date().toISOString()
  e.state = { artists: [{
    id: 'a', source: 'deezer', sourceArtistId: '1', sourceArtistName: 'Test', sourceArtistUrl: '',
    schedule: 'manual', enabled: true, lastSyncAt: now, lastSyncStatus: 'partial', lastSyncError: null,
    firstSyncCompletedAt: now, knownAlbumIds: known ? ['10'] : [],
    failedAlbums: known ? [{ sourceAlbumId: '10', title: 'Album', releaseDate: null, error: '1 track(s) unavailable in your region' }] : [],
    partialAlbums: [], totalAlbumsDownloaded: 0, totalTracksDownloaded: 0, downloadPath: userData,
    filters: { ...DEFAULT_ARTIST_FILTERS }, firstSyncMode: 'date-threshold',
    createdAt: now, origin: 'manual', lastSeenInFavoritesAt: null
  }] }
  e.setSettingsProvider(() => ({ retryUnavailableArtistTracks: retry }))
  e.fetchDeezerArtistDiscography = async () => [{ id: 10, title: 'Album', record_type: 'album' }]
  e.fetchDeezerAlbumTracks = async () => [{ id: 1, title: 'Intro' }, { id: 2, title: 'Part' }]
  queued.length = 0
  return e
}
test('existing default accepts unavailable releases and does not retry them', async () => {
  const e = await setup(undefined)
  errorCode = 'GEO_RESTRICTED'
  await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds).toEqual(['10'])
  queued.length = 0
  await e.syncArtist('a')
  expect(queued).toEqual([])
})
test('opt-in rechecks regional errors past three attempts, survives reload and completes on availability', async () => {
  const e = await setup(true)
  errorCode = 'GEO_RESTRICTED'
  for (let i = 0; i < 4; i++) {
    await e.syncArtist('a')
    const a = e.getArtist('a')
    expect(a.knownAlbumIds).toEqual([])
    expect(a.lastSyncStatus).toBe('partial')
    expect(a.partialAlbums[0].failedTrackIds).toEqual([2])
  }
  await e.loadState()
  expect(e.getArtist('a').partialAlbums[0].failedTrackIds).toEqual([2])
  errorCode = ''
  await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds).toEqual(['10'])
  expect(e.getArtist('a').lastSyncStatus).toBe('success')
  expect(e.getArtist('a').partialAlbums).toEqual([])
})
test('ordinary transient failures keep the original three-attempt limit', async () => {
  const e = await setup(true)
  errorCode = 'NETWORK_ERROR'
  for (let i = 0; i < 3; i++) await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds).toEqual(['10'])
  expect(e.getArtist('a').partialAlbums).toEqual([])
})
test('recover a still-recorded old regional failure and allow turning the option off again', async () => {
  const e = await setup(true, true)
  errorCode = 'TRACK_UNAVAILABLE'
  await e.syncArtist('a')
  expect(queued).toEqual([1, 2])
  expect(e.getArtist('a').knownAlbumIds).toEqual([])
  e.setSettingsProvider(() => ({ retryUnavailableArtistTracks: false }))
  await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds).toEqual(['10'])
})

test('an empty album stays pending with opt-in, and succeeds when tracks become available', async () => {
  const e = await setup(true)
  errorCode = ''
  const available = e.fetchDeezerAlbumTracks
  e.fetchDeezerAlbumTracks = async () => []
  await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds).toEqual([])
  expect(e.getArtist('a').lastSyncStatus).toBe('error')
  e.fetchDeezerAlbumTracks = available
  await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds).toEqual(['10'])
  expect(e.getArtist('a').lastSyncStatus).toBe('success')
})
