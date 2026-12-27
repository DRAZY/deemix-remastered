// #205 follow-up (the parts PR #206 also covered): artist discographies and genre pages never cache or end on a refused page.
// Deezer's public API is faked at https.get (the repo's batchRig); the private gw API is faked at deezerAuth.apiCall.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

const rig: any = await import('./batchRig')
const { SETTINGS, fakeDeezer, fastTimers, makeServer, services, setGet } = rig

const quota = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }
const releases = (from: number, n: number, art = 'A') => Array.from({ length: n }, (_, i) => ({ ALB_ID: String(from + i), ALB_TITLE: `R${from + i}`, ART_ID: art, ART_NAME: 'Artist', NUMBER_TRACK: '10' }))
const page = (data: any[]) => ({ error: [], results: { data } })
const tracks = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, title: `T${from + i}` }))
const index = (url: string) => Number(new URL(url).searchParams.get('index') || 0)

let undo: Array<() => void> = []
let auth: any
beforeEach(async () => {
  const timers = fastTimers()
  const { deezerAuth } = await services()
  auth = deezerAuth
  const real = { apiCall: deezerAuth.apiCall, hydrate: deezerAuth.hydrateAlbumTrackCounts }
  deezerAuth.isLoggedIn = () => true
  deezerAuth.hydrateAlbumTrackCounts = async () => {}
  undo = [() => { delete deezerAuth.isLoggedIn; deezerAuth.apiCall = real.apiCall; deezerAuth.hydrateAlbumTrackCounts = real.hydrate }, () => timers.restore(), () => setGet(null)]
})
afterEach(() => undo.forEach(f => f()))

async function server() {
  const { server: s } = await makeServer(SETTINGS(join(tmpdir(), 'd206')))
  s.deezerGenreBrowseCache = new Map()
  s.discographyResponseCache = new Map()
  s.DISCOGRAPHY_CACHE_TTL = 5 * 60 * 1000
  const sent: any[] = []
  s.sendJSON = (_r: any, body: any, status = 200) => sent.push({ status, body })
  return { s, sent }
}
const uniqueArtist = () => String(900000000 + Math.floor(Math.random() * 99999999)) // the file cache persists between runs

/** The private discography: page 1 is 100 releases; `second(n)` answers the n-th request for page 2. */
function discography(second: (n: number) => any) {
  let asked = 0
  auth.apiCall = async (method: string, body: any) => {
    expect(method).toBe('album.getDiscography')
    if (body.start === 0) return page(releases(1, 100, String(body.art_id)))
    if (body.start === 100) { const r = second(++asked); if (r instanceof Error) throw r; return r }
    return page([])
  }
}

// ---- problem 3 and the discography half of problem 2 -------------------------------------------------------

test('#206 artist page: a discography page refused part way is an error (so the page uses its public list), not a short list', async () => {
  const id = uniqueArtist()
  discography(() => ({ error: { DATA_ERROR: 'down' }, results: {} }))
  const { s, sent } = await server()
  await s.handleGetArtistDiscography(new URL(`http://x/api/artist/discography?id=${id}`), {})
  expect(sent[0].status).toBe(500)                     // the renderer turns a 500 into its public API fallback
})

test('#206 artist page: a refused page is not remembered; the next visit loads the whole discography', async () => {
  const id = uniqueArtist()
  let fail = true
  discography(() => fail ? { error: { DATA_ERROR: 'down' }, results: {} } : page(releases(101, 20, id)))
  const { s, sent } = await server()
  await s.handleGetArtistDiscography(new URL(`http://x/api/artist/discography?id=${id}`), {})
  fail = false
  await s.handleGetArtistDiscography(new URL(`http://x/api/artist/discography?id=${id}`), {})
  expect(sent[1].status).toBe(200)
  expect(sent[1].body.counts.total).toBe(120)
})

test('#206 artist page: a request that throws part way (network) is an error too, and nothing is cached', async () => {
  const id = uniqueArtist()
  discography(() => new Error('socket hang up'))
  await expect(auth.getArtistDiscography(id)).rejects.toThrow()
  discography(() => page(releases(101, 5, id)))
  expect((await auth.getArtistDiscography(id)).all.length).toBe(105)
})

// ---- the genre half of problem 2 ---------------------------------------------------------------------------

