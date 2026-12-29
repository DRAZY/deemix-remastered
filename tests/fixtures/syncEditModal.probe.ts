// Run by tests/syncEditModal.test.ts in its own bun process: it replaces real modules.
// #248 the artist edit window on the Sync page: what it sends for the title boxes, how it treats a hand-edited state
// file, over-limit input and a save the server refused. Runs the real <script setup> of src/views/SyncView.vue (see
// loadView.ts) with its stores faked.
import { beforeEach, expect, mock, test } from 'bun:test'
import { join } from 'path'
import { SRC, loadView, setupOf } from './loadView'

mock.module('vue-i18n', () => ({ useI18n: () => ({ t: (k: string, p?: any) => (p ? `${k} ${JSON.stringify(p)}` : k), locale: { value: 'en' } }) }))

const toasts: Array<[string, string]> = []
const updates: Array<{ id: string; u: any }> = []
let saveResult = true
mock.module(join(SRC, 'stores', 'toastStore.ts'), () => ({
  useToastStore: () => ({ success: (m: string) => toasts.push(['success', m]), error: (m: string) => toasts.push(['error', m]), info() {}, warning() {} })
}))
mock.module(join(SRC, 'stores', 'settingsStore.ts'), () => ({ useSettingsStore: () => ({ settings: { downloadPath: '/music' } }) }))
mock.module(join(SRC, 'stores', 'syncStore.ts'), () => ({ useSyncStore: () => ({ playlists: [], init: async () => {}, fetchPlaylists: async () => {} }) }))
mock.module(join(SRC, 'stores', 'artistSyncStore.ts'), () => ({
  useArtistSyncStore: () => ({
    artists: [], init: async () => {}, fetchArtists: async () => {},
    updateArtist: async (id: string, u: any) => { updates.push({ id, u }); return saveResult }
  })
}))
;(globalThis as any).window ??= {}
;(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} }
console.error = () => {}
console.warn = () => {}

const component = await loadView('SyncView')
const FILTERS = { includeAlbums: true, includeSingles: false, includeEPs: true, includeCompilations: false, includeFeatures: false, minReleaseDate: null }
const entry = (filters: any = FILTERS) => ({
  id: 'a1', source: 'deezer', sourceArtistId: '1', sourceArtistName: 'Artist', sourceArtistUrl: '', schedule: '24h', enabled: true,
  lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, knownAlbumIds: [], failedAlbums: [], totalAlbumsDownloaded: 0,
  totalTracksDownloaded: 0, downloadPath: '/music', filters, firstSyncMode: 'subscribe-forward', createdAt: ''
})
let b: any
beforeEach(() => { toasts.length = 0; updates.length = 0; saveResult = true; b = setupOf(component) })

test('#248 the include box is sent as titleInclude and the exclude box as titleExclude', async () => {
  b.openEditArtist(entry())
  b.editTitleInclude.value = 'studio'
  b.editTitleExclude.value = 'live, remix'
  await b.saveEdit()
  expect(updates.length).toBe(1)
  expect(updates[0].u.filters.titleInclude).toEqual(['studio'])
  expect(updates[0].u.filters.titleExclude).toEqual(['live', 'remix'])          // split here, sent as a phrase list
  expect(toasts).toEqual([['success', 'sync.artistEditSaved']])
  expect(b.showEditModal.value).toBe(false)
})

test('#248 a box the user did not touch is left out of the update, so its stored list is kept exactly', async () => {
  const stored = { ...FILTERS, titleInclude: ['10,000 Days', '"Live"'], titleExclude: [','] }
  b.openEditArtist(entry(JSON.parse(JSON.stringify(stored))))
  b.editSchedule.value = '6h'
  await b.saveEdit()
  expect(updates.length).toBe(1)
  expect('titleInclude' in updates[0].u.filters).toBe(false)
  expect('titleExclude' in updates[0].u.filters).toBe(false)
  expect(updates[0].u.schedule).toBe('6h')
})

test('#248 a phrase with a comma opens quoted and, when the box is edited, saves back as one phrase', async () => {
  b.openEditArtist(entry({ ...FILTERS, titleInclude: ['10,000 Days'] }))
  expect(b.editTitleInclude.value).toBe('"10,000 Days"')
  b.editTitleInclude.value += ', Chapter'
  await b.saveEdit()
  expect(updates[0].u.filters.titleInclude).toEqual(['10,000 Days', 'Chapter'])
})

