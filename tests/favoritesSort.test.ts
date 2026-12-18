import { describe, expect, test } from 'bun:test'
import { sortFavorites, readFavoritesSort, addedTime } from '../src/utils/favoritesSort'

// Store order is import order: the song liked most recently on Deezer sits
// in the middle, and the in-app favourite has no Deezer time at all.
const items = [
  { data: { id: 1, title: 'Bravo', time_add: 1_600_000_000, artist: { name: 'Zed' }, album: { title: 'Two' } }, addedAt: '2026-12-01T00:00:00Z' },
  { data: { id: 2, title: 'alpha', time_add: 1_700_000_000, artist: { name: 'anitta' }, album: { title: 'One' } }, addedAt: '2026-12-01T00:00:00Z' },
  { data: { id: 3, title: 'Charlie', time_add: 1_500_000_000, artist: { name: 'Anitta' }, album: { title: 'Funk' } }, addedAt: '2026-12-01T00:00:00Z' },
  { data: { id: 4, title: 'Delta', artist: { name: 'Mika' }, album: { title: '' } }, addedAt: '2020-01-01T00:00:00Z' },
]
const ids = (list: any[]) => list.map(t => t.id)

describe('Favorites sort (#196)', () => {
  test('newest first uses the Deezer like time, not the import order', () => {
    expect(ids(sortFavorites(items, 'added'))).toEqual([2, 1, 4, 3])
  })

  test('oldest first is the reverse', () => {
    expect(ids(sortFavorites(items, 'added-oldest'))).toEqual([3, 4, 1, 2])
  })

  test('an in-app favourite falls back to its own date', () => {
    expect(addedTime(items[3])).toBe(Date.parse('2020-01-01T00:00:00Z'))
    expect(addedTime({ data: {} })).toBe(0)
  })

  test('name sorts ignore case both ways', () => {
    expect(ids(sortFavorites(items, 'name-asc'))).toEqual([2, 1, 3, 4])
    expect(ids(sortFavorites(items, 'name-desc'))).toEqual([4, 3, 1, 2])
  })

  test('artist groups the same artist, then orders by album', () => {
    expect(ids(sortFavorites(items, 'artist'))).toEqual([3, 2, 4, 1])
  })

  test('album sorts by album title with blanks last', () => {
    expect(ids(sortFavorites(items, 'album'))).toEqual([3, 2, 1, 4])
  })

  test('the input list is left untouched', () => {
    const before = ids(items.map(i => i.data))
    sortFavorites(items, 'name-desc')
    expect(ids(items.map(i => i.data))).toEqual(before)
  })

  test('a saved value from an older version still loads', () => {
    expect(readFavoritesSort('added')).toBe('added')
    expect(readFavoritesSort('name-desc')).toBe('name-desc')
    expect(readFavoritesSort('garbage')).toBe('added')
    expect(readFavoritesSort(null)).toBe('added')
  })
})
