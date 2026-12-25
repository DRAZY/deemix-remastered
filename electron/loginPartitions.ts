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
