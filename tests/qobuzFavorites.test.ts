import { afterEach, beforeEach, expect, mock, test } from 'bun:test'

// Favorites live in IndexedDB, which bun doesn't have.
let saved: any[] = []
mock.module('../src/utils/favoritesStorage', () => ({
  readFavorites: async () => JSON.parse(JSON.stringify(saved)),
  writeFavorites: async (items: any[]) => { saved = JSON.parse(JSON.stringify(items)) },
  migrateLegacyFavorites: async () => null
}))
;(globalThis as any).localStorage = (globalThis as any).localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} }

const realFetch = globalThis.fetch
const onDeezer: Record<string, any[]> = { tracks: [{ id: 1 }], albums: [], artists: [], playlists: [] }
beforeEach(() => {
  globalThis.fetch = (async (url: string) => {
    const type = new URL(url).searchParams.get('type')
    return Response.json(type ? { [type]: onDeezer[type] } : {})
  }) as any
})
afterEach(() => { globalThis.fetch = realFetch })

const favorite = (type: string, id: string | number, data = {}) => ({ id: `${type}_${id}`, type, data: { id, ...data }, addedAt: '2026-01-01' })
async function store() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useFavoritesStore } = await import('../src/stores/favoritesStore')
  const favorites = useFavoritesStore()
  await favorites.loadFavorites()
  return favorites
}

test('importing from Deezer keeps Qobuz favorites and still drops removed Deezer ones', async () => {
  const qobuz = { source: 'qobuz' }
  saved = [
    favorite('track', 1), favorite('track', 2),
    favorite('track', 50, qobuz), favorite('album', 'abc', qobuz), favorite('artist', 51, qobuz), favorite('playlist', 52, qobuz)
  ]
  const result = await (await store()).importDeezerFavorites(6595)
  expect(result).toMatchObject({ imported: 0, skipped: 1, pruned: 1, failed: [] })
  expect(saved.map(f => f.id).sort()).toEqual(['album_abc', 'artist_51', 'playlist_52', 'track_1', 'track_50'])
})

test('a Qobuz artist favorited in an older version is recognized', async () => {
  saved = [
    favorite('artist', 51, { picture_medium: 'https://static.qobuz.com/images/artists/covers/medium/x.jpg' }),
    favorite('artist', 9, { picture_medium: 'https://e-cdns-images.dzcdn.net/images/artist/x.jpg' })
  ]
  await (await store()).importDeezerFavorites(6595)
  expect(saved.filter(f => f.type === 'artist').map(f => [f.id, f.data.source])).toEqual([['artist_51', 'qobuz']])
})

test('a Qobuz picture is recognised by its host only', async () => {
  const { isQobuzImage } = await import('../src/stores/favoritesStore')
  expect(isQobuzImage('https://static.qobuz.com/images/artists/covers/medium/x.jpg')).toBe(true)
  expect(isQobuzImage('https://evil.example/static.qobuz.com/x.jpg')).toBe(false)
  expect(isQobuzImage('https://static.qobuz.com.evil.example/x.jpg')).toBe(false)
  expect(isQobuzImage('https://e-cdns-images.dzcdn.net/images/artist/x.jpg')).toBe(false)
  expect(isQobuzImage(undefined)).toBe(false)
})
