import { expect, mock, spyOn, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Names and error text from outside the app can carry line breaks; a log line must show them escaped, never as a
// forged second line.
test('a playlist name with a line break is logged on one line when its playlist file is registered', async () => {
  const { downloader } = await import('../electron/services/downloader')
  const log = spyOn(console, 'log').mockImplementation(() => {})
  try {
    ;(downloader as any).registerPlaylistForM3U('t1', 'Mix\n[Server] forged line', tmpdir(), 2)
    const line = log.mock.calls.map(c => String(c[0])).find(l => l.includes('Registered M3U tracker'))
    expect(line).toBeDefined()
    expect(line).not.toContain('\n')
    expect(line).toContain('Mix\\n[Server] forged line')
  } finally {
    log.mockRestore()
    ;(downloader as any).playlistM3UTracker.delete('t1')
  }
})

test('a discography error with a line break is logged on one line', async () => {
  const { DeemixServer } = await import('../electron/server')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const self: any = Object.assign(Object.create(DeemixServer.prototype), { sendJSON() {}, discographyResponseCache: new Map() })
  const real = (deezerAuth as any).getArtistDiscography
  const realLoggedIn = (deezerAuth as any).isLoggedIn
  ;(deezerAuth as any).isLoggedIn = () => true
  ;(deezerAuth as any).getArtistDiscography = async () => { throw new Error('refused\n[Server] forged line') }
  const err = spyOn(console, 'error').mockImplementation(() => {})
  try {
    await self.handleGetArtistDiscography(new URL('http://x/api/artist/discography?id=987654321'), {})
    const line = err.mock.calls.find(c => String(c[0]).includes('Discography fetch error'))
    expect(line).toBeDefined()
    expect(String(line![1])).not.toContain('\n')
  } finally {
    err.mockRestore()
    ;(deezerAuth as any).getArtistDiscography = real
    ;(deezerAuth as any).isLoggedIn = realLoggedIn
  }
})
