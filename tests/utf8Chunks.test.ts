import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { EventEmitter } from 'events'
import * as https from 'https'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Deezer answers were read by adding each network chunk to a string. A character whose bytes were split between
// two chunks came out as "���", so non-Latin titles were garbled in retag lookups and the shared Deezer client.

let spy: any
afterEach(() => spy?.mockRestore())

/** Serve each body split so that the multi-byte character straddles two chunks. */
function serveSplit(bodies: Record<string, object>) {
  spy = spyOn(https, 'get').mockImplementation(((url: string, _o: any, cb: (res: any) => void) => {
    const body = Buffer.from(JSON.stringify(bodies[new URL(String(url)).pathname] ?? {}), 'utf8')
    const at = body.indexOf(Buffer.from('試', 'utf8')) + 1 // inside the 3-byte character
    const req: any = new EventEmitter(); req.destroy = () => {}
    const res: any = new EventEmitter()
    queueMicrotask(() => {
      cb(res)
      if (at > 0) { res.emit('data', body.subarray(0, at)); res.emit('data', body.subarray(at)) } else res.emit('data', body)
      res.emit('end')
    })
    return req
  }) as any)
}

test('the shared Deezer client keeps a character split between chunks', async () => {
  serveSplit({ '/album/1': { id: 1, title: '試聴' } })
  const { fetchDeezerPublicJson } = await import('../electron/services/deezerPublicApi')
  const album: any = await fetchDeezerPublicJson('https://api.deezer.com/album/1')
  expect(album.title).toBe('試聴')
})

test('retag lookups keep a character split between chunks', async () => {
  serveSplit({ '/track/isrc:JPX000000001': { id: 9, title: '試聴', isrc: 'JPX000000001', artist: { name: 'A' }, album: {} } })
  const { resolveByIsrc } = await import('../electron/services/retagger')
  const meta: any = await resolveByIsrc('JPX000000001')
  expect(meta.title).toBe('試聴')
})

test('text chunks are joined as text, so an emoji split between two text chunks survives', async () => {
  const { joinChunks } = await import('../electron/services/deezerPublicApi')
  const s = '{"title":"🎵 Song"}'
  const cut = s.indexOf('🎵') + 1 // between the two halves of the emoji
  expect(JSON.parse(joinChunks([s.slice(0, cut), s.slice(cut)])).title).toBe('🎵 Song')
  const b = Buffer.from(s, 'utf8')
  expect(JSON.parse(joinChunks([b.subarray(0, 12), b.subarray(12)])).title).toBe('🎵 Song')
})

test('an empty byte chunk does not stop text chunks joining as text', async () => {
  const { joinChunks } = await import('../electron/services/deezerPublicApi')
  const s = '{"title":"🎵"}'
  const cut = s.indexOf('🎵') + 1
  expect(JSON.parse(joinChunks([Buffer.alloc(0), s.slice(0, cut), s.slice(cut)])).title).toBe('🎵')
})
