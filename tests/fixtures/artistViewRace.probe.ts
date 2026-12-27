// Run by tests/artistViewRace.test.ts in its own bun process: it replaces real stores and services.
// Moving to another artist while the last one is still loading never shows the old artist's header, tracks, albums,
// featured list or error, and never leaves the new page stuck loading (#206 follow-up). Runs the real <script setup>
// of src/views/ArtistView.vue (see loadView.ts) with real Vue reactivity; its stores, router, i18n, child components,
// deezerAPI and the Qobuz server calls are faked, and each answer can be held back and released by the test.
import { beforeEach, expect, mock, test } from 'bun:test'
import { join } from 'path'
import { SRC, gates, loadView, setupOf } from './loadView'

const anything: any = new Proxy({}, { get: (_t, k) => k === 'then' ? undefined : (k === 'settings' ? {} : k === 'serverPort' ? 6595 : () => {}) })
const route: any = { params: {}, query: {} }
mock.module('vue-router', () => ({ useRoute: () => route }))
mock.module('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
for (const s of ['favoritesStore', 'downloadStore', 'toastStore', 'settingsStore']) {
  const name = 'use' + s[0].toUpperCase() + s.slice(1)
  mock.module(join(SRC, 'stores', s), () => ({ [name]: () => anything }))
}
mock.module(join(SRC, 'composables', 'useContextMenu'), () => ({ useContextMenu: () => ({ menuState: {}, openMenu() {}, closeMenu() {}, copyToClipboard() {} }) }))
for (const c of ['TrackCard', 'BackButton', 'ErrorState', 'ContextMenu']) mock.module(join(SRC, 'components', `${c}.vue`), () => ({ default: {} }))

// Deezer artist N: top track N*10. Its private discography is `full` (album N*1000+1, featured N*1000+2), `nofeat` (the
// album, no featured, so the page searches for featured), or `none` (the page takes the public fallback: album N*100+1,
// featured N*100+2). Qobuz artist qN: album 7001, top track 7100.
const album = (id: number) => ({ id, title: `Album ${id}`, release_date: '2020-01-01', record_type: 'album', nb_tracks: 10 })
const g = gates()
let privateOf: Record<string, 'full' | 'nofeat' | 'none'> = {}
const disco = (id: string) => {
  const kind = privateOf[id] || 'none', n = Number(id)
  const all = kind === 'none' ? [] : [album(n * 1000 + 1)], featured = kind === 'full' ? [album(n * 1000 + 2)] : []
  return { all, albums: all, eps: [], singles: [], compilations: [], featured, counts: { total: all.length } }
}
mock.module(join(SRC, 'services', 'deezerAPI'), () => ({
  deezerAPI: {
    getArtist: (id: string) => g.gate(`artist:${id}`, () => ({ id: Number(id), name: `Artist ${id}` })),
    getArtistTopTracks: (id: string) => g.gate(`top:${id}`, () => [{ id: Number(id) * 10, title: 'T' }]),
    getArtistDiscographyFromServer: (id: string) => g.gate(`disco:${id}`, () => disco(id)),
    getArtistFeaturedIn: (id: string) => g.gate(`featured:${id}`, () => [album(Number(id) * 100 + 2)]),
    getArtistAlbumsWithDetails: (id: string, _max: number, onProgress: any) => g.gate(`details:${id}`, () => { onProgress([album(Number(id) * 100 + 1)], 1, 1) })
  }
}))
const answer = (body: any) => ({ ok: true, json: async () => body })
;(globalThis as any).window ??= {}
;(globalThis as any).fetch = (url: string) => {
  const u = new URL(url), id = u.searchParams.get('id')!
  if (u.pathname === '/api/qobuz/artist') return g.gate(`qartist:${id}`, () => answer({ id, name: `Q ${id}`, image: { medium: 'm' }, albums: { items: [{ id: 7001, title: 'Q album' }] } }))
  if (u.pathname === '/api/qobuz/artist-top-tracks') return g.gate(`qtop:${id}`, () => answer({ items: [{ id: 7100, title: 'Q track' }] }))
  throw new Error(`unexpected fetch ${url}`)
}
;(globalThis as any).localStorage ??= { getItem: () => null, setItem() {} }

const component = await loadView('ArtistView')
const flush = () => new Promise(r => setTimeout(r, 5))
const ids = (list: any) => list.value.map((a: any) => a.id)
let b: any
beforeEach(() => { g.reset(); privateOf = {}; b = setupOf(component) })

/** Opens an artist the way the router does and lets it run until it waits on something held; `done` ends with its load. */
async function start(id: string, qobuz = false) {
  route.params.id = id
  route.query = qobuz ? { source: 'qobuz' } : {}
  const done: Promise<void> = b.loadArtist(id)
  await flush()
  return { done }
}
const page = () => ({
  artist: b.artist.value?.id, top: ids(b.topTracks), albums: ids(b.albums), featured: ids(b.featuredInAlbums),
  loading: [b.isLoading.value, b.isLoadingDetails.value, b.isLoadingFeatured.value], error: b.hasError.value
})
const artist2 = { artist: 2, top: [20], albums: [2001], featured: [2002], loading: [false, false, false], error: false }

// ---- the old artist's first answers arrive after the new artist has loaded ----------------------------------

test('artist page: a late header and top tracks for the old artist change nothing, and the new page is not left loading', async () => {
  privateOf = { 2: 'full' }
  g.hold('artist:1')
  await start('1')
  await (await start('2')).done
  g.release('artist:1')
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: a late private discography for the old artist changes nothing', async () => {
  privateOf = { 1: 'full', 2: 'full' }
  g.hold('disco:1')
  await start('1')
  await (await start('2')).done
  g.release('disco:1')
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: a late featured-in search for the old artist changes nothing', async () => {
  privateOf = { 1: 'nofeat', 2: 'full' }
  g.hold('featured:1')
  await start('1')
  await (await start('2')).done
  g.release('featured:1')
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: the old artist\'s failed featured-in search does not end the new artist\'s search', async () => {
  privateOf = { 1: 'nofeat', 2: 'nofeat' }
  g.hold('featured:1', 'featured:2')
  await start('1')
  const second = (await start('2')).done
  await flush()
  g.release('featured:1', new Error('quota'))
  await flush()
  expect(page().loading).toEqual([false, false, true])
  g.release('featured:2')
  await second
  expect(page()).toEqual({ ...artist2, featured: [202] })
})

test('artist page: the same for the public fallback\'s featured-in list', async () => {
  g.hold('featured:1', 'featured:2')
  await start('1')
  const second = (await start('2')).done
  await flush()
  g.release('featured:1', new Error('quota'))
  await flush()
  expect(page().loading).toEqual([false, false, true])
  g.release('featured:2')
  await second
  expect(page()).toEqual({ ...artist2, albums: [201], featured: [202] })
})

// ---- the public fallback (6f2475c; these pass on the tip too) ----------------------------------------------

test('artist page: the old artist\'s late public album details do not replace the new artist\'s albums', async () => {
  privateOf = { 2: 'full' }
  g.hold('details:1', 'featured:1')
  await start('1')
  await (await start('2')).done
  g.release('details:1')
  g.release('featured:1')
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: while the new artist is still loading its public list, the old one\'s results change nothing', async () => {
  g.hold('details:1', 'featured:1', 'details:2', 'featured:2')
  await start('1')
  const second = (await start('2')).done
  await flush()
  g.release('details:1')
  g.release('featured:1')
  await flush()
  expect({ albums: ids(b.albums), featured: ids(b.featuredInAlbums), loading: b.isLoadingDetails.value }).toEqual({ albums: [], featured: [], loading: true })
  g.release('details:2')
  g.release('featured:2')
  await second
  expect(page()).toEqual({ ...artist2, albums: [201], featured: [202] })
})

test('artist page: the old artist\'s late failure does not put the new artist\'s page in an error state', async () => {
  privateOf = { 2: 'full' }
  g.hold('details:1')
  await start('1')
  await (await start('2')).done
  g.release('details:1', new Error('quota'))
  await flush()
  expect(page()).toEqual(artist2)
})

// ---- a Qobuz artist left for another ------------------------------------------------------------------------

test('artist page: a late answer for a Qobuz artist the user left changes nothing', async () => {
  privateOf = { 2: 'full' }
  g.hold('qartist:q1')
  await start('q1', true)
  await (await start('2')).done
  g.release('qartist:q1')
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: late top tracks for a Qobuz artist the user left do not replace the new artist\'s', async () => {
  privateOf = { 2: 'full' }
  g.hold('qtop:q1')
  await (await start('q1', true)).done
  await (await start('2')).done
  g.release('qtop:q1')
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: a late failure for a Qobuz artist the user left does not put the new page in an error state', async () => {
  privateOf = { 2: 'full' }
  g.hold('qartist:q1')
  await start('q1', true)
  await (await start('2')).done
  g.release('qartist:q1', new Error('offline'))
  await flush()
  expect(page()).toEqual(artist2)
})

test('artist page: a Qobuz artist the user left does not end the new artist\'s loading state', async () => {
  privateOf = { 2: 'full' }
  g.hold('qartist:q1', 'artist:2')
  await start('q1', true)
  const second = (await start('2')).done
  await flush()
  g.release('qartist:q1')
  await flush()
  expect(page().loading[0]).toBe(true)
  g.release('artist:2')
  await second
  expect(page()).toEqual(artist2)
})
