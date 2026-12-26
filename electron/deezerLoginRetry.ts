/**
 * Deezer can hold a login up for its "are you human" check: the login request is answered with 428, the page runs a
 * timed check, and when that has passed it shows the login form again without sending the login. The check itself is
 * left alone; once it has passed, `retry` presses the page's own login button again. One retry per window.
 */
export function finishLoginAfterCheck(s: Electron.Session, retry: () => void): () => void {
  let heldUp = false
  let retried = false
  s.webRequest.onCompleted({ urls: ['https://*.deezer.com/*'] }, ({ url, statusCode }) => {
    const u = new URL(url)
    if (u.searchParams.get('method') === 'deezer_userAuth') {
      heldUp = statusCode === 428
    } else if (heldUp && !retried && u.pathname === '/_sec/cp_challenge/verify' && statusCode === 200) {
      heldUp = false
      retried = true
      retry()
    }
  })
  return () => s.webRequest.onCompleted(null)
}

/**
 * Runs in Deezer's page: waits up to 10 s for the check's overlay to close, then clicks the login button of the form
 * that still holds a password. The password is neither read out nor stored. Resolves to whether it clicked.
 */
export const PRESS_LOGIN_AGAIN = `new Promise((done) => {
  const started = Date.now()
  const timer = setInterval(() => {
    const checking = [...document.querySelectorAll('iframe')].some((f) => f.src.includes('/pages/akamai') && f.getBoundingClientRect().width > 0)
    const password = [...document.querySelectorAll('form input[name="password"], form input[type="password"]')].find((i) => i.value)
    const button = password && password.form.querySelector('button[type="submit"]')
    const ready = !checking && button && !button.disabled
    if (!ready && Date.now() - started < 10000) return
    clearInterval(timer)
    if (ready) button.click()
    done(!!ready)
  }, 300)
})`
