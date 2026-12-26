import { describe, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'
import { genresFrom, lookupAlbumInfo } from '../electron/services/albumLookup'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// #220: single-track downloads lost RELEASETYPE, LABEL, BARCODE and GENRE when Deezer refused the album lookup,
// because the refusal body was read as an album with no details and cached for the session.
const album = {
  id: 302127, title: 'Discovery', upc: '724384960650', label: 'Parlophone (France)', record_type: 'album',
  explicit_content_lyrics: 0, artist: { name: 'Daft Punk' }, genres: { data: [{ name: 'Electro' }, { name: 'All' }] }
}
const quota = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }
const noSleep = async () => {}

function answers(...replies: any[]) {
  const calls: string[] = []
  const getJson = async (url: string) => {
    calls.push(url)
    const r = replies.shift()
    if (r instanceof Error) throw r
    return r
  }
  return { getJson, calls }
}

describe('album lookup (#220)', () => {
  test('a refused request is retried and the details still arrive', async () => {
    const { getJson, calls } = answers(quota, quota, album)
    const info = await lookupAlbumInfo('302127', getJson, { sleep: noSleep })
    expect(calls.length).toBe(3)
    expect(info).toEqual({ explicit: false, artist: 'Daft Punk', isCompilation: false, recordType: 'album', upc: '724384960650', label: 'Parlophone (France)' })
  })

  test('a network error is retried too', async () => {
    const { getJson } = answers(new Error('ECONNRESET'), album)
    expect((await lookupAlbumInfo('302127', getJson, { sleep: noSleep })).recordType).toBe('album')
  })

  test('a lookup that keeps failing throws instead of returning empty details', async () => {
    const { getJson, calls } = answers(quota, quota, quota, quota)
    await expect(lookupAlbumInfo('302127', getJson, { sleep: noSleep })).rejects.toThrow('Quota limit exceeded')
    expect(calls.length).toBe(4)
  })

  test('an album Deezer does not have is not retried', async () => {
    const { getJson, calls } = answers({ error: { type: 'DataException', message: 'no data', code: 800 } }, album)
    await expect(lookupAlbumInfo('1', getJson, { sleep: noSleep })).rejects.toThrow('Album not found')
    expect(calls.length).toBe(1)
  })

  test('pauses grow between attempts', async () => {
    const waits: number[] = []
    const { getJson } = answers(quota, quota, quota, album)
    await lookupAlbumInfo('302127', getJson, { sleep: async (ms) => { waits.push(ms) } })
    expect(waits).toEqual([1000, 2000, 4000])
  })

  test('genres skip the "All" placeholder', () => {
    expect(genresFrom(album)).toEqual(['Electro'])
    expect(genresFrom(quota)).toEqual([])
  })
})

describe('downloader album cache (#220)', () => {
  test('a failed lookup is not cached, so the next track of the album asks again', async () => {
    const { downloader } = await import('../electron/services/downloader')
    const d = downloader as any
    const replies: any[] = [quota, quota, quota, quota, album]
    d.getPublicJson = async () => replies.shift()
    d.albumInfoCache.clear()
    await expect(d.albumInfoFor('302127', { sleep: noSleep })).rejects.toThrow('Quota limit exceeded')
    expect(d.albumInfoCache.has('302127')).toBe(false)
    expect((await d.albumInfoFor('302127', { sleep: noSleep })).recordType).toBe('album')
    expect(d.albumInfoCache.has('302127')).toBe(true)
  })

  test('genres come through after a refusal', async () => {
    const { downloader } = await import('../electron/services/downloader')
    const d = downloader as any
    const replies: any[] = [quota, album]
    d.getPublicJson = async () => replies.shift()
    const realTimeout = globalThis.setTimeout
    ;(globalThis as any).setTimeout = (fn: () => void) => realTimeout(fn, 0)
    try {
      expect(await d.fetchGenresFromPublicApi(302127)).toEqual(['Electro'])
    } finally {
      ;(globalThis as any).setTimeout = realTimeout
    }
  })
})
