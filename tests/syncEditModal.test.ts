// #248 the Sync page's edit window: its layout at small window heights, the store's report of a refused save, and the
// editor's handling of the title boxes (fixtures/syncEditModal.probe.ts, in its own process: it replaces modules).
import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { runIsolated } from './isolated'
const TREE = join(import.meta.dir, '..')

test('#248 the edit window is capped to the window height: its fields scroll and Save/Cancel stay in view', () => {
  const vue = readFileSync(join(TREE, 'src/views/SyncView.vue'), 'utf8')
  const classesOf = (marker: string) => {
    const m = vue.match(new RegExp(`data-edit-modal="${marker}"[^>]*class="([^"]+)"`))
    if (!m) throw new Error('no element marked ' + marker)
    return m[1].split(/\s+/)
  }
  expect(classesOf('panel')).toEqual(expect.arrayContaining(['flex', 'flex-col', 'max-h-[calc(100vh-2rem)]', 'max-w-md', 'p-6']))
  expect(classesOf('body')).toEqual(expect.arrayContaining(['overflow-y-auto', 'min-h-0', 'space-y-4']))
  expect(classesOf('actions')).toEqual(expect.arrayContaining(['shrink-0', 'flex', 'justify-end', 'mt-6']))
  // The title, the fields and the buttons are the panel's three children, in that order.
  const panel = vue.indexOf('data-edit-modal="panel"'), body = vue.indexOf('data-edit-modal="body"'), actions = vue.indexOf('data-edit-modal="actions"')
  expect(panel).toBeLessThan(body)
  expect(body).toBeLessThan(actions)
  expect(vue.slice(body, actions)).toContain('editTitleFiltersHelp')            // the title boxes are inside the scrolling part
})

// ---- the store: a refused save is reported ----------------------------------------------------------------------

const saved = { window: (globalThis as any).window, localStorage: (globalThis as any).localStorage, fetch: globalThis.fetch }
afterAll(() => { Object.assign(globalThis, saved) })

test('#248 the artist store reports whether the server saved an edit', async () => {
  ;(globalThis as any).window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), electronAPI: {} }
  const memory = new Map<string, string>()
  ;(globalThis as any).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, String(v)), removeItem: (k: string) => void memory.delete(k) }
  const quiet = { error: console.error, warn: console.warn }
  console.error = () => {}; console.warn = () => {}
  let answer: number | Error = 200
  const puts: any[] = []
  globalThis.fetch = (async (url: any, init?: any) => {
    if (init?.method === 'PUT') {
      puts.push(JSON.parse(init.body))
      if (answer instanceof Error) throw answer
      return new Response(JSON.stringify(answer === 200 ? { success: true } : { error: 'Failed to update artist' }), { status: answer })
    }
    return new Response(JSON.stringify({ artists: [], activeSyncIds: [], lastFavoritesRefreshAt: null }), { status: 200 })
  }) as any
  try {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useArtistSyncStore } = await import(TREE + '/src/stores/artistSyncStore.ts')
    const store = useArtistSyncStore()
    expect(await store.updateArtist('a1', { schedule: '6h' })).toBe(true)
    answer = 500
    expect(await store.updateArtist('a1', { schedule: '6h' })).toBe(false)
    answer = 400
    expect(await store.updateArtist('a1', { schedule: '6h' })).toBe(false)
    answer = new Error('connection refused')
    expect(await store.updateArtist('a1', { schedule: '6h' })).toBe(false)
    expect(puts.length).toBe(4)
    expect(puts[0]).toEqual({ id: 'a1', schedule: '6h' })
  } finally {
    Object.assign(console, quiet)
  }
})

test('#248 the artist edit window: title boxes, hand-edited entries, limits and refused saves: 11 checks in fixtures/syncEditModal.probe.ts', () => runIsolated('syncEditModal.probe.ts', 11), 180_000)
