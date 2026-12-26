// Hostname-based URL matching. Replaces fragile `url.includes('deezer.com')`
// substring checks (which also match hostile URLs like `evil.tld/?x=deezer.com`)
// with a real host parse. Falls back to prepending `https://` so scheme-less
// pastes ("open.spotify.com/track/...") still match, preserving prior behavior.

/** True iff the URL's host is exactly one of `hosts` or a subdomain of one. */
export function urlHasHost(url: string, hosts: string[]): boolean {
  let host: string
  try {
    host = new URL(url).hostname
  } catch {
    try { host = new URL('https://' + url).hostname } catch { return false }
  }
  host = host.toLowerCase().replace(/\.$/, '') // strip FQDN trailing dot
  return hosts.some(h => host === h || host.endsWith('.' + h))
}

/**
 * Test free-form text for a URL whose host matches — for paste/search detection
 * where a "Share" payload often wraps the link in descriptive words
 * ("Listen to X on Deezer: https://link.deezer.com/s/abc"). Tries the whole
 * string first, then the first http(s) URL found inside it. Preserves the old
 * substring-style detection while still matching by real hostname.
 */
export function textContainsHostUrl(text: string, hosts: string[]): boolean {
  if (urlHasHost(text, hosts)) return true
  const m = text.match(/https?:\/\/[^\s]+/i)
  return !!m && urlHasHost(m[0], hosts)
}

/** A Deezer web/share URL (deezer.com and subdomains, or deezer.page.link). */
export function isDeezerUrl(url: string): boolean {
  return urlHasHost(url, ['deezer.com', 'deezer.page.link'])
}

/** A Spotify URL (spotify.com and subdomains, spotify.link, or the spotify: URI). */
export function isSpotifyUrl(url: string): boolean {
  return url.startsWith('spotify:') || urlHasHost(url, ['spotify.com', 'spotify.link'])
}

/** A Qobuz URL (qobuz.com and subdomains: open./play./www.). */
export function isQobuzUrl(url: string): boolean {
  return urlHasHost(url, ['qobuz.com'])
}

/** A YouTube Music URL (music.youtube.com, or playlist/watch/album links on youtube.com / youtu.be). */
export function isYouTubeMusicUrl(url: string): boolean {
  if (urlHasHost(url, ['music.youtube.com'])) return true
  if (!urlHasHost(url, ['youtube.com', 'youtu.be'])) return false

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    try { parsed = new URL('https://' + url) } catch { return false }
  }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  if (host === 'youtu.be' || host.endsWith('.youtu.be')) {
    return /^\/[a-zA-Z0-9_-]{6,}/.test(parsed.pathname)
  }
  const path = parsed.pathname
  if (path.startsWith('/playlist') && parsed.searchParams.has('list')) return true
  if (path.startsWith('/watch') && (parsed.searchParams.has('v') || parsed.searchParams.has('list'))) return true
  if (/^\/browse\/(MPREb_|VL)/i.test(path)) return true
  return false
}

