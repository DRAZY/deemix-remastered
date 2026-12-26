import { afterEach, describe, expect, mock, test } from 'bun:test'
import https from 'https'
import { EventEmitter } from 'events'
import { tmpdir } from 'os'
import { join } from 'path'
import { collectDeezerPages } from '../electron/services/deezerPages'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// #205: a Deezer error partway through a long playlist or album read as the end of the list, so a 250-track
// playlist could queue 100 tracks and report success.
const realGet = https.get
let fakeGet: ((...args: any[]) => any) | null = null
const get = (...args: any[]) => (fakeGet ?? (realGet as any))(...args)
mock.module('https', () => ({ ...https, get, default: { ...https, get } }))
afterEach(() => { fakeGet = null })

const quota = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }
const busy = { error: { type: 'Exception', message: 'Service temporarily unavailable', code: 700 } }
const tracks = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i }))

/** Ask the app for a playlist while Deezer gives these answers in turn (always HTTP 200, as Deezer does). */
async function getPlaylist(...answers: object[]) {
  const { DeemixServer } = await import('../electron/server')
  const urls: string[] = []
  fakeGet = (url, opts, cb) => {
    urls.push(String(url))
    const res = new EventEmitter()
    queueMicrotask(() => { (cb ?? opts)(res); res.emit('data', JSON.stringify(answers.shift())); res.emit('end') })
    return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} })
  }
  const sent = { status: 200, body: {} as any }
  const server = Object.assign(Object.create(DeemixServer.prototype), {
    sendJSON: (_res: any, body: any, status = 200) => { sent.status = status; sent.body = body }
  })
  await server.handleGetPlaylist(new URL('http://localhost/api/playlist?id=123'), {})
  return { ...sent, urls }
}

describe('long playlists (#205)', () => {
  test('a rate limit on a later page is waited out and every track arrives', async () => {
    const sent = await getPlaylist(
      { id: 123, title: 'Big' },
      { data: tracks(1, 100), next: 'more' },
      quota,
      { data: tracks(101, 50) }
    )
    expect(sent.status).toBe(200)
    expect(sent.body.tracks.length).toBe(150)
    expect(sent.urls.filter(u => u.includes('index=100')).length).toBe(2)
  }, 15000)

  test('an error on a later page is reported, never a partial playlist', async () => {
    const sent = await getPlaylist({ id: 123, title: 'Big' }, { data: tracks(1, 100), next: 'more' }, busy)
    expect(sent.status).toBe(500)
    expect(sent.body.tracks).toBeUndefined()
    expect(String(sent.body.error)).toContain('100 loaded')
  })

  test('a playlist Deezer does not have answers as before', async () => {
    const missing = { error: { type: 'DataException', message: 'no data', code: 800 } }
    const sent = await getPlaylist(missing)
    expect(sent).toMatchObject({ status: 200, body: { ...missing, tracks: [] } })
    expect(sent.urls.length).toBe(1)
  })
})

describe('collectDeezerPages', () => {
  const pages = (...answers: any[]) => async () => answers.shift()

  test('follows next until the last page', async () => {
    expect(await collectDeezerPages(pages({ data: [1, 2], next: 'x' }, { data: [3] }))).toEqual([1, 2, 3])
  })

  test('an empty first page is an empty list', async () => {
    expect(await collectDeezerPages(pages({ data: [] }))).toEqual([])
  })

  test('an error page throws with the count loaded so far', async () => {
    await expect(collectDeezerPages(pages({ data: [1, 2], next: 'x' }, busy), { label: 'album' })).rejects.toThrow('album list (2 loaded)')
  })

  test('an unreadable page throws', async () => {
    await expect(collectDeezerPages(pages({ data: [1], next: 'x' }, null))).rejects.toThrow('unreadable')
    await expect(collectDeezerPages(pages({ data: 'oops' }))).rejects.toThrow('unreadable')
  })

  test('asks for each page at the right index and stops at the limit', async () => {
    const asked: number[] = []
    const all = await collectDeezerPages(async (i) => { asked.push(i); return { data: [i], next: 'x' } }, { batchSize: 100, maxItems: 300, startIndex: 100 })
    expect(asked).toEqual([100, 200])
    expect(all).toEqual([100, 200])
  })
})
