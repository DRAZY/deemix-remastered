import { expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Both paths below used a name that did not exist, which only shows up when the
// rare case actually happens.

test('a playlist Spotify sends without its songs gets the real explanation', async () => {
  const { DeemixServer } = await import('../electron/server')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const { spotifyAPI, SpotifyContentsUnavailableError } = await import('../electron/services/spotifyAPI')
  const sent: any[] = []
  const self = Object.assign(Object.create(DeemixServer.prototype), {
    conversionProgress: new Map(),
    parseBody: async () => ({ type: 'playlist', id: 'abc' }),
    sendJSON: (_res: any, body: any, status = 200) => void sent.push({ body, status })
  })
  const auth = deezerAuth as any
  const api = spotifyAPI as any
  auth.isLoggedIn = () => true
  api.hasCredentials = () => true
  api.getPlaylist = async () => { throw Object.assign(Object.create(SpotifyContentsUnavailableError.prototype), { message: 'x' }) }
  try {
    await self.handleSpotifyConvert({}, {})
  } finally {
    delete auth.isLoggedIn
    delete api.hasCredentials
    delete api.getPlaylist
  }
  expect(sent).toHaveLength(1)
  expect(sent[0].status).toBe(422)
  expect(sent[0].body.error).toContain('not the songs in it')
})

test('a request during startup login waits for it instead of failing', async () => {
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const self = Object.assign(Object.create(Object.getPrototypeOf(deezerAuth)), {
    apiToken: '', cookies: new Map([['arl', 'x']]), gwGuestBootstrap: null
  })
  setTimeout(() => { self.apiToken = 'ready' }, 50)
  await self.ensureGwSession()
  expect(self.apiToken).toBe('ready')
  expect(self.gwGuestBootstrap).toBeNull()
})
