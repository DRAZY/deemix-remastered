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

const ARL = 'a'.repeat(192)
const realFetch = globalThis.fetch
const realSetTimeout = globalThis.setTimeout
let answer: () => Response
let logins = 0
let retries: { run: () => Promise<void>; delay: number }[] = []
let auth: any
let settings: any

const reply = (status: number, body: any) => () => new Response(JSON.stringify(body), { status })
const offline = reply(401, { error: 'getaddrinfo ENOTFOUND www.deezer.com', code: 'ENOTFOUND' })
const rejected = reply(401, { error: 'Invalid or expired ARL token', code: 'ARL_REJECTED' })
const accepted = reply(200, { success: true, user: { id: 1, name: 'U' }, arl: ARL })

beforeEach(async () => {
  memory.clear()
  logins = 0
  retries = []
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { LOGIN_RETRY_MS, useAuthStore } = await import('../src/stores/authStore')
  const { useSettingsStore } = await import('../src/stores/settingsStore')
  auth = useAuthStore()
  settings = useSettingsStore()
  await settings.setArl(ARL)
  globalThis.fetch = (async (url: any) => {
    if (String(url).includes('/api/auth/login')) logins++
    return answer()
  }) as any
  // Hold the long retry timers so the tests can run them by hand.
  globalThis.setTimeout = ((fn: any, ms: number, ...rest: any[]) => {
    if (ms >= LOGIN_RETRY_MS) return void retries.push({ run: fn, delay: ms })
    return realSetTimeout(fn, ms, ...rest)
  }) as any
})
afterEach(() => {
  globalThis.fetch = realFetch
  globalThis.setTimeout = realSetTimeout
  auth.$dispose()
  settings.$dispose()
})

describe('The saved Deezer login', () => {
  test('survives starting offline, and logs in once Deezer is back', async () => {
    answer = offline
    await auth.init()
    expect(settings.settings.arl).toBe(ARL)
    expect(auth.isAuthenticated).toBe(false)

    await retries[0].run()
    expect(retries[1].delay).toBe(retries[0].delay * 2)

    answer = accepted
    await retries[1].run()
    expect(auth.isAuthenticated).toBe(true)
    expect(retries).toHaveLength(2)
  })

  test('survives a timeout', async () => {
    answer = () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }) }
    await auth.init()
    expect(settings.settings.arl).toBe(ARL)
  })

  test('is removed when Deezer rejects it, with no retry', async () => {
    answer = rejected
    await auth.init()
    expect(settings.settings.arl).toBe('')
    expect(retries).toHaveLength(0)
  })

  test('survives a rejected different ARL and a failed email login', async () => {
    answer = rejected
    await auth.login('b'.repeat(192))
    await auth.loginWithEmail('a@b.c', 'x')
    expect(settings.settings.arl).toBe(ARL)
  })

  test('stops retrying after logging out', async () => {
    answer = offline
    await auth.init()
    await auth.logout()
    logins = 0
    await retries[0].run()
    expect(logins).toBe(0)
    expect(retries).toHaveLength(1)
  })
})
