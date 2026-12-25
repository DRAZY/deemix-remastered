import { afterEach, expect, mock, test } from 'bun:test'
import https from 'https'
import { EventEmitter } from 'events'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Stands in for https.get while a test sets it; other test files keep the real one.
const realGet = https.get
let fakeGet: ((...args: any[]) => any) | null = null
const get = (...args: any[]) => (fakeGet ?? (realGet as any))(...args)
mock.module('https', () => ({ ...https, get, default: { ...https, get } }))
afterEach(() => { fakeGet = null })

/** Ask the app for favorite tracks while Deezer gives these answers, one per page. */
async function favoriteTracks(...pages: object[]) {
  const { DeemixServer } = await import('../electron/server')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  fakeGet = (_url, opts, cb) => {
    const res = new EventEmitter()
    queueMicrotask(() => { (cb ?? opts)(res); res.emit('data', JSON.stringify(pages.shift())); res.emit('end') })
    return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} })
  }
  const auth = deezerAuth as any
  const { isLoggedIn, getSession } = auth
  auth.isLoggedIn = () => true
  auth.getSession = () => ({ user: { id: 1 } })
  const sent = { status: 200, body: {} as any }
  const server = Object.assign(Object.create(DeemixServer.prototype), {
    sendJSON: (_res: any, body: any, status = 200) => { sent.status = status; sent.body = body }
  })
  try {
    await server.handleGetUserFavorites(new URL('http://localhost/api/user/favorites?type=tracks'), {})
  } finally {
    auth.isLoggedIn = isLoggedIn
    auth.getSession = getSession
  }
  return sent
}

test('every page of favorites is returned', async () => {
  const sent = await favoriteTracks({ data: [{ id: 1 }], next: 'https://api.deezer.com/user/1/tracks?index=1' }, { data: [{ id: 2 }] })
  expect(sent).toEqual({ status: 200, body: { tracks: [{ id: 1 }, { id: 2 }] } })
})

test('an account with no favorites is an empty list, not an error', async () => {
  expect(await favoriteTracks({ data: [], total: 0 })).toEqual({ status: 200, body: { tracks: [] } })
})

// The import removes saved favorites missing from the answer, so an error must never look like an empty list.
test('a private profile is an error, not an empty list', async () => {
  const sent = await favoriteTracks({ error: { type: 'OAuthException', message: 'An active access token must be used', code: 300 } })
  expect(sent.status).toBe(500)
  expect(sent.body.tracks).toBeUndefined()
})

test('an error on a later page does not return half the list', async () => {
  const sent = await favoriteTracks({ data: [{ id: 1 }], next: 'https://api.deezer.com/user/1/tracks?index=1' }, { error: { message: 'no data', code: 800 } })
  expect(sent.status).toBe(500)
})

test('a rate limit is retried', async () => {
  const sent = await favoriteTracks({ error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }, { data: [{ id: 1 }] })
  expect(sent).toEqual({ status: 200, body: { tracks: [{ id: 1 }] } })
})
