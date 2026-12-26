import { afterEach, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'
import { collectDeezerPages } from '../electron/services/deezerPages'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// An answer with no data list was read as an empty list: a playlist sync then forgot every track it knew, and an
// artist sync could mark an album as fully downloaded.
const restores: (() => void)[] = []
afterEach(() => { while (restores.length) restores.pop()!() })

test('a page without a data list is an error; a real empty list is still empty', async () => {
  await expect(collectDeezerPages(async () => ({}))).rejects.toThrow('unreadable page')
  await expect(collectDeezerPages(async () => ({ total: 5 }))).rejects.toThrow('unreadable page')
  expect(await collectDeezerPages(async () => ({ data: [], total: 0 }))).toEqual([])
})

test('a playlist sync given a broken answer keeps the tracks it knew', async () => {
  const api = await import('../electron/services/deezerPublicApi')
  const { playlistSync } = await import('../electron/services/playlistSync')
  const eng: any = playlistSync
  const saved = { state: eng.state, save: eng.saveState, info: eng.fetchDeezerPlaylistInfo }
  restores.push(() => { eng.state = saved.state; eng.saveState = saved.save; eng.fetchDeezerPlaylistInfo = saved.info })
  eng.saveState = async () => {}
  eng.fetchDeezerPlaylistInfo = async () => ({})
  const { spyOn } = await import('bun:test')
  const spy = spyOn(api, 'fetchDeezerPublicJson').mockImplementation((async () => ({})) as any)
  restores.push(() => spy.mockRestore())
  const record = { id: 'pl', source: 'deezer', sourcePlaylistId: '7', sourcePlaylistName: 'P', schedule: 'manual', enabled: true, knownTrackIds: ['1', '2', '3'], failedTracks: [], totalTracksDownloaded: 3, lastSyncAt: '2026-12-01T00:00:00.000Z' }
  eng.state = { version: 1, playlists: [record] }
  const result = await eng.syncPlaylist('pl')
  expect(result.error).toBeTruthy()
  expect(record.knownTrackIds).toEqual(['1', '2', '3'])
})

test('an album whose track list comes back broken is not reported as an empty album', async () => {
  const api = await import('../electron/services/deezerPublicApi')
  const { artistSync } = await import('../electron/services/artistSync')
  const { spyOn } = await import('bun:test')
  const spy = spyOn(api, 'fetchDeezerPublicJson').mockImplementation((async () => ({})) as any)
  restores.push(() => spy.mockRestore())
  await expect((artistSync as any).fetchDeezerAlbumTracks(10)).rejects.toThrow('unreadable page')
})
