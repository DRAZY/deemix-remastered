import { afterEach, describe, expect, test } from 'bun:test'

// Minimal browser surface the stores touch outside Vue.
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}
;(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k)
}

// MyLife #18 (promised to Alex in Discussions #105): a failed single track must show why, on its row and in history.
describe('single-track failure reason', () => {
  const realFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = realFetch
    delete (globalThis as any).document
  })

  async function failWith(serverError: string | undefined) {
    globalThis.fetch = (async (url: any) => {
      const u = String(url)
      if (/\/api\/download$/.test(u)) return new Response('{"id":"srv-1"}', { status: 200 })
      if (/\/api\/queue$/.test(u)) {
        return new Response(JSON.stringify({ queue: [{ id: 'srv-1', status: 'error', progress: 0, error: serverError }] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    }) as any
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useDownloadStore } = await import('../src/stores/downloadStore')
    ;(globalThis as any).document = { documentElement: { setAttribute() {} } }
    const store = useDownloadStore()
    await store.addDownload({ id: 7, title: 'Lay Down, Stay Down', artist: { name: 'X' }, album: {} } as any)
    for (let i = 0; i < 40 && store.downloads[0]?.status !== 'error'; i++) await new Promise(r => setTimeout(r, 100))
    const row = store.downloads[0]
    const history = store.downloadHistory[0]
    const { useSettingsStore } = await import('../src/stores/settingsStore')
    await new Promise(r => setTimeout(r, 1200))
    store.$dispose()
    useSettingsStore().$dispose()
    return { row, history }
  }

  test('the server reason reaches the row and the history entry', async () => {
    const { row, history } = await failWith('Track not available in your region')
    expect(row.status).toBe('error')
    expect(row.error).toBe('Track not available in your region')
    expect(history.status).toBe('error')
    expect(history.error).toBe('Track not available in your region')
  })

  test('a failure with no reason still gets a reason line', async () => {
    const { row, history } = await failWith('')
    expect(row.status).toBe('error')
    expect(row.error).toBe('Download failed')
    expect(history.error).toBe('Download failed')
  })
})
