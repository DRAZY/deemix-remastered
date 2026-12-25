import { afterEach, expect, test } from 'bun:test'

// Minimal browser surface the stores touch outside Vue.
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}
;(globalThis as any).document = (globalThis as any).document ?? {
  createElement: () => ({}),
  documentElement: { setAttribute() {}, removeAttribute() {}, classList: { add() {}, remove() {}, toggle() {} }, style: { setProperty() {} } }
}
;(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k)
}
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch; delete (window as any).electronAPI })

async function closeWith(clearQueue: boolean, load = true) {
  globalThis.fetch = (async () => Response.json({})) as any
  const atClose: any[] = [], later: any[] = []
  ;(window as any).electronAPI = {
    getServerPort: async () => 6595,
    storage: { loadDownloadsState: async () => ({ downloads: [], downloadHistory: [{ id: 'old' }] }), saveDownloadsState: async (s: any) => { later.push(s) }, saveDownloadsStateNow: (s: any) => { atClose.push(s) } }
  }
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useDownloadStore } = await import('../src/stores/downloadStore')
  const store = useDownloadStore()
  if (load) {
    await store.init()
    await new Promise(r => setTimeout(r, 900)) // its own save after loading
    later.length = 0
    store.downloads.push({ id: 'new', title: 'T', status: 'completed' } as any)
    store.clearCompleted() // any change starts the save timer
    store.downloads.push({ id: 'new', title: 'T', status: 'completed' } as any)
  }
  store.saveOnClose(clearQueue)
  const saved = [...atClose]
  await new Promise(r => setTimeout(r, 900)) // the timer must not write again
  return { saved, later }
}

test('closing the app writes the queue before the window is gone', async () => {
  const { saved, later } = await closeWith(false)
  expect(saved.map(s => s.downloads.map((d: any) => d.id))).toEqual([['new']])
  expect(later).toEqual([])
})

test('"Clear queue on close" writes an empty queue and keeps the history', async () => {
  const { saved, later } = await closeWith(true)
  expect(saved.map(s => [s.downloads.length, s.downloadHistory.length])).toEqual([[0, 1]])
  expect(JSON.parse(memory.get('downloads')!)).toEqual([])
  expect(later).toEqual([])
})

test('closing before the queue has loaded does not replace it with an empty one', async () => {
  memory.set('downloads', '[{"id":"kept"}]')
  const { saved, later } = await closeWith(true, false)
  expect(saved).toEqual([])
  expect(later).toEqual([])
  expect(memory.get('downloads')).toBe('[{"id":"kept"}]')
})
