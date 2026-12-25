import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
let dir = '', d: any, release: () => void, audio: string[], failed: string[], undo: (() => void)[]
const onError = (p: any) => failed.push(p.trackTitle)
function replace(target: any, name: string, value: any) {
  const own = Object.prototype.hasOwnProperty.call(target, name), before = target[name]
  target[name] = value
  undo.push(() => { if (own) target[name] = before; else delete target[name] })
}

// Both services hold back the song's details until release(). Nothing is really fetched.
beforeEach(async () => {
  dir = fs.mkdtempSync(join(tmpdir(), 'deemix-stop-'))
  audio = []; failed = []; undo = []
  const gate = new Promise<void>(resolve => { release = resolve })
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const { qobuzAuth } = await import('../electron/services/qobuzAuth')
  d = (await import('../electron/services/downloader')).downloader
  d.clearAll()
  d.on('error', onError)
  replace(deezerAuth, 'getTrackInfo', async (id: any) => { await gate; return { SNG_ID: String(id), SNG_TITLE: 'Song', ART_NAME: 'A', ALB_TITLE: 'B' } })
  replace(deezerAuth, 'getTrackUrl', async () => ({ url: 'https://example.test/a', format: 'MP3_320' }))
  replace(d, 'downloadFromUrl', async () => { audio.push('deezer'); throw new Error('no audio in this test') })
  replace(qobuzAuth, 'getTrack', async (id: any) => { await gate; return { id, title: 'Song', isrc: null, performer: { name: 'A' }, album: { title: 'B' } } })
  replace(qobuzAuth, 'getFileUrl', async () => { audio.push('qobuz'); throw new Error('no audio in this test') })
})
afterEach(async () => {
  d.clearAll()
  await wait(20)
  d.off('error', onError)
  undo.forEach(f => f())
  fs.rmdirSync(dir) // also proves that no folder or file was left behind
})
const start = (service: string) => d.download({ trackId: 1, service, outputPath: dir, quality: 'MP3_320' })

for (const service of ['deezer', 'qobuz']) {
  for (const how of ['cancelDownload', 'clearAll']) test(`${service}: ${how} stops a song that is still being prepared`, async () => {
    const id = await start(service)
    await wait(10)
    d[how](id)
    release()
    await wait(30)
    expect({ audio, failed, waiting: d.downloadQueue.length }).toEqual({ audio: [], failed: [], waiting: 0 })
  })

  test(`${service}: pause puts it back in the queue and resume starts it again`, async () => {
    const id = await start(service)
    await wait(10)
    d.pauseQueue()
    release()
    await wait(30)
    expect({ audio, failed, status: d.getProgress(id).status, waiting: d.downloadQueue.map((q: any) => q.id) })
      .toEqual({ audio: [], failed: [], status: 'pending', waiting: [id] })
    d.cancelDownload(id)
    expect(d.downloadQueue).toHaveLength(0)
  })

  test(`${service}: a song cancelled while it is being paused stays cancelled`, async () => {
    const id = await start(service)
    await wait(10)
    d.pauseQueue()
    d.cancelDownload(id)
    release()
    await wait(30)
    expect({ audio, failed, error: d.getProgress(id).error, waiting: d.downloadQueue.length }).toEqual({ audio: [], failed: [], error: 'Cancelled', waiting: 0 })
  })
}
