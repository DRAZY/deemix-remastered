import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { request } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
import { API_TOKEN_HEADER, isApiUrl, isLocalHostHeader, isPublicPath, isValidToken } from '../electron/apiGuard'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', getAppPath: () => process.cwd(), isPackaged: false, on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// GHSA-2qx4-j9jx-6rm6 (@radialmonster): any web page could drive the local API, and read replies via Origin "null".
describe('apiGuard helpers', () => {
  test('only the exact token passes', () => {
    expect(isValidToken('abc', 'abc')).toBe(true)
    expect(isValidToken('abd', 'abc')).toBe(false)
    expect(isValidToken('ab', 'abc')).toBe(false)
    expect(isValidToken(undefined, 'abc')).toBe(false)
    expect(isValidToken(['abc'], 'abc')).toBe(false)
    expect(isValidToken('', '')).toBe(false)
  })
  test('Host must name our own port on loopback', () => {
    expect(isLocalHostHeader('127.0.0.1:6595', 6595)).toBe(true)
    expect(isLocalHostHeader('localhost:6595', 6595)).toBe(true)
    expect(isLocalHostHeader('evil.example:6595', 6595)).toBe(false)
    expect(isLocalHostHeader('127.0.0.1:6596', 6595)).toBe(false)
    expect(isLocalHostHeader(undefined, 6595)).toBe(false)
  })
  test('the token is only added to our own server', () => {
    expect(isApiUrl('http://127.0.0.1:6595/api/queue', 6595)).toBe(true)
    expect(isApiUrl('http://localhost:5173/src/main.ts', 6595)).toBe(false)
    expect(isApiUrl('https://127.0.0.1:6595/api/queue', 6595)).toBe(false)
    expect(isApiUrl('not a url', 6595)).toBe(false)
  })
  test('only the Spotify help page and its images are public, and only for reading', () => {
    expect(isPublicPath('GET', '/info-spotify')).toBe(true)
    expect(isPublicPath('GET', '/res/InfoSpotifyFeatures/CreateApp.png')).toBe(true)
    expect(isPublicPath('POST', '/info-spotify')).toBe(false)
    expect(isPublicPath('GET', '/api/settings')).toBe(false)
  })
})

describe('the running server', () => {
  let server: any
  let port = 0

  const send = (path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<{ status: number; body: string; headers: Record<string, any> }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: { Host: `127.0.0.1:${port}`, ...opts.headers } }, (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }))
      })
      req.on('error', reject)
      if (opts.body) req.write(opts.body)
      req.end()
    })
  const token = () => ({ [API_TOKEN_HEADER]: server.getApiToken() })

  beforeAll(async () => {
    const { DeemixServer } = await import('../electron/server')
    server = new DeemixServer('127.0.0.1', 30000 + Math.floor(Math.random() * 20000))
    await server.start()
    port = server.getPort()
  })
  afterAll(() => server?.stop())

  test("the reporter's proof of concept no longer works: the queue is not paused and settings are not readable", async () => {
    const { downloader } = await import('../electron/services/downloader')
    const pause = await send('/api/queue/pause', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain' } })
    expect(pause.status).toBe(403)
    expect(downloader.getQueueStatus().isPaused).toBe(false)
    const settings = await send('/api/settings', { headers: { Origin: 'null' } })
    expect(settings.status).toBe(403)
    expect(settings.body).not.toContain('downloadPath')
  })
  test('a wrong token is refused', async () => {
    expect((await send('/api/queue', { headers: { [API_TOKEN_HEADER]: 'x'.repeat(64) } })).status).toBe(403)
  })
  test('DNS rebinding is refused even with the token', async () => {
    expect((await send('/api/queue', { headers: { ...token(), Host: `evil.example:${port}` } })).status).toBe(403)
  })
  test("the app window's requests, which carry the token, still work", async () => {
    const r = await send('/api/queue', { headers: token() })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body)).toHaveProperty('queue')
  })
  test('the Spotify help page still opens in a normal browser', async () => {
    const r = await send('/info-spotify')
    expect(r.status).toBe(200)
    expect(r.body).toContain('<img')
  })
  test('a preflight gets no data and changes nothing', async () => {
    const r = await send('/api/queue/pause', { method: 'OPTIONS', headers: { Origin: 'null' } })
    expect(r.status).toBe(200)
    expect(r.body).toBe('')
  })
})
