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
const dl = Object.assign(new EventEmitter(), {
  clearGeneration: 0, download: async (o: any) => { queued.push(o.trackId); return String(o.trackId) },
  getAllProgress: () => queued.map(id => ({ id: String(id), status: 'completed' }))
})
mock.module(service('downloader'), () => ({ downloader: dl }))
afterEach(() => { if (userData) rmSync(userData, { recursive: true, force: true }) })
const albums = [
  { id: 10, title: 'Folge 1: SHERLOCK HOLMES', record_type: 'album', release_date: '2026-12-01' },
  { id: 11, title: 'Inspector Lestrade 1', record_type: 'ep', release_date: '2026-12-01' },
  { id: 12, title: 'Jules Verne 1', record_type: 'album', release_date: '2026-12-01' },
  { id: 13, title: 'Sherlock Holmes Teaser', record_type: 'single', release_date: '2026-12-01' },
  { id: 14, title: 'Sherlock Holmes Old', record_type: 'album', release_date: '2025-01-01' }
]
async function setup() {
  userData = mkdtempSync(join(tmpdir(), 'artist-title-'))
  const { artistSync } = await import('../../electron/services/artistSync')
  const e: any = new (artistSync.constructor as any)()
  const now = new Date().toISOString()
  const artist = (id: string, filters: any = {}, mode = 'date-threshold') => ({
    id, source: 'deezer', sourceArtistId: id, sourceArtistName: id, sourceArtistUrl: '',
    schedule: 'manual', enabled: true, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null,
    firstSyncCompletedAt: null, knownAlbumIds: [], failedAlbums: [], partialAlbums: [],
    totalAlbumsDownloaded: 0, totalTracksDownloaded: 0, downloadPath: userData,
    filters: { minReleaseDate: '2026-01-01', ...filters }, firstSyncMode: mode,
    createdAt: now, origin: 'manual', lastSeenInFavoritesAt: null
  })
  e.fetchDeezerArtistDiscography = async () => albums
  e.fetchDeezerAlbumTracks = async (id: number) => [{ id, title: 'Track' }]
  queued.length = 0
  return { e, artist }
}
test('include and exclude apply per job, alongside type and date, with literal case-insensitive terms', async () => {
  const { e, artist } = await setup()
  await e.replaceState([
    artist('a', { titleIncludeTerms: [' sherlock holmes ', 'lestrade', ''], titleExcludeTerms: ['lestrade'] }),
    artist('b', { titleFilterMode: 'exclude', titleFilterTerms: ['holmes', 'Lestrade'] }),
    artist('c')
  ])
  await e.syncArtist('a')
  expect(e.getArtist('a').knownAlbumIds.sort()).toEqual(['10'])
  expect(queued.splice(0)).toEqual([10])
  await e.syncArtist('b')
  expect(queued.splice(0)).toEqual([12])
  await e.syncArtist('c')
  expect(queued.splice(0)).toEqual([10, 11, 12])
})
test('filter changes and reload make newly included albums eligible without requeueing known albums', async () => {
  const { e, artist } = await setup()
  await e.replaceState([artist('a', { titleFilterMode: 'include', titleFilterTerms: ['Holmes'] })])
  await e.syncArtist('a')
  expect(queued.splice(0)).toEqual([10])
  await e.updateArtist('a', { filters: { titleIncludeTerms: [], titleExcludeTerms: [] } })
  await e.loadState()
  expect(e.getArtist('a').filters.titleIncludeTerms).toEqual([])
  await e.syncArtist('a')
  expect(queued.splice(0)).toEqual([11, 12])
  expect(e.getArtist('a').knownAlbumIds.sort()).toEqual(['10', '11', '12'])
})
test('subscribe-forward records only matching releases; empty include permits all', async () => {
  const { e, artist } = await setup()
  await e.replaceState([
    artist('a', { titleFilterMode: 'include', titleFilterTerms: ['Holmes'] }, 'subscribe-forward'),
    artist('b', { titleFilterMode: 'include', titleFilterTerms: [' ', ''] })
  ])
  await e.syncArtist('a')
  expect(queued).toEqual([])
  expect(e.getArtist('a').knownAlbumIds).toEqual(['10'])
  await e.syncArtist('b')
  expect(queued).toEqual([10, 11, 12])
  expect(e.getArtist('b').knownAlbumIds.sort()).toEqual(['10', '11', '12'])
})

test('round-trip both lists through backup restore; exclusions override an embedded phrase', async () => {
  const { e, artist } = await setup()
  await e.replaceState([artist('a', { titleIncludeTerms: ['Holmes', 'Lestrade'], titleExcludeTerms: ['Lestrade'] })])
  const snapshot = JSON.parse(JSON.stringify(e.getArtists()))
  await e.replaceState([])
  await e.replaceState(snapshot)
  await e.loadState()
  expect(e.getArtist('a').filters.titleIncludeTerms).toEqual(['Holmes', 'Lestrade'])
  expect(e.getArtist('a').filters.titleExcludeTerms).toEqual(['Lestrade'])
  await e.syncArtist('a')
  expect(queued).toEqual([10])
})
