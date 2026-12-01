import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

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

const posts: any[] = []
const realFetch = globalThis.fetch
beforeEach(() => {
  posts.length = 0
  globalThis.fetch = (async (url: any, init?: any) => {
    if (String(url).endsWith('/api/settings') && init?.method === 'POST') posts.push(JSON.parse(init.body))
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as any
})
afterEach(() => { globalThis.fetch = realFetch })

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('Settings reach the server without starting a download', () => {
  test('changing bitrate fallback and quality pushes them once, debounced', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useSettingsStore } = await import('../src/stores/settingsStore')
    const { useDownloadStore, SETTINGS_PUSH_DELAY_MS } = await import('../src/stores/downloadStore')
    const settings = useSettingsStore()
    useDownloadStore() // the app creates it at startup
    settings.isLoaded = true
    await wait(10)
    posts.length = 0

    // Flip from whatever the defaults are, so this is a real change.
    const fallback = !settings.settings.bitrateFallback
    const quality = settings.settings.quality === '128' ? '320' : '128'
    settings.settings.bitrateFallback = fallback
    settings.settings.quality = quality
    await wait(SETTINGS_PUSH_DELAY_MS + 200)

    expect(posts.length).toBe(1)
    expect(posts[0].bitrateFallback).toBe(fallback)
    expect(posts[0].quality).toBe(quality === '128' ? 'MP3_128' : 'MP3_320')
  })

  test('nothing is pushed before settings have loaded', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useSettingsStore } = await import('../src/stores/settingsStore')
    const { useDownloadStore, SETTINGS_PUSH_DELAY_MS } = await import('../src/stores/downloadStore')
    const settings = useSettingsStore()
    useDownloadStore()
    settings.isLoaded = false
    settings.settings.bitrateFallback = !settings.settings.bitrateFallback
    await wait(SETTINGS_PUSH_DELAY_MS + 200)
    expect(posts.length).toBe(0)
  })
})