test('#248 emptying a box sends an empty list, which clears it', async () => {
  b.openEditArtist(entry({ ...FILTERS, titleExclude: ['live'] }))
  b.editTitleExclude.value = '  '
  await b.saveEdit()
  expect(updates[0].u.filters.titleExclude).toEqual([])
  expect('titleInclude' in updates[0].u.filters).toBe(false)
})

test('#248 a long phrase that would be cut down to repeat another is refused, not merged', async () => {
  b.openEditArtist(entry())
  const p = 'a'.repeat(100)
  b.editTitleExclude.value = p + ',' + p + '\u0301'
  await b.saveEdit()
  expect(updates).toEqual([])
  expect(toasts).toEqual([['error', 'sync.editTitleTooLong {"max":100}']])
})

test('#248 stored phrases open in their own boxes, a phrase with a comma in double quotes', () => {
  b.openEditArtist(entry({ ...FILTERS, titleInclude: ['10,000 Days', 'Chapter'], titleExclude: ['live'] }))
  expect(b.editTitleInclude.value).toBe('"10,000 Days", Chapter')
  expect(b.editTitleExclude.value).toBe('live')
})

test('#248 a hand-edited entry whose lists are not lists opens with empty boxes instead of failing', () => {
  for (const bad of ['live', 42, { 0: 'live' }, null]) {
    expect(() => b.openEditArtist(entry({ ...FILTERS, titleInclude: bad, titleExclude: bad }))).not.toThrow()
    expect([b.editTitleInclude.value, b.editTitleExclude.value]).toEqual(['', ''])
  }
  b.openEditArtist(entry({ ...FILTERS, titleExclude: [42, 'live', null] }))
  expect(b.editTitleExclude.value).toBe('live')                               // a number never becomes a phrase "42"
  expect(b.showEditModal.value).toBe(true)
})

test('#248 a save the server refused keeps the window open with what was typed and says it failed', async () => {
  b.openEditArtist(entry())
  b.editTitleExclude.value = 'live'
  saveResult = false
  await b.saveEdit()
  expect(updates.length).toBe(1)
  expect(toasts).toEqual([['error', 'sync.editFailed']])
  expect(b.showEditModal.value).toBe(true)
  expect(b.editTitleExclude.value).toBe('live')
  expect(b.editSaving.value).toBe(false)                                      // Save can be pressed again
})

test('#248 more than 50 phrases in a box is refused with a message, and nothing is sent', async () => {
  b.openEditArtist(entry())
  b.editTitleExclude.value = Array.from({ length: 50 }, (_, i) => 'p' + i).join(', ') + ', live'
  await b.saveEdit()
  expect(updates).toEqual([])
  expect(toasts).toEqual([['error', 'sync.editTitleTooMany {"max":50}']])
  expect(b.showEditModal.value).toBe(true)
  expect(b.editSaving.value).toBe(false)

  toasts.length = 0
  b.editTitleExclude.value = ''
  b.editTitleInclude.value = Array.from({ length: 51 }, (_, i) => 'p' + i).join('\n')
  await b.saveEdit()
  expect(updates).toEqual([])
  expect(toasts).toEqual([['error', 'sync.editTitleTooMany {"max":50}']])
})

test('#248 a phrase over 100 characters is refused with a message, and nothing is sent', async () => {
  b.openEditArtist(entry())
  b.editTitleInclude.value = 'ok, ' + 'x'.repeat(101)
  await b.saveEdit()
  expect(updates).toEqual([])
  expect(toasts).toEqual([['error', 'sync.editTitleTooLong {"max":100}']])
  expect(b.showEditModal.value).toBe(true)
})

test('#248 exactly 50 phrases of 100 characters are accepted', async () => {
  b.openEditArtist(entry())
  b.editTitleExclude.value = Array.from({ length: 50 }, (_, i) => String(i).padStart(2, '0') + 'x'.repeat(98)).join(',')
  await b.saveEdit()
  expect(updates.length).toBe(1)
  expect(toasts).toEqual([['success', 'sync.artistEditSaved']])
})
