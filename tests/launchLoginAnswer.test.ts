// #242: the launch syncs wait for the window's first sign-in answer, which the server counts on
// /api/auth/login or /api/auth/status. This pins that the window's start-up sends one of the two, with or without a
// saved login, so the wait never runs to its bound for a user who has no Deezer login (Qobuz only, or signed out).
import { afterEach, expect, test } from 'bun:test'
import { join } from 'path'
const TREE = join(import.meta.dir, '..') // the repository itself
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) }
;(globalThis as any).localStorage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, String(v)), removeItem: (k: string) => void memory.delete(k) }
console.log = () => {}
console.error = () => {}
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

async function start(savedArl: string | null, reply: (url: string) => Response) {
  memory.clear()
  const { createPinia, setActivePinia } = await import(require.resolve('pinia', { paths: [TREE] }))
  setActivePinia(createPinia())
  const { useAuthStore } = await import(TREE + '/src/stores/authStore.ts')
  const { useSettingsStore } = await import(TREE + '/src/stores/settingsStore.ts')
  const auth = useAuthStore(); const settings = useSettingsStore()
  if (savedArl) await settings.setArl(savedArl)
  const asked: string[] = []
  globalThis.fetch = (async (url: any) => { asked.push(new URL(String(url)).pathname); return reply(String(url)) }) as any
  await auth.init()
  auth.$dispose(); settings.$dispose()
  return asked
}
const json = (status: number, body: any) => new Response(JSON.stringify(body), { status })

test('with no saved Deezer login the window asks /api/auth/status', async () => {
  expect(await start(null, () => json(200, { authenticated: false, user: null }))).toEqual(['/api/auth/status'])
})
test('with a saved Deezer login the window asks /api/auth/login, whether it succeeds or fails', async () => {
  const ARL = 'a'.repeat(192)
  expect(await start(ARL, () => json(200, { success: true, user: { id: 1 }, arl: ARL }))).toEqual(['/api/auth/login'])
  expect((await start(ARL, () => json(401, { error: 'Invalid or expired ARL token', code: 'ARL_REJECTED' })))[0]).toBe('/api/auth/login')
})
