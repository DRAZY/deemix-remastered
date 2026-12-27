import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'

const ROOT = join(import.meta.dir, '..')
const lp: any = await import(join(ROOT, 'electron', 'loginPartitions.ts'))
const mainSrc = readFileSync(join(ROOT, 'electron', 'main.ts'), 'utf8')
const modalSrc = readFileSync(join(ROOT, 'src', 'components', 'LoginModal.vue'), 'utf8')

const AUTH = 'https://www.deezer.com/ajax/gw-light.php?method=deezer_userAuth&api_version=1.0&input=3'
const VERIFY = 'https://www.deezer.com/_sec/cp_challenge/verify'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A fake Deezer login window: session, cookie jar, request hook, and a page that does 428 -> check -> form, no resend. */
function fakeWindow(opts: { path?: string; passwords?: number; buttons?: number } = {}) {
  const jar = new Map<string, string>()
  let hook: ((d: any) => void) | null = null
  const listeners: Record<string, Array<() => void>> = {}
  const shown = () => [{}]
  const location = { origin: 'https://www.deezer.com', pathname: opts.path ?? '/login', get href() { return this.origin + this.pathname } }
  const page: any = { submits: 0, autoClicks: 0, checkPassedOnNextSubmit: false }
  const button = () => ({ disabled: false, getClientRects: shown, click() { if (this.disabled) return; page.autoClicks++; page.submit() } })
  const buttons = Array.from({ length: opts.buttons ?? 1 }, button)
  const form = { querySelectorAll: () => buttons }
  const pws = Array.from({ length: opts.passwords ?? 1 }, () => ({ value: '', form, getClientRects: shown }))
  const isolatedWindow: any = {} // the isolated world's globals, kept per document
  const document = {
    querySelectorAll: (sel: string) => (sel.includes('password') ? pws : []),
    addEventListener: (type: string, fn: () => void) => { (listeners[type] ??= []).push(fn) }
  }
  const fire = (type: string) => (listeners[type] ?? []).forEach((fn) => fn())
  const wc = {
    id: 7,
    session: { webRequest: { onCompleted: (...a: any[]) => { hook = a.at(-1) } } },
    executeJavaScriptInIsolatedWorld: async (world: number, [{ code }]: { code: string }[]) => {
      expect(world).toBe(lp.LOGIN_RETRY_WORLD)
      new Function('document', 'window', 'location', code)(document, isolatedWindow, location)
    }
  }
  const completed = (url: string, statusCode: number, webContentsId = 7) => hook?.({ url, statusCode, webContentsId })
  Object.assign(page, {
    jar, wc, pws, buttons, location, completed, fire, hooked: () => hook !== null,
    type(v: string) { pws[0].value = v; fire('input') },
    submit() {
      page.submits++
      fire('submit')
      if (jar.get('sec_cpt') === 'passed') { completed(AUTH, 200); jar.set('arl', 'a'.repeat(192)); return }
      completed(AUTH, 428)
      buttons.forEach((b) => { b.disabled = true }) // check overlay
      page.passCheck = () => { jar.set('sec_cpt', 'passed'); completed(VERIFY, 200); setTimeout(() => buttons.forEach((b) => { b.disabled = false }), 300) }
    }
  })
  return page
}

function challenged(opts?: Parameters<typeof fakeWindow>[0]) {
  const w = fakeWindow(opts)
  lp.retryLoginAfterCheck(w.wc)
  w.pws.forEach((p: any) => { p.value = 'hunter2' })
  w.submit() // user presses Log in once -> 428 + check
  return w
}

