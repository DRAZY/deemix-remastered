import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { EventEmitter } from 'events'
import * as https from 'https'
import { tmpdir } from 'os'
import { join } from 'path'
import { genresFrom, lookupAlbumInfo } from '../electron/services/albumLookup'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// #220: single-track downloads lost RELEASETYPE, LABEL, BARCODE and GENRE when Deezer refused the album lookup,
// because the refusal body (HTTP 200) was read as an album with no details and cached for the session.
const album = {
  id: 302127, title: 'Discovery', upc: '724384960650', label: 'Parlophone (France)', record_type: 'album',
  explicit_content_lyrics: 0, artist: { name: 'Daft Punk' }, genres: { data: [{ name: 'Electro' }, { name: 'All' }] }
}
const quota = { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } }

// Answers https.get with the given bodies in turn, the way Deezer does: always HTTP 200.
function fakeDeezer(...bodies: any[]) {
  const urls: string[] = []
  const spy = spyOn(https, 'get').mockImplementation(((url: string, _opts: any, cb: (res: any) => void) => {
    urls.push(String(url))
    const req: any = new EventEmitter()
    req.destroy = () => {}
    const res: any = new EventEmitter()
    queueMicrotask(() => {
      cb(res)
      res.emit('data', JSON.stringify(bodies.shift() ?? quota))
      res.emit('end')
    })
    return req
  }) as any)
  return { urls, spy }
}

let restore: (() => void) | undefined
afterEach(() => { restore?.(); restore = undefined })

describe('album details for single tracks (#220)', () => {
  test('a refusal is retried through the shared client and the tags still arrive', async () => {
    const { urls, spy } = fakeDeezer(quota, album)
    restore = () => spy.mockRestore()
    const { downloader } = await import('../electron/services/downloader')
    const d = downloader as any
    d.albumInfoCache.clear()
    const info = await d.albumInfoFor('302127')
    expect(urls.length).toBe(2)
    expect(info).toEqual({ explicit: false, artist: 'Daft Punk', isCompilation: false, recordType: 'album', upc: '724384960650', label: 'Parlophone (France)' })
  }, 15000)

  test('a lookup that keeps failing is not cached, so the next track asks again', async () => {
    const { downloader } = await import('../electron/services/downloader')
    const d = downloader as any
    const replies: any[] = [new Error('Quota limit exceeded'), album]
    d.getPublicJson = async () => { const r = replies.shift(); if (r instanceof Error) throw r; return r }
    try {
      d.albumInfoCache.clear()
      await expect(d.albumInfoFor('302127')).rejects.toThrow('Quota limit exceeded')
      expect(d.albumInfoCache.has('302127')).toBe(false)
      expect((await d.albumInfoFor('302127')).recordType).toBe('album')
      expect(d.albumInfoCache.has('302127')).toBe(true)
    } finally {
      delete d.getPublicJson
    }
  })

  test('genres come through after a refusal', async () => {
    const { urls, spy } = fakeDeezer(quota, album)
    restore = () => spy.mockRestore()
    const { downloader } = await import('../electron/services/downloader')
    expect(await (downloader as any).fetchGenresFromPublicApi(302127)).toEqual(['Electro'])
    expect(urls.length).toBe(2)
  }, 15000)

  test('an answer without an album is an error, never empty details', async () => {
    await expect(lookupAlbumInfo('1', async () => quota)).rejects.toThrow('Quota limit exceeded')
    await expect(lookupAlbumInfo('1', async () => null)).rejects.toThrow('empty answer')
    await expect(lookupAlbumInfo('1', async () => ({}))).rejects.toThrow('no album')
  })

  test('genres skip the "All" placeholder', () => {
    expect(genresFrom(album)).toEqual(['Electro'])
    expect(genresFrom(quota)).toEqual([])
  })
})
