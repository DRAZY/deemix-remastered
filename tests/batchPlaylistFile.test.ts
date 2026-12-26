import { afterEach, describe, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// #213: a Spotify playlist converted in the Link Analyzer was downloaded as a batch, and batches never registered
// the playlist file, so "Create playlist file" did nothing for it.

const restores: (() => void)[] = []
afterEach(() => { while (restores.length) restores.pop()!() })

async function runBatch(handler: 'handleDownloadBatch' | 'handleQobuzDownloadBatch' | 'handleMixedBatchDownload', body: any, createPlaylistFile = true) {
  const { DeemixServer } = await import('../electron/server')
  const { downloader } = await import('../electron/services/downloader')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const { qobuzAuth } = await import('../electron/services/qobuzAuth')
  const d = downloader as any
  const registered: any[] = []
  const queued: any[] = []
  const swap = (obj: any, key: string, value: any) => { const old = obj[key]; obj[key] = value; restores.push(() => { obj[key] = old }) }
  swap(d, 'registerPlaylistForM3U', (...args: any[]) => registered.push(args))
  swap(d, 'download', async (opts: any) => { queued.push(opts); return `id${queued.length}` })
  swap(deezerAuth as any, 'isLoggedIn', () => true)
  swap(qobuzAuth as any, 'isLoggedIn', () => true)
  const sent = { status: 200, body: {} as any }
  const server = Object.assign(Object.create(DeemixServer.prototype), {
    settings: { downloadPath: join(tmpdir(), 'deemix-batch'), createPlaylistFile, m3uNameTemplate: '%playlist%', tags: {}, albumCovers: {} },
    parseBody: async () => body,
    sendJSON: (_res: any, b: any, status = 200) => { sent.status = status; sent.body = b }
  })
  await server[handler]({}, {})
  return { sent, registered, queued }
}

describe('playlist file for batch downloads (#213)', () => {
  test('a named Deezer batch registers one playlist file and tags every track with it', async () => {
    const { sent, registered, queued } = await runBatch('handleDownloadBatch', { trackIds: [1, 2, 3], playlistName: 'Road Trip' })
    expect(sent.status).toBe(200)
    expect(registered.length).toBe(1)
    expect(registered[0].slice(1, 5)).toEqual(['Road Trip', join(tmpdir(), 'deemix-batch'), 3, '%playlist%'])
    const tracker = registered[0][0]
    expect(queued.map(o => o._m3uTrackerId)).toEqual([tracker, tracker, tracker])
  })

  test('a Qobuz batch gets one too', async () => {
    const { registered, queued } = await runBatch('handleQobuzDownloadBatch', { trackIds: [7, 8], playlistName: 'Road Trip' })
    expect(registered.length).toBe(1)
    expect(queued.every(o => o._m3uTrackerId === registered[0][0])).toBe(true)
  })

  test('a mixed Deezer and Qobuz batch gets one file for all of it', async () => {
    const { registered, queued } = await runBatch('handleMixedBatchDownload', { tracks: [{ id: 1, service: 'deezer' }, { id: 2, service: 'qobuz' }], playlistName: 'Road Trip' })
    expect(registered.length).toBe(1)
    expect(registered[0][3]).toBe(2)
    expect(queued.every(o => o._m3uTrackerId === registered[0][0])).toBe(true)
  })

  test('no playlist file when the setting is off', async () => {
    const { registered, queued } = await runBatch('handleDownloadBatch', { trackIds: [1, 2], playlistName: 'Road Trip' }, false)
    expect(registered.length).toBe(0)
    expect(queued.every(o => o._m3uTrackerId === undefined)).toBe(true)
  })

  test('no playlist file for a batch without a playlist name', async () => {
    const { registered } = await runBatch('handleDownloadBatch', { trackIds: [1, 2] })
    expect(registered.length).toBe(0)
  })
})
