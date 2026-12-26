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

/** Cookies of Deezer's "are you human" check (Akamai). They say nothing about the account. */
const SECURITY_CHECK_COOKIE = /^(_abck|ak_bmsc|bm_\w+|sec_cpt)$/

/**
 * Forget the login held by the Deezer window but keep a passed security check until the app closes. The check ends
 * back on Deezer's login page, so clearing it too made people who reopened the window start over.
 */
export async function forgetDeezerLogin(s: Electron.Session): Promise<void> {
  try {
    await s.clearStorageData({ storages: ['filesystem', 'indexdb', 'localstorage', 'websql', 'serviceworkers', 'cachestorage'] })
    for (const c of await s.cookies.get({})) {
      if (SECURITY_CHECK_COOKIE.test(c.name)) continue
      await s.cookies.remove(`https://${(c.domain ?? '').replace(/^\./, '')}${c.path ?? '/'}`, c.name)
    }
  } catch {
    await s.clearStorageData()
  }
}

/** A line of text across the top of a login page, which is not ours to edit. Clicks go through it. */
export function bannerCss(text: string): string {
  const safe = text.replace(/["\\]/g, '').replace(/\s/g, ' ')
  return `html::before { content: "${safe}"; position: fixed; z-index: 2147483647; top: 0; left: 0; right: 0; padding: 6px 12px;
    background: #fff3c4; color: #222; font: 13px/1.35 sans-serif; text-align: center; pointer-events: none; }`
}
