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

const undo: (() => void)[] = []
afterEach(() => { fakeGet = null; undo.splice(0).forEach(f => f()) })
function replace(target: any, key: string, value: any) {
  const own = Object.getOwnPropertyDescriptor(target, key)
  target[key] = value
  undo.push(() => { own ? Object.defineProperty(target, key, own) : delete target[key] })
}

/** Answers every Deezer request with what `reply` returns for its URL. */
function deezer(reply: (url: string) => object) {
  fakeGet = (url, opts, cb) => {
    const res = new EventEmitter()
    queueMicrotask(() => { (cb ?? opts)(res); res.emit('data', JSON.stringify(reply(String(url)))); res.emit('end') })
    return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} })
  }
}

const noData = { error: { type: 'DataException', message: 'no data', code: 800 } }
const quota = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }

/** A 150-track album or playlist. `second` answers for its second page. */
const twoPages = (second: () => object) => (url: string) => {
  if (!url.includes('/tracks')) return { id: 5, title: 'Big', nb_tracks: 150, artist: { name: 'A' }, creator: { name: 'C' } }
  if (/index=(?!0)/.test(url)) return second()
  return { data: Array.from({ length: 100 }, (_, i) => ({ id: i + 1 })), next: 'https://api.deezer.com/x/5/tracks?limit=100&index=100' }
}
const lastPage = { data: Array.from({ length: 50 }, (_, i) => ({ id: i + 101 })) }

async function setup() {
  const { DeemixServer } = await import('../electron/server')
  const { deezerAuth } = await import('../electron/services/deezerAuth')
  const { downloader } = await import('../electron/services/downloader')
  const queued: number[] = []
  replace(deezerAuth, 'isLoggedIn', () => true)
  replace(deezerAuth, 'hydrateAlbumTrackCounts', async () => {})
  replace(downloader, 'download', async (o: any) => { queued.push(o.trackId); return `dl_${o.trackId}` })
  const sent = { status: 0, body: {} as any }
  const server: any = Object.assign(Object.create(DeemixServer.prototype), {
    settings: { downloadPath: join(tmpdir(), 'deemix-test') },
    deezerGenreBrowseCache: new Map(),
    parseBody: async () => ({ albumId: 5, playlistId: 5 }),
    sendJSON: (_res: any, body: any, status = 200) => { sent.status = status; sent.body = body }
  })
  return { server, sent, queued }
}

for (const [name, handler] of [['album', 'handleDownloadAlbum'], ['playlist', 'handleDownloadPlaylist']]) {
  test(`${name} download: an error on a later page queues nothing instead of half the tracks`, async () => {
    const { server, sent, queued } = await setup()
    deezer(twoPages(() => noData))
    await server[handler]({}, {})
    expect(sent.status).toBe(500)
    expect(queued.length).toBe(0)
  })

  test(`${name} download: a rate limit on a later page is retried and every track is queued`, async () => {
    const { server, sent, queued } = await setup()
    let calls = 0
    deezer(twoPages(() => calls++ ? lastPage : quota))
    await server[handler]({}, {})
    expect(sent.status).toBe(200)
    expect(queued.length).toBe(150)
  })
}

test('album, playlist and artist pages report the error instead of showing part of the list', async () => {
  const { server, sent } = await setup()
  const url = new URL('http://localhost/?id=5')
  for (const handler of ['handleGetAlbum', 'handleGetPlaylist']) {
    deezer(twoPages(() => noData))
    await server[handler](url, {})
    expect(sent.status).toBe(500)
    deezer(twoPages(() => lastPage))
    await server[handler](url, {})
    expect(sent.body.tracks.length).toBe(150)
  }
  deezer(u => u.includes('/albums') ? noData : { id: 5, name: 'A', data: [] })
  await server.handleGetArtist(url, {})
  expect(sent.status).toBe(500)
})

test('an album Deezer will not show still answers with its own error', async () => {
  const { server, sent } = await setup()
  deezer(() => noData)
  await server.handleGetAlbum(new URL('http://localhost/?id=5'), {})
  expect(sent).toEqual({ status: 200, body: { ...noData, tracks: [] } })
})

test('a genre page that failed is not remembered', async () => {
  const { server, sent } = await setup()
  const url = new URL('http://localhost/?id=113')
  deezer(() => noData)
  await server.handleDeezerGenreBrowse(url, {})
  expect(sent.status).toBe(500)
  deezer(() => ({ data: [{ id: 1 }], tracks: { data: [{ id: 2 }] } }))
  await server.handleDeezerGenreBrowse(url, {})
  expect(sent.body.picks).toEqual([{ id: 1 }])
})

test('an artist discography that failed part way is not remembered', async () => {
  const { DeezerAuth } = await import('../electron/services/deezerAuth')
  const auth: any = new DeezerAuth()
  const page = (from: number, n: number) => ({ error: [], results: { data: Array.from({ length: n }, (_, i) => ({ ALB_ID: String(from + i), ART_ID: '1', NUMBER_TRACK: '10' })) } })
  let fail = true
  auth.apiCall = async (_method: string, body: any) => body.start === 0 ? page(0, 100) : fail ? { error: { DATA_ERROR: 'down' } } : page(100, 20)
  await expect(auth.getArtistDiscography('1')).rejects.toThrow('down')
  fail = false
  expect((await auth.getArtistDiscography('1')).all.length).toBe(120)
})
