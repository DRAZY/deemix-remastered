import { afterEach, expect, mock, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// When a track is unavailable and an alternate release is used, its position is restored from the requested album
// but its track total came from the alternate's album: position 7 with a one-track single's total gave "7/1".
const restores: (() => void)[] = []
afterEach(() => { while (restores.length) restores.pop()!() })
const swap = (o: any, k: string, v: any) => { const old = o[k]; o[k] = v; restores.push(() => { o[k] = old }) }

test('a substituted track takes its totals from the requested album, not the alternate', async () => {
  const { downloader } = await import('../electron/services/downloader')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const d = downloader as any
  d.downloadQueue.length = 0
  d._isPaused = false
  d.currentDownloads = 0
  const noop = () => {}
  d.on('error', noop)
  restores.push(() => d.off('error', noop))
  swap(deezerAuth as any, 'getTrackInfo', async (id: any) => String(id) === '700'
    ? { SNG_ID: '700', SNG_TITLE: 'Song', ART_NAME: 'A', ALB_ID: 'REQ', ALB_TITLE: 'The Album', TRACK_NUMBER: 7, DISK_NUMBER: 1, ISRC: 'X1' }
    : { SNG_ID: '701', SNG_TITLE: 'Song', ART_NAME: 'A', ALB_ID: 'ALT', ALB_TITLE: 'Song (Single)', TRACK_NUMBER: 1, DISK_NUMBER: 1, ISRC: 'X1' })
  swap(deezerAuth as any, 'getTrackUrl', async () => ({ url: 'https://example.invalid/x', format: 'MP3_320', resolvedTrackId: 701 }))
  const asked: string[] = []
  swap(deezerAuth as any, 'getAlbumInfo', async (id: any) => { asked.push(String(id)); throw new Error('stop here') })
  swap(d, 'getPublicJson', async () => { throw new Error('offline') })
  // The stream fails at once, so the download ends without touching the network
  swap(d, 'downloadFromUrl', async () => { throw new Error('no network in test') })
  const id = await d.download({ trackId: 700, outputPath: mkdtempSync(join(tmpdir(), 'sub-')), quality: 'MP3_320' })
  for (let i = 0; i < 200 && asked.length === 0; i++) await new Promise(r => setTimeout(r, 5))
  expect(asked[0]).toBe('REQ')
  // Let the download finish before restoring stubs, so nothing outlives this test
  for (let i = 0; i < 400 && !['error', 'completed'].includes(d.activeDownloads.get(id)?.status); i++) await new Promise(r => setTimeout(r, 5))
  for (let i = 0; i < 200 && d.currentDownloads > 0; i++) await new Promise(r => setTimeout(r, 5))
})