test('#206 genre page: a row Deezer refused is shown empty this once but not cached for half an hour', async () => {
  let refuse = true
  fakeDeezer((url: string) => url.includes('/selection') ? (refuse ? quota : { data: [{ id: 1 }] }) : { tracks: { data: [{ id: 2 }] }, albums: { data: [] } })
  const { s, sent } = await server()
  const url = new URL('http://x/api/deezer/genre?id=113')
  await s.handleDeezerGenreBrowse(url, {})
  expect(sent[0].body.picks).toEqual([])
  expect(sent[0].body.chartTracks).toEqual([{ id: 2 }])  // the row that loaded still shows
  refuse = false
  await s.handleDeezerGenreBrowse(url, {})
  expect(sent[1].body.picks).toEqual([{ id: 1 }])
})

test('#206 genre page: the same when the charts row is the one refused', async () => {
  let refuse = true
  fakeDeezer((url: string) => url.includes('/charts') ? (refuse ? quota : { tracks: { data: [{ id: 2 }] }, albums: { data: [] } }) : { data: [{ id: 1 }] })
  const { s, sent } = await server()
  const url = new URL('http://x/api/deezer/genre?id=132')
  await s.handleDeezerGenreBrowse(url, {})
  refuse = false
  await s.handleDeezerGenreBrowse(url, {})
  expect(sent.map((x: any) => x.body.chartTracks)).toEqual([[], [{ id: 2 }]])
})

test('#206 genre "More": a page Deezer keeps refusing is an error (More stays, a later click retries), not an empty last page', async () => {
  const urls = fakeDeezer(() => quota)
  const { s, sent } = await server()
  await s.handleDeezerGenreChart(new URL('http://x/api/deezer/genre-chart?id=113&kind=tracks&index=50&limit=50'), {})
  expect(sent[0].status).toBe(500)                     // GenresView only marks the list exhausted on an OK reply
  expect(urls.length).toBeGreaterThan(1)               // a rate limit was asked again before giving up
})

test('#206 genre "More": a rate limit that clears is waited out and the page arrives', async () => {
  let n = 0
  fakeDeezer(() => n++ ? { data: [{ id: 7 }], total: 120 } : quota)
  const { s, sent } = await server()
  await s.handleDeezerGenreChart(new URL('http://x/api/deezer/genre-chart?id=113&kind=albums&index=50&limit=50'), {})
  expect(sent[0]).toEqual({ status: 200, body: { items: [{ id: 7 }], total: 120 } })
})

// ---- unchanged on purpose ----------------------------------------------------------------------------------

test('#206 unchanged: a complete genre page is cached as before', async () => {
  let n = 0
  fakeDeezer((url: string) => { n++; return url.includes('/selection') ? { data: [{ id: 1 }] } : { tracks: { data: [] }, albums: { data: [] } } })
  const { s, sent } = await server()
  const url = new URL('http://x/api/deezer/genre?id=116')
  await s.handleDeezerGenreBrowse(url, {})
  await s.handleDeezerGenreBrowse(url, {})
  expect(n).toBe(2)
  expect(sent[1].body.picks).toEqual([{ id: 1 }])
})

test('#206 unchanged: a discography that loads normally (several pages, or none) is returned and cached as before', async () => {
  const id = uniqueArtist()
  discography(() => page(releases(101, 20, id)))
  const first = await auth.getArtistDiscography(id)
  expect(first.all.length).toBe(120)
  auth.apiCall = async () => { throw new Error('should be cached') }
  expect((await auth.getArtistDiscography(id)).all.length).toBe(120)
  const empty = uniqueArtist()
  auth.apiCall = async () => page([])
  expect((await auth.getArtistDiscography(empty)).all.length).toBe(0)
})

// The Retry button reads /api/album and /api/playlist and drops the row if they error (#205 review HIGH 2): kept.
test('#206 unchanged: the album and playlist pages the Retry button reads still answer when a later page fails', async () => {
  fakeDeezer((url: string) => !url.includes('/tracks') ? { id: 5, title: 'X', artist: { name: 'A' }, creator: { name: 'Me' } } : index(url) === 0 ? { data: tracks(1, 100), next: 'https://api.deezer.com/next' } : quota)
  const { s, sent } = await server()
  await s.handleGetAlbum(new URL('http://x/api/album?id=5'), {})
  await s.handleGetPlaylist(new URL('http://x/api/playlist?id=5'), {})
  expect(sent.map((x: any) => [x.status, x.body.tracks.length])).toEqual([[200, 100], [200, 100]])
})
