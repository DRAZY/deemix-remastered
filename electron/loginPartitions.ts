import { join } from 'path'

/**
 * Login windows keep their session in memory only (GHSA-f3j4-g83w-wx4q, reported by @radialmonster). The app stores
 * the token it captures with safeStorage; the old "persist:" partitions left a second, unencrypted copy in
 * Chromium's cookie file, which logging out never cleared. A name without "persist:" is an in-memory session.
 */
export const DEEZER_LOGIN_PARTITION = 'deezer-login'
export const QOBUZ_LOGIN_PARTITION = 'qobuz-login'

/** Folders the persistent partitions of versions up to 2.6.8 left under userData; deleted at startup. */
export function oldLoginPartitionDirs(userData: string): string[] {
  return [DEEZER_LOGIN_PARTITION, QOBUZ_LOGIN_PARTITION].map((name) => join(userData, 'Partitions', name))
}

/** The ARL cookie must come from deezer.com itself, not any domain that merely contains "deezer". */
export function isDeezerCookieDomain(domain = ''): boolean {
  const d = domain.replace(/^\./, '')
  return d === 'deezer.com' || d.endsWith('.deezer.com')
}

/**
 * #218: Deezer can answer the login with 428 and run its security check; once the check passes, its page shows the
 * form again without re-sending the login. This presses Deezer's own Log in button once for the user, in a world the
 * page's scripts can't see, and only if nothing changed since the 428. The password stays in the page: the scripts
 * only test that it is non-empty and unchanged in length. When in doubt they do nothing and the user presses it.
 */
export const LOGIN_RETRY_WORLD = 1218
const VISIBLE = `const visible = (sel, root = document) => [...root.querySelectorAll(sel)].filter((e) => e.getClientRects().length)`

/** Run when the login gets its 428: note the one password field; any typing or submit after that cancels the retry. */
export const ARM_LOGIN_RETRY = `{ ${VISIBLE}
  const pws = visible('input[type=password]')
  const pw = pws.length === 1 && pws[0].value ? pws[0] : null
  window.loginRetry = pw && { pw, len: pw.value.length, href: location.href, spoiled: false }
  if (!window.loginRetryHooked) {
    window.loginRetryHooked = true
    for (const type of ['input', 'submit']) document.addEventListener(type, () => { if (window.loginRetry) window.loginRetry.spoiled = true }, true)
  }
}`

/** Run once the check passed: wait up to 10 s for the one enabled Log in button of that same form, then press it. */
export const PRESS_LOGIN_RETRY = `{ ${VISIBLE}
  const s = window.loginRetry
  let n = 40
  const t = setInterval(() => {
    let stop = true
    try {
      if (!s || s.spoiled || location.href !== s.href || s.pw.value.length !== s.len) return
      const page = /^https:\\/\\/(www|account)\\.deezer\\.com$/.test(location.origin) && /^\\/([a-z]{2}(-[a-z]{2})?\\/)?login\\/?$/i.test(location.pathname)
      const pws = visible('input[type=password]')
      const btns = page && pws.length === 1 && pws[0] === s.pw && s.pw.value && s.pw.form ? visible('button[type=submit], input[type=submit]', s.pw.form) : []
      if (btns.length === 1 && !btns[0].disabled) btns[0].click()
      else stop = --n <= 0
    } catch { /* do nothing */ } finally { if (stop) clearInterval(t) }
  }, 250)
}`

/** Watches the login window's requests: 428 on deezer_userAuth arms, a 2xx verify presses once. Returns the unhook. */
export function retryLoginAfterCheck(wc: Electron.WebContents): () => void {
  let held = false
  let done = false
  // Taken while the window is alive: the unhook runs from 'closed', when the WebContents can no longer be used.
  const webRequest = wc.session.webRequest
  const windowId = wc.id
  const run = (code: string) => wc.executeJavaScriptInIsolatedWorld(LOGIN_RETRY_WORLD, [{ code }]).catch(() => { /* the user can still press it */ })
  webRequest.onCompleted({ urls: ['https://*.deezer.com/*'] }, ({ url, statusCode, webContentsId }) => {
    if (webContentsId !== windowId || done) return
    const u = new URL(url)
    if (u.pathname === '/ajax/gw-light.php' && u.searchParams.get('method') === 'deezer_userAuth') {
      held = statusCode === 428
      if (held) run(ARM_LOGIN_RETRY)
    } else if (held && u.pathname === '/_sec/cp_challenge/verify' && statusCode >= 200 && statusCode < 300) {
      done = true
      console.log('[DeezerLogin] Security check passed, pressing Log in again')
      run(PRESS_LOGIN_RETRY)
    }
  })
  let unhooked = false
  return () => {
    if (unhooked) return
    unhooked = true
    try { webRequest.onCompleted(null) } catch { /* the session is already gone */ }
  }
}
