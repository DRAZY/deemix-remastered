// #205 "Large playlists and albums can download only partly, with no error": when Deezer answered a page of a long
// playlist or album with an error (a rate limit, say), the download read it as the end of the list, queued what it
// had and reported success. Real download handlers; Deezer's answers are faked at https.get.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'
import { SETTINGS, fakeDeezer, fastTimers, makeServer, services, setGet } from './batchRig'

const quota = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }
const tracks = (from: number, n: number, disc = 1) => Array.from({ length: n }, (_, i) => ({ id: from + i, title: `T${from + i}`, track_position: from + i, disk_number: disc }))
const index = (url: string) => Number(new URL(url).searchParams.get('index') || 0)
const next = 'https://api.deezer.com/next'

let undo: Array<() => void> = []
let queued: any[] = []
beforeEach(async () => {
  const timers = fastTimers()
  const { downloader, deezerAuth } = await services()
  const real = downloader.download
  queued = []
  downloader.download = async (o: any) => { queued.push(o); return `id${queued.length}` }
  deezerAuth.isLoggedIn = () => true
  undo = [() => { downloader.download = real; delete deezerAuth.isLoggedIn }, () => timers.restore(), () => setGet(null)]
})
afterEach(() => undo.forEach(f => f()))
const server = () => makeServer(SETTINGS(join(tmpdir(), 'b205')))

/** A 250-track playlist; `second(n)` answers the n-th request for its second page. */
function playlist250(second: (n: number) => any) {
  let asked = 0
  return fakeDeezer(url => {
    if (!url.includes('/tracks')) return { id: 5, title: 'Long', creator: { name: 'Me' } }
    if (index(url) === 0) return { data: tracks(1, 100), next }
    if (index(url) === 100) return second(++asked)
    return { data: tracks(201, 50) }
  })
}

// ---- the reported failure -------------------------------------------------------------------------------------

test('#205 playlist: a rate limit on the second page is waited out, and all 250 tracks are queued', async () => {
  playlist250(n => n === 1 ? quota : { data: tracks(101, 100), next })
  const sent = await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })
  expect(sent.status).toBe(200)
  expect(sent.body.ids.length).toBe(250)
  expect(queued.map(o => o.playlistPosition)).toEqual(Array.from({ length: 250 }, (_, i) => i + 1))
})

test('#205 playlist: a second page Deezer keeps refusing is an error that says why; nothing is queued as if complete', async () => {
  const urls = playlist250(() => quota)
  const sent = await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })
  expect(sent.status).toBeGreaterThanOrEqual(400)
  expect(sent.body.error).toContain('Deezer is limiting requests')
  expect(queued.length).toBe(0)
  expect(urls.filter(u => index(u) === 100).length).toBeGreaterThan(1)          // it was asked again before giving up
})

test('#205 playlist: any other error part-way (not a rate limit) is an error too, not the end of the list', async () => {
  playlist250(() => ({ error: { type: 'Exception', message: 'busy', code: 700 } }))
  const sent = await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })
  expect(sent.status).toBeGreaterThanOrEqual(400)
  expect(queued.length).toBe(0)
})

test('#205 album: the same for a long album, both ways', async () => {
  let asked = 0
  let refuse = 1
  fakeDeezer(url => {
    if (!url.includes('/tracks')) return { id: 9, title: 'Box Set', artist: { name: 'A' }, nb_tracks: 110 }
    if (index(url) === 0) return { data: tracks(1, 100), next }
    return ++asked <= refuse ? quota : { data: tracks(101, 10, 2) }
  })
  const first = await (await server()).call('handleDownloadAlbum', { albumId: 9 })
  expect(first.status).toBe(200)
  expect(first.body.ids.length).toBe(110)
  asked = 0; refuse = 99; queued = []
  const second = await (await server()).call('handleDownloadAlbum', { albumId: 9 })
  expect(second.status).toBeGreaterThanOrEqual(400)
  expect(second.body.error).toContain('Deezer is limiting requests')
  expect(queued.length).toBe(0)
})

// ---- unchanged on purpose -------------------------------------------------------------------------------------

test('#205 lists that load normally are queued exactly as before (one page, several pages, an empty one)', async () => {
  fakeDeezer(url => !url.includes('/tracks') ? { id: 5, title: 'P', creator: { name: 'Me' } } : index(url) === 0 ? { data: tracks(1, 100), next } : { data: tracks(101, 20) })
  expect((await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })).body.ids.length).toBe(120)
  queued = []
  fakeDeezer(url => !url.includes('/tracks') ? { id: 9, title: 'LP', artist: { name: 'A' } } : { data: tracks(1, 12) })
  expect((await (await server()).call('handleDownloadAlbum', { albumId: 9 })).body.ids.length).toBe(12)
  fakeDeezer(url => !url.includes('/tracks') ? { id: 5, title: 'P', creator: { name: 'Me' } } : { data: [] })
  expect((await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })).status).toBe(404)
  fakeDeezer(() => ({ error: { type: 'DataException', message: 'no data', code: 800 } }))
  expect((await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })).status).toBe(404)
  expect((await (await server()).call('handleDownloadAlbum', { albumId: 9 })).status).toBe(404)
})

// The first attempt also changed the pages the Retry button reads, which made failed rows vanish and sent retried
// album tracks to the wrong folder (release review, HIGH 2 and 3). Those two paths answer exactly as before.
test('#205 the album and playlist pages the Retry button reads still answer when a later page fails', async () => {
  const { server: s } = await server()
  const sends: any[] = []
  s.sendJSON = (_r: any, data: any, status = 200) => sends.push({ status, n: data.tracks?.length })
  const page = (url: string) => !url.includes('/tracks') ? { id: 5, title: 'X', artist: { name: 'A' }, creator: { name: 'Me' } } : index(url) === 0 ? { data: tracks(1, 100), next } : quota
  fakeDeezer(page)
  await s.handleGetAlbum(new URL('http://x/api/album?id=5'), {})
  await s.handleGetPlaylist(new URL('http://x/api/playlist?id=5'), {})
  expect(sends).toEqual([{ status: 200, n: 100 }, { status: 200, n: 100 }])
})

test('#205 "Retry failed" on an album track still gets its album folder and disc when a later page fails', async () => {
  fakeDeezer(url => !url.includes('/tracks') ? { id: 9, title: 'Box Set', artist: { name: 'A' }, nb_tracks: 110 }
    : index(url) === 0 ? { data: [...tracks(1, 50), ...tracks(51, 50, 2)], next } : { error: { type: 'Exception', message: 'busy', code: 700 } })
  const sent = await (await server()).call('handleDownload', { trackId: 72, albumId: 9 })
  expect(sent.status).toBe(200)
  expect({ isSingle: queued[0].isSingle, disc: queued[0].discNumber, album: queued[0].albumContext?.albumTitle }).toEqual({ isSingle: false, disc: 2, album: 'Box Set' })
})

// Review, LOW: the reason was matched on the message's exact wording. It now follows the client's own verdict.
test('#205 a rate limit is named as one however Deezer words it (lower case, code 4)', async () => {
  playlist250(() => ({ error: { type: 'Exception', message: 'quota limit exceeded', code: 4 } }))
  const sent = await (await server()).call('handleDownloadPlaylist', { playlistId: 5 })
  expect(sent.status).toBeGreaterThanOrEqual(400)
  expect(sent.body.error).toContain('Deezer is limiting requests')
  expect(queued.length).toBe(0)
})
