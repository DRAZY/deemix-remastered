// Collects every page of a Deezer list (album tracks, playlist tracks, artist albums) (#205).
// Before, each loop stopped at the first page without `.data`, so a Deezer error partway through a long list (a
// rate limit, an outage) read as the end of the list: a 250-track playlist could queue 100 tracks and report
// success. Now a page that is an error, or is not a list, throws, and the caller reports the failure. Only an
// empty page or the absence of `next` ends the list.

export class DeezerListError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DeezerListError'
  }
}

export async function collectDeezerPages<T = any>(
  fetchPage: (index: number) => Promise<any>,
  opts: { batchSize?: number; maxItems?: number; startIndex?: number; label?: string } = {}
): Promise<T[]> {
  const batchSize = opts.batchSize ?? 100
  const maxItems = opts.maxItems ?? 10000
  const items: T[] = []
  for (let index = opts.startIndex ?? 0; index < maxItems; index += batchSize) {
    const page = await fetchPage(index)
    if (page?.error) {
      const what = opts.label ? `${opts.label} ` : ''
      throw new DeezerListError(`Deezer stopped answering partway through the ${what}list (${items.length} loaded): ${page.error.message || 'error'}`)
    }
    // A page must carry a data list. One without it is not an empty list: reading it as one let a broken answer
    // empty a playlist's sync record or mark an album as fully downloaded.
    if (!page || !Array.isArray(page.data)) {
      throw new DeezerListError(`Deezer sent an unreadable page of the ${opts.label ? `${opts.label} ` : ''}list (${items.length} loaded)`)
    }
    const data: T[] = page.data
    if (data.length === 0) break
    items.push(...data)
    if (!page.next) break
  }
  return items
}
