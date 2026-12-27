// Run by tests/genresViewRace.test.ts in its own bun process: it replaces real modules.
// Switching Deezer genres while the last one is still loading (its page or a More click) never shows the old genre's
// items in the new one, and never ends the new genre's loading or puts it in an error state (#206 follow-up). Runs the
// real <script setup> of src/views/GenresView.vue (see loadView.ts); the server's genre answers are faked and held.
import { beforeEach, expect, mock, test } from 'bun:test'
import { join } from 'path'
import { SRC, gates, loadView, setupOf } from './loadView'

mock.module('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
for (const c of ['AlbumCard', 'TrackCard', 'ErrorState']) mock.module(join(SRC, 'components', `${c}.vue`), () => ({ default: {} }))

// Genre N: pick N*10, chart track N*10+1, chart album N*10+2; a More page adds track N*100+1 or album N*100+2.
const g = gates()
const answer = (body: any) => ({ ok: true, json: async () => body })
;(globalThis as any).window ??= {}
;(globalThis as any).localStorage = { getItem: () => 'deezer', setItem() {} }
;(globalThis as any).fetch = (url: string) => {
  const u = new URL(url), n = Number(u.searchParams.get('id'))
  if (u.pathname === '/api/deezer/genre-browse') return g.gate(`browse:${n}`, () => answer({ picks: [{ id: n * 10 }], chartTracks: [{ id: n * 10 + 1 }], chartAlbums: [{ id: n * 10 + 2 }] }))
  if (u.pathname === '/api/deezer/genre-chart') {
    const kind = u.searchParams.get('kind')
    return g.gate(`more:${kind}:${n}`, () => answer({ items: [{ id: n * 100 + (kind === 'tracks' ? 1 : 2) }], total: 100 }))
  }
  if (u.pathname === '/api/qobuz/featured') {
    const q = Number(u.searchParams.get('genre'))
    return g.gate(`qobuz:${q}`, () => answer({ items: [{ id: q * 1000, artist: {}, image: {} }], total: 100 }))
  }
  throw new Error(`unexpected fetch ${url}`)
}

const component = await loadView('GenresView')
const flush = () => new Promise(r => setTimeout(r, 5))
const ids = (list: any) => list.value.map((a: any) => a.id)
let b: any
beforeEach(() => { g.reset(); b = setupOf(component) })
const page = () => ({ picks: ids(b.picks), tracks: ids(b.chartTracks), albums: ids(b.chartAlbums), loading: b.isLoading.value, error: b.hasError.value })
const genre2 = { picks: [20], tracks: [21], albums: [22], loading: false, error: false }

for (const kind of ['tracks', 'albums'] as const) {
  test(`genre page: a More page of ${kind} for the genre the user left is not added to the new genre`, async () => {
    await b.selectGenre(1)
    g.hold(`more:${kind}:1`)
    b.loadDeezerChartPage(kind)
    await flush()
    await b.selectGenre(2)
    g.release(`more:${kind}:1`)
    await flush()
    expect(page()).toEqual(genre2)
  })
}

test('genre page: a late page for the genre the user left does not replace the new genre', async () => {
  g.hold('browse:1')
  b.selectGenre(1)
  await flush()
  await b.selectGenre(2)
  g.release('browse:1')
  await flush()
  expect(page()).toEqual(genre2)
})

test('genre page: a late failure for the genre the user left does not put the new genre in an error state', async () => {
  g.hold('browse:1')
  b.selectGenre(1)
  await flush()
  await b.selectGenre(2)
  g.release('browse:1', new Error('offline'))
  await flush()
  expect(page()).toEqual(genre2)
})

test('genre page: the genre the user left does not end the new genre\'s loading state', async () => {
  g.hold('browse:1', 'browse:2')
  b.selectGenre(1)
  await flush()
  const second = b.selectGenre(2)
  await flush()
  g.release('browse:1')
  await flush()
  expect(page().loading).toBe(true)
  g.release('browse:2')
  await second
  expect(page()).toEqual(genre2)
})

test('genre page: More still adds the next page for the genre on screen', async () => {
  await b.selectGenre(2)
  await b.loadDeezerChartPage('tracks')
  expect(page()).toEqual({ ...genre2, tracks: [21, 201] })
})

// Qobuz: switching genres while the last one's page is still loading shows only the new genre's albums.
test('Qobuz genre page: a late page for the genre the user left is not shown in the new genre', async () => {
  g.hold('qobuz:1')
  b.selectQobuzGenre({ id: 1, name: 'One' })
  await flush()
  await b.selectQobuzGenre({ id: 2, name: 'Two' })
  g.release('qobuz:1')
  await flush()
  expect(b.qItems.value.map((a: any) => a.id)).toEqual([2000])
  expect(b.isLoading.value).toBe(false)
})

// A Deezer genre that fails after the user switched to Qobuz never puts the Qobuz page in an error state.
test('a late Deezer failure does not put an error on the Qobuz page', async () => {
  g.hold('browse:3')
  b.selectGenre(3)
  await flush()
  b.source.value = 'qobuz'
  b.hasError.value = false
  g.release('browse:3', new Error('Deezer down'))
  await flush()
  expect(b.hasError.value).toBe(false)
})