describe('#218 resend after a passed security check', () => {
  test('one press signs in: 428 -> check -> the app presses Log in once', async () => {
    const w = challenged()
    w.passCheck()
    await wait(800)
    expect(w.autoClicks).toBe(1)
    expect(w.submits).toBe(2)
    expect(w.jar.get('arl')?.length).toBe(192)
  })

  test('at most once per window, even if Deezer asks again', async () => {
    const w = challenged()
    w.passCheck(); await wait(800)
    w.jar.delete('sec_cpt'); w.submit(); w.passCheck(); await wait(800)
    expect(w.autoClicks).toBe(1)
  })

  // In these the form is back and enabled, so only the request checks stand between the page and a press.
  const formBack = (w: any) => w.buttons.forEach((b: any) => { b.disabled = false })

  test('no press for a failed or non-2xx verify', async () => {
    for (const status of [403, 302, 101]) {
      const w = challenged(); formBack(w)
      w.completed(VERIFY, status); await wait(400)
      expect(w.autoClicks).toBe(0)
    }
  })

  test('no press for a verify seen by another window', async () => {
    const w = challenged(); formBack(w)
    w.completed(VERIFY, 200, 99); await wait(400)
    expect(w.autoClicks).toBe(0)
  })

  test('no press once the login is no longer held (Deezer answered it after all)', async () => {
    const w = challenged(); formBack(w)
    w.completed(AUTH, 200)
    w.completed(VERIFY, 200); await wait(400)
    expect(w.autoClicks).toBe(0)
  })

  test('no press for a verify without a 428 on the login, or a 428 on another call', async () => {
    const w = fakeWindow()
    lp.retryLoginAfterCheck(w.wc)
    w.pws[0].value = 'x'
    w.completed(VERIFY, 200)
    w.completed('https://www.deezer.com/ajax/gw-light.php?method=deezer.getUserData', 428)
    w.completed(VERIFY, 200); await wait(400)
    expect(w.autoClicks).toBe(0)
  })

  test('the unhook removes the listener, and main.ts wires it to the window and unhooks in cleanup', () => {
    const w = fakeWindow()
    const stop = lp.retryLoginAfterCheck(w.wc)
    expect(w.hooked()).toBe(true)
    stop()
    expect(w.hooked()).toBe(false)
    expect(mainSrc.includes('const stopCheckWatch = retryLoginAfterCheck(loginWindow.webContents)')).toBe(true)
    expect(/const cleanup = \(\) => \{\s*stopCheckWatch\(\)/.test(mainSrc)).toBe(true)
  })

  test('the unhook still works once the window is destroyed, and a second call does nothing', () => {
    const w = fakeWindow()
    const stop = lp.retryLoginAfterCheck(w.wc)
    // Electron: a destroyed WebContents throws on use, and 'closed' runs the cleanup after that.
    const webRequest = w.wc.session.webRequest
    Object.defineProperty(w.wc, 'session', { get() { throw new Error('Object has been destroyed') } })
    Object.defineProperty(w.wc, 'id', { get() { throw new Error('Object has been destroyed') } })
    expect(() => stop()).not.toThrow()
    expect(w.hooked()).toBe(false)
    webRequest.onCompleted = () => { throw new Error('called twice') }
    expect(() => stop()).not.toThrow()
  })
})

describe('#218 the press fails safe', () => {
  const noPress = async (w: any) => { w.passCheck?.(); await wait(800); expect(w.autoClicks).toBe(0); expect(w.submits).toBe(1) }

  test('cancels if the user types after the challenge started', async () => {
    const w = challenged(); w.type('hunter3'); await noPress(w)
  })
  test('cancels if the password value changed without an input event', async () => {
    const w = challenged(); w.pws[0].value = 'hunter'; await noPress(w)
  })
  test('cancels if the page navigated', async () => {
    const w = challenged(); w.location.pathname = '/en/login'; await noPress(w)
  })
  test('cancels if another submit happened (the user pressed Log in themselves)', async () => {
    const w = challenged()
    w.passCheck(); w.fire('submit')
    await wait(800)
    expect(w.autoClicks).toBe(0)
  })
  test('does nothing on a page that is not the Deezer login page', async () => {
    await noPress(challenged({ path: '/register' }))
  })
  test('does nothing with two visible password fields', async () => {
    await noPress(challenged({ passwords: 2 }))
  })
  test('does nothing if a second password field appears during the check (a different form)', async () => {
    const w = challenged()
    w.pws.push({ value: 'new', form: w.pws[0].form, getClientRects: () => [{}] })
    await noPress(w)
  })
  test('does nothing when the form has two submit buttons', async () => {
    await noPress(challenged({ buttons: 2 }))
  })
  test('does nothing on an empty password field', async () => {
    const w = fakeWindow(); lp.retryLoginAfterCheck(w.wc); w.submit(); await noPress(w)
  })
  test('a throwing getter still stops the timer', async () => {
    const w = challenged()
    let reads = 0
    Object.defineProperty(w.pws[0], 'value', { get: () => { reads++; throw new Error('boom') } })
    w.passCheck(); await wait(800)
    expect(reads).toBe(1)
  })
  test('the scripts never hand the password value back', () => {
    for (const code of [lp.ARM_LOGIN_RETRY, lp.PRESS_LOGIN_RETRY]) {
      expect(typeof code).toBe('string')
      expect(/console|postMessage|fetch|XMLHttpRequest|sendBeacon|ipc/i.test(code)).toBe(false)
    }
  })
})

/** The real handler's session set-up, sliced from main.ts and run against a fake session. */
async function openHandlerPrelude(jar: Map<string, string>) {
  const start = mainSrc.indexOf("ipcMain.handle('deezer:openLoginWindow'")
  const from = mainSrc.indexOf('const loginSession', start)
  const to = mainSrc.indexOf('return new Promise', from)
  const body = new Bun.Transpiler({ loader: 'ts' }).transformSync(mainSrc.slice(from, to))
  const s = { clearStorageData: async (o?: { storages?: string[] }) => { if (!o?.storages || o.storages.includes('cookies')) jar.clear() } }
  await new Function('session', 'DEEZER_LOGIN_PARTITION', `return (async () => { ${body} })()`)({ fromPartition: () => s }, 'deezer-login')
}

describe('login session isolation (kept from base)', () => {
  test('opening the window starts with no cookies from an earlier, unfinished attempt', async () => {
    const jar = new Map([['sec_cpt', 'passed'], ['sid', 'someone-else'], ['arl', 'a'.repeat(192)]])
    await openHandlerPrelude(jar)
    expect(jar.size).toBe(0)
  })
  test('in memory only, and a captured login still wipes the session', () => {
    expect(lp.DEEZER_LOGIN_PARTITION.startsWith('persist:')).toBe(false)
    const handler = mainSrc.slice(mainSrc.indexOf("ipcMain.handle('deezer:openLoginWindow'"), mainSrc.indexOf("ipcMain.handle('deezer:closeLoginWindow'"))
    expect(handler.includes('clearLoginSession(loginSession)')).toBe(true)
  })
})

/** LoginModal's handleBrowserLogin, sliced from the .vue file and run with fake refs, store and Electron bridge. */
async function browserLogin(loginOk: boolean) {
  const from = modalSrc.indexOf('async function handleBrowserLogin()')
  const to = modalSrc.indexOf('function handleBackFromCaptcha', from)
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(modalSrc.slice(from, to) + '\nexport { handleBrowserLogin }')
    .replace(/export\s*\{[^}]*\};?/, 'return handleBrowserLogin')
  const ref = (value: any) => ({ value })
  const email = ref('me@example.com'), password = ref('plaintext-pw')
  const win = { electronAPI: { deezerLogin: { openLoginWindow: async () => ({ success: true, arl: 'a'.repeat(192) }) } } }
  const authStore = { login: async () => loginOk, clearCaptcha: () => {}, error: '' }
  const fn = new Function('window', 'authStore', 'email', 'password', 'isBrowserLoginLoading', 'showNotification', 't', 'emit', 'setTimeout', js)(
    win, authStore, email, password, ref(false), () => {}, (k: string) => k, () => {}, () => {})
  await fn()
  return { email: email.value, password: password.value }
}

describe('LoginModal forgets the typed credentials after a browser login', () => {
  test('email and password are cleared once the captured ARL signs in', async () => {
    expect(await browserLogin(true)).toEqual({ email: '', password: '' })
  })
  test('they stay if the sign-in failed, so the user can retry', async () => {
    expect(await browserLogin(false)).toEqual({ email: 'me@example.com', password: 'plaintext-pw' })
  })
})
