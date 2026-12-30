// #245: a synced list larger than one restore request may carry is not sent; the user is told why, in their language,
// and the rest of the backup still restores.
import { afterEach, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
const TREE = join(import.meta.dir, '..') // the repository itself
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) }
;(globalThis as any).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, String(v)), removeItem: (k: string) => void memory.delete(k) }
console.log = () => {}
console.error = () => {}
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
const MB = 1024 * 1024

const playlist = (i: number, tracks: number) => ({ id: `sync_${i}`, source: 'deezer', sourcePlaylistId: String(i), sourcePlaylistName: `P${i}`, sourcePlaylistUrl: '', schedule: '24h', enabled: true, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, knownTrackIds: Array.from({ length: tracks }, (_, k) => String(1000000000 + i * tracks + k)), failedTracks: [], totalTracksDownloaded: 0, m3uPath: null, downloadPath: '/music', createdAt: '2026-01-01T00:00:00.000Z', origin: 'manual', lastSeenInFavoritesAt: null })
const artist = (i: number) => ({ id: `artist_sync_${i}`, source: 'deezer', sourceArtistId: String(i), sourceArtistName: `A${i}`, knownAlbumIds: ['1'] })

async function restore(playlists: any[], locale = 'en') {
  memory.clear()
  const { createPinia, setActivePinia } = await import(require.resolve('pinia', { paths: [TREE] }))
  setActivePinia(createPinia())
  const { default: i18n, loadLocale } = await import(TREE + '/src/i18n/index.ts')
  await loadLocale(locale)
  i18n.global.locale.value = locale
  const { useBackupStore } = await import(TREE + '/src/stores/backupStore.ts')
  const { useToastStore } = await import(TREE + '/src/stores/toastStore.ts')
  const sent: Record<string, string> = {}
  globalThis.fetch = (async (url: any, init: any) => { sent[new URL(String(url)).pathname] = init?.body; return new Response('{"success":true}', { status: 200 }) }) as any
  const file = { type: 'deemix-backup', version: 1, exportedAt: '', appVersion: '', segments: { settings: null, profiles: null, syncedPlaylists: playlists, syncedArtists: [artist(1)], favourites: null, credentials: null } }
  const result = await useBackupStore().applyBackup(file as any, { settings: false, profiles: false, syncedPlaylists: true, syncedArtists: true, favourites: false, credentials: false } as any)
  const toasts = useToastStore().toasts.map((t: any) => t.message)
  i18n.global.locale.value = 'en'
  return { result, sent, toasts }
}

test('#245 a playlist list over 24 MB is not sent: the restore reports why, and synced artists still restore', async () => {
  const big = Array.from({ length: 2400 }, (_, i) => playlist(i, 1000))   // about 27 MB
  const { result, sent, toasts } = await restore(big)
  expect(sent['/api/sync/playlists/restore']).toBeUndefined()
  expect(result.syncedPlaylists).toBe('error')
  expect(result.errors.syncedPlaylists).toContain('too large to restore')
  expect(result.errors.syncedPlaylists).toContain('the limit is 24 MB')
  expect(result.errors.syncedPlaylists).toStartWith('Synced playlists')
  expect(toasts).toContain(result.errors.syncedPlaylists)                // shown, not only logged
  expect(result.syncedArtists).toBe('ok')
  expect(sent['/api/sync/artists/restore']).toBeDefined()
}, 60_000)

test('#245 the message is in the user\'s language', async () => {
  const { result } = await restore(Array.from({ length: 2400 }, (_, i) => playlist(i, 1000)), 'de')
  expect(result.errors.syncedPlaylists).toContain('zu groß zum Wiederherstellen')
  expect(result.errors.syncedPlaylists).toContain('24 MB')
}, 60_000)

test('#245 the window and the server use the same restore limit', () => {
  const server = readFileSync(TREE + '/electron/server.ts', 'utf8').match(/const MAX_RESTORE_BODY_SIZE = ([\d* ]+)\n/)
  const store = readFileSync(TREE + '/src/stores/backupStore.ts', 'utf8').match(/export const MAX_RESTORE_BYTES = ([\d* ]+)\n/)
  expect(server).not.toBeNull(); expect(store).not.toBeNull()
  expect(eval(store![1])).toBe(eval(server![1]))
  expect(eval(server![1])).toBe(24 * MB)
})

test('a list under the limit is sent exactly as before, and restores', async () => {
  const small = [playlist(1, 5), playlist(2, 5)]
  const { result, sent, toasts } = await restore(small)
  expect(sent['/api/sync/playlists/restore']).toBe(JSON.stringify({ playlists: small }))
  expect(sent['/api/sync/artists/restore']).toBe(JSON.stringify({ artists: [artist(1)] }))
  expect(result).toMatchObject({ syncedPlaylists: 'ok', syncedArtists: 'ok', errors: {} })
  expect(toasts).toEqual([])
})
