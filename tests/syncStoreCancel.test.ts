// #229, renderer side: the sync store's handling of Cancel on a playlist row.
//
import { expect, test } from 'bun:test'
const TREE = require('path').join(import.meta.dir, '..') // the repository itself

// The backend the store talks to: a playlist sync that is running, and stays running after a cancel request until
// it reports that it ended. Events reach the store through the same listeners the app registers.
const listeners: Record<string, (data: any) => void> = {}
let active = ['p1']
const posts: string[] = []
;(globalThis as any).window = {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  electronAPI: {
    getServerPort: async () => 6595,
    playlistSync: {
      onSyncStart: (f: any) => { listeners.start = f }, onSyncProgress: (f: any) => { listeners.progress = f },
      onSyncComplete: (f: any) => { listeners.complete = f }, onSyncError: (f: any) => { listeners.error = f }
    }
  }
}
const memory = new Map<string, string>()
;(globalThis as any).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, String(v)), removeItem: (k: string) => void memory.delete(k) }
console.log = () => {}
console.warn = () => {}
globalThis.fetch = (async (url: any, init?: any) => {
  const u = String(url).replace(/^http:\/\/127\.0\.0\.1:\d+/, '')
  if (init?.method === 'POST') posts.push(u)
  const json = (o: any) => new Response(JSON.stringify(o), { status: 200, headers: { 'Content-Type': 'application/json' } })
  if (u === '/api/sync/playlists') return json({ playlists: [{ id: 'p1', knownTrackIds: [], failedTracks: [] }], activeSyncIds: active, lastFavoritesRefreshAt: null })
  return json({ success: true })
}) as any

test('#229 a cancelled playlist row stays "syncing" until the sync reports that it ended', async () => {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSyncStore } = await import(TREE + '/src/stores/syncStore.ts')
  const store = useSyncStore()
  await store.init()
  listeners.progress({ playlistId: 'p1', current: 1, total: 3, phase: 'downloading' })
  expect(store.isSyncing('p1')).toBe(true)
  await store.cancelSync('p1')
  expect(posts).toContain('/api/sync/cancel')
  // The backend is still finishing the songs in progress and will refuse to start this playlist again until then.
  expect(store.isSyncing('p1')).toBe(true)                        // 29ce2e3: false, so the row offers "Sync" and the click does nothing
  expect(store.getProgress('p1')).toEqual({ current: 1, total: 3, phase: 'downloading' })
  active = []
  listeners.complete({ playlistId: 'p1' })
  expect(store.isSyncing('p1')).toBe(false); expect(store.getProgress('p1')).toBeUndefined()
})
