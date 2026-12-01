import { afterEach, describe, expect, test } from 'bun:test'

// Minimal browser surface the stores touch outside Vue.
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}
;(globalThis as any).localStorage = (globalThis as any).localStorage ?? {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k)
}

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const json = (body: any) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

describe('Link Analyzer keeps its job across a tab switch (#185)', () => {
  test('a Spotify match started on the page finishes and is still there on return', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (url: any) => {
      const u = String(url)
      calls.push(u.replace(/^http:\/\/localhost:\d+/, ''))
      if (u.includes('/api/spotify/analyze')) return json({ type: 'playlist', id: 'p1', data: { name: '2000s R&B' } })
      if (u.includes('/api/spotify/convert-progress')) return json({ current: 1, total: 2 })
      if (u.includes('/api/spotify/convert')) { await wait(150); return json({ service: 'deezer', matched: [{ spotify: { id: 'a' }, match: { id: 1 } }, { spotify: { id: 'b' }, match: { id: 2 } }] }) }
      return json({})
    }) as any

    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useLinkAnalyzerStore } = await import('../src/stores/linkAnalyzerStore')

    // On the page: paste, analyze, start the match.
    const page = useLinkAnalyzerStore()
    page.linkInput = 'https://open.spotify.com/playlist/37i9dQZF1DX0Uv9tZ47pWo'
    await page.analyzeLink()
    expect(page.spotifyResult?.id).toBe('p1')
    const job = page.convertSpotifyToDeezer()
    await wait(20)
    expect(page.isConverting).toBe(true)

    // The page is gone (the user went to Downloads). Nothing holds the job but the store.
    await job

    // Back on the tab: a fresh page reads the same store and sees the finished match.
    const back = useLinkAnalyzerStore()
    expect(back.linkInput).toContain('open.spotify.com/playlist/')
    expect(back.isConverting).toBe(false)
    expect(back.conversionResult?.matched).toHaveLength(2)
    // One match on the server, not a second run because the result was lost.
    expect(calls.filter((c) => c === '/api/spotify/convert')).toHaveLength(1)
  })

  test('the target service the user picked is not reset on return', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useLinkAnalyzerStore } = await import('../src/stores/linkAnalyzerStore')
    const s = useLinkAnalyzerStore()
    expect(s.targetDefaulted).toBe(false)
    s.targetDefaulted = true
    s.targetService = 'qobuz'
    expect(useLinkAnalyzerStore().targetService).toBe('qobuz')
    expect(useLinkAnalyzerStore().targetDefaulted).toBe(true)
  })
})
