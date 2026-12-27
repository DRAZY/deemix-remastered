// Run by tests/artistViewRace.test.ts in its own bun process: it replaces real stores and services.
// The artist page's public-API fallback must not write into the page of an
// artist the user has since moved to. Runs the real <script setup> of src/views/ArtistView.vue (compiled with
// @vue/compiler-sfc, real Vue reactivity); its stores, router, i18n, child components and deezerAPI are faked.
import { afterAll, expect, mock, test } from 'bun:test'
import { readFileSync, writeFileSync, unlinkSync } from 'fs'
import { join } from 'path'
import { parse, compileScript } from '@vue/compiler-sfc'

const SRC = join(import.meta.dir, '..', '..', 'src')
const out = join(SRC, 'views', '__ArtistView.design206.ts')
const { descriptor } = parse(readFileSync(join(SRC, 'views', 'ArtistView.vue'), 'utf8'))
writeFileSync(out, compileScript(descriptor, { id: 'artist-view-test', inlineTemplate: false }).content)
afterAll(() => unlinkSync(out))

const anything: any = new Proxy({}, { get: (_t, k) => k === 'then' ? undefined : (k === 'settings' ? {} : k === 'serverPort' ? 6595 : () => {}) })
const route: any = { params: { id: '1' }, query: {} }
mock.module('vue-router', () => ({ useRoute: () => route }))
mock.module('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
for (const s of ['favoritesStore', 'downloadStore', 'toastStore', 'settingsStore']) {
  const name = 'use' + s[0].toUpperCase() + s.slice(1)
  mock.module(join(SRC, 'stores', s), () => ({ [name]: () => anything }))
}
mock.module(join(SRC, 'composables', 'useContextMenu'), () => ({ useContextMenu: () => ({ menuState: {}, openMenu() {}, closeMenu() {}, copyToClipboard() {} }) }))
for (const c of ['TrackCard', 'BackButton', 'ErrorState', 'ContextMenu']) mock.module(join(SRC, 'components', `${c}.vue`), () => ({ default: {} }))

// Artist 1 has no private discography, so the page takes the public fallback.
// Artist 2 may have a private discography (album 2001, featured 2002). Otherwise an artist takes the public fallback,
// whose album details, featured list and failure each arrive only when the test releases them.
const empty = { all: [], albums: [], eps: [], singles: [], compilations: [], featured: [], counts: { total: 0 } }
const album = (id: number) => ({ id, title: `Album ${id}`, release_date: '2020-01-01', record_type: 'album', nb_tracks: 10 })
let privateFor2 = true
const pending: Record<string, { details: (fail?: boolean) => void; featured: () => void }> = {}
mock.module(join(SRC, 'services', 'deezerAPI'), () => ({
  deezerAPI: {
    getArtist: async (id: string) => ({ id: Number(id), name: `Artist ${id}` }),
    getArtistTopTracks: async () => [],
    getArtistFeaturedIn: (id: string) => new Promise(resolve => { (pending[id] ||= {} as any).featured = () => resolve([album(Number(id) * 100 + 2)]) }),
    getArtistDiscographyFromServer: async (id: string) => id === '2' && privateFor2 ? { ...empty, all: [album(2001)], albums: [album(2001)], featured: [album(2002)], counts: { total: 1 } } : empty,
    getArtistAlbumsWithDetails: (id: string, _max: number, onProgress: any) => new Promise<void>((resolve, reject) => {
      (pending[id] ||= {} as any).details = (fail = false) => { if (fail) return reject(new Error('quota')); onProgress([album(Number(id) * 100 + 1)], 1, 1); resolve() }
    })
  }
}))

;(globalThis as any).localStorage ??= { getItem: () => null, setItem() {} }
const flush = () => new Promise(r => setTimeout(r, 5))
const ids = (list: any) => list.value.map((a: any) => a.id)

/** Opens artist 1 (public fallback, left waiting), then moves to artist 2. */
async function leaveArtist1(private2: boolean) {
  privateFor2 = private2
  for (const k of Object.keys(pending)) delete pending[k]
  const comp: any = (await import(out)).default
  const b = comp.setup({}, { expose() {}, emit() {}, attrs: {}, slots: {} })
  b.loadArtist('1')
  await flush()
  route.params.id = '2'
  const second = b.loadArtist('2')
  await flush()
  return { b, second }
}

test('#206 artist page: the old artist\'s late album details do not replace the albums of the artist the user moved to', async () => {
  const { b, second } = await leaveArtist1(true)
  await second
  pending['1'].details()
  pending['1'].featured()
  await flush()
  expect({ artist: b.artist.value.id, albums: ids(b.albums), featured: ids(b.featuredInAlbums) }).toEqual({ artist: 2, albums: [2001], featured: [2002] })
})

test('#206 artist page: while the new artist is still loading its public list, the old one\'s results change nothing', async () => {
  const { b } = await leaveArtist1(false)
  pending['1'].details()
  pending['1'].featured()
  await flush()
  expect({ albums: ids(b.albums), featured: ids(b.featuredInAlbums), loading: b.isLoadingDetails.value }).toEqual({ albums: [], featured: [], loading: true })
  pending['2'].details()
  pending['2'].featured()
  await flush()
  expect({ albums: ids(b.albums), featured: ids(b.featuredInAlbums), loading: b.isLoadingDetails.value }).toEqual({ albums: [201], featured: [202], loading: false })
})

test('#206 artist page: the old artist\'s late failure does not put the new artist\'s page in an error state', async () => {
  const { b, second } = await leaveArtist1(true)
  await second
  pending['1'].details(true)
  await flush()
  expect(b.hasError.value).toBe(false)
})
