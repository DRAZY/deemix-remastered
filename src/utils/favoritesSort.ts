// Sorting for the Favorites screen (#196).
//
// "Date added" used to mean the order this app imported things, so songs
// liked on Deezer later landed at the bottom. Deezer sends the time each
// item was liked as `time_add` (Unix seconds); items favourited inside the
// app carry their own `addedAt`. Sorting reads those instead of list order.

export type FavoritesSort = 'added' | 'added-oldest' | 'name-asc' | 'name-desc' | 'artist' | 'album'

export const FAVORITES_SORTS: FavoritesSort[] = ['added', 'added-oldest', 'name-asc', 'name-desc', 'artist', 'album']

export interface SortableFavorite {
  data: any
  addedAt?: string
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

export function addedTime(item: SortableFavorite): number {
  const deezer = Number(item.data?.time_add)
  if (Number.isFinite(deezer) && deezer > 0) return deezer * 1000
  const local = item.addedAt ? Date.parse(item.addedAt) : NaN
  return Number.isFinite(local) ? local : 0
}

function nameOf(data: any): string {
  return String(data?.title ?? data?.name ?? '')
}

function artistOf(data: any): string {
  return String(data?.artist?.name ?? data?.creator?.name ?? data?.user?.name ?? data?.name ?? '')
}

function albumOf(data: any): string {
  return String(data?.album?.title ?? data?.title ?? '')
}

function text(a: string, b: string, descending = false): number {
  // Blank values sort last in either direction.
  if (!a && b) return 1
  if (a && !b) return -1
  return descending ? collator.compare(b, a) : collator.compare(a, b)
}

export function readFavoritesSort(saved: string | null): FavoritesSort {
  return (FAVORITES_SORTS as string[]).includes(saved ?? '') ? saved as FavoritesSort : 'added'
}

/** Returns the items' data in the chosen order. Never mutates the input. */
export function sortFavorites<T = any>(items: SortableFavorite[], order: FavoritesSort): T[] {
  const indexed = items.map((item, index) => ({ item, index }))
  const byIndex = (a: { index: number }, b: { index: number }) => a.index - b.index
  let compare: (a: { item: SortableFavorite; index: number }, b: { item: SortableFavorite; index: number }) => number

  switch (order) {
    case 'added':
      compare = (a, b) => addedTime(b.item) - addedTime(a.item) || byIndex(a, b)
      break
    case 'added-oldest':
      compare = (a, b) => addedTime(a.item) - addedTime(b.item) || byIndex(a, b)
      break
    case 'name-asc':
      compare = (a, b) => text(nameOf(a.item.data), nameOf(b.item.data)) || byIndex(a, b)
      break
    case 'name-desc':
      compare = (a, b) => text(nameOf(a.item.data), nameOf(b.item.data), true) || byIndex(a, b)
      break
    case 'artist':
      compare = (a, b) =>
        text(artistOf(a.item.data), artistOf(b.item.data)) ||
        text(albumOf(a.item.data), albumOf(b.item.data)) ||
        text(nameOf(a.item.data), nameOf(b.item.data)) ||
        byIndex(a, b)
      break
    case 'album':
      compare = (a, b) =>
        text(albumOf(a.item.data), albumOf(b.item.data)) ||
        (Number(a.item.data?.track_position) || 0) - (Number(b.item.data?.track_position) || 0) ||
        text(nameOf(a.item.data), nameOf(b.item.data)) ||
        byIndex(a, b)
      break
    default:
      compare = byIndex
  }

  return indexed.sort(compare).map(({ item }) => item.data as T)
}
