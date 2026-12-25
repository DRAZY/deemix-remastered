import { randomBytes, timingSafeEqual } from 'crypto'

/**
 * Keeps the local API private to the app's own window (GHSA-2qx4-j9jx-6rm6, reported by @radialmonster).
 *
 * Binding to 127.0.0.1 keeps other machines out, but not web pages: any site open in the user's browser can send
 * requests to 127.0.0.1 too. The Origin header cannot tell them apart, because the packaged app (file://) and a
 * sandboxed iframe on any website both send "null".
 *
 * So the server makes a random token at each launch, and the main process adds it to requests from the app window's
 * top frame (main.ts, webRequest.onBeforeSendHeaders). The renderer never sees it, and no fetch call changes.
 */

export const API_TOKEN_HEADER = 'X-Deemix-Token'

export function createApiToken(): string {
  return randomBytes(32).toString('hex')
}

/** The Spotify help page and its screenshots: static, and opened in the user's real browser, which has no token. */
export function isPublicPath(method: string | undefined, path: string): boolean {
  return (method === 'GET' || method === 'HEAD') && (path === '/info-spotify' || path.startsWith('/res/'))
}

/** DNS rebinding: a website whose name resolves to 127.0.0.1 still sends its own name in Host. */
export function isLocalHostHeader(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

export function isValidToken(received: string | string[] | undefined, expected: string): boolean {
  if (typeof received !== 'string' || !expected) return false
  const a = Buffer.from(received)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Whether an outgoing request is addressed to our server, so the token never goes to another local port. */
export function isApiUrl(url: string, port: number): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && isLocalHostHeader(u.host, port)
  } catch {
    return false
  }
}
