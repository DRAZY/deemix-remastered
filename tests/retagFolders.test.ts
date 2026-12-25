import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import https from 'https'
import fs from 'fs'
import { EventEmitter } from 'events'
import NodeID3 from 'node-id3'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Stands in for https.get while a test sets it; other test files keep the real one.
const realGet = https.get
let fakeGet: ((...args: any[]) => any) | null = null
const get = (...args: any[]) => (fakeGet ?? (realGet as any))(...args)
mock.module('https', () => ({ ...https, get, default: { ...https, get } }))

// "one" (ISRC SHARED) is on First Album and also on Greatest Hits. Deezer's ISRC
// lookup only ever returns its single.
const artist = { name: 'x' }
const albums: Record<number, any> = { 11: { id: 11, title: 'First Album', artist }, 99: { id: 99, title: 'Greatest Hits', artist }, 5: { id: 5, title: 'One (Single)', artist } }
const songs: Record<number, any> = {
  1: { id: 1, title: 'one', isrc: 'SHARED', track_position: 1, album: albums[5], artist },
  110: { id: 110, title: 'one', isrc: 'SHARED', track_position: 3, album: albums[11], artist },
  111: { id: 111, title: 'f', isrc: 'F1', track_position: 4, album: albums[11], artist },
  900: { id: 900, title: 'one', isrc: 'SHARED', track_position: 17, album: albums[99], artist },
  901: { id: 901, title: 'h', isrc: 'H1', track_position: 1, album: albums[99], artist }
}
function deezer(url: string) {
  const isrc = url.match(/isrc:(\w+)/)?.[1]
  if (isrc) return isrc === 'SHARED' ? songs[1] : isrc.startsWith('H') ? songs[901] : songs[111]
  const tracks = url.match(/album\/(\d+)\/tracks/)
  if (tracks) return { data: Object.values(songs).filter(s => s.album.id === Number(tracks[1])) }
  const [, kind, id] = url.match(/(track|album)\/(\d+)/)!
  return kind === 'track' ? songs[Number(id)] : albums[Number(id)]
}

let root = '', files: string[] = []
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'deemix-retag-'))
  files = []
  fakeGet = (url, _opts, cb) => {
    const res = new EventEmitter()
    queueMicrotask(() => { cb(res); res.emit('data', JSON.stringify(deezer(String(url)))); res.emit('end') })
    return Object.assign(new EventEmitter(), { destroy() {} })
  }
})
afterEach(() => {
  fakeGet = null
  for (const f of files) fs.unlinkSync(f)
  for (const d of [...new Set(files.map(f => dirname(f)))].filter(d => d !== root)) fs.rmdirSync(d)
  fs.rmdirSync(root)
})
function song(folder: string, name: string, album: string, ISRC: string) {
  const file = join(root, folder, name)
  fs.mkdirSync(dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.alloc(2000))
  NodeID3.write({ title: name, album, ISRC, trackNumber: '0' } as any, file)
  files.push(file)
  return file
}
/** Album and track number a file would get when `folder` is retagged. */
async function retagged(file: string, folder: string) {
  const { DeemixServer } = await import('../electron/server')
  let result: any
  const server: any = Object.assign(Object.create(DeemixServer.prototype), {
    parseBody: async () => ({ path: file, folder, fields: { album: true, trackNumber: true }, dryRun: true }),
    sendJSON: (_res: any, body: any) => { result = body }
  })
  await server.handleRetagFile({ method: 'POST' }, {})
  const to = (field: string) => result.changes.find((c: any) => c.field === field)?.to
  return [to('album') ?? 'unchanged', to('trackNumber')]
}

test('retagging a music folder keeps each song on the album of its own folder', async () => {
  for (let i = 0; i < 5; i++) song('Hits', `${i}.mp3`, 'Greatest Hits', `H${i}`)
  song('First', 'two.mp3', 'First Album', 'F1')
  expect(await retagged(song('First', 'one.mp3', 'First Album', 'SHARED'), root)).toEqual(['unchanged', '3'])
})

test('an album folder still corrects a song tagged with its single', async () => {
  for (let i = 1; i < 4; i++) song('First', `${i}.mp3`, 'First Album', 'F1')
  expect(await retagged(song('First', 'one.mp3', 'One (Single)', 'SHARED'), join(root, 'First'))).toEqual(['First Album', '3'])
})

test('in a folder of mixed songs, each one keeps its own album', async () => {
  for (let i = 0; i < 2; i++) song('Mix', `${i}.mp3`, 'Greatest Hits', `H${i}`)
  song('Mix', 'two.mp3', 'First Album', 'F1')
  song('Mix', 'three.mp3', 'Something Else', 'F1')
  expect(await retagged(song('Mix', 'one.mp3', 'First Album', 'SHARED'), root)).toEqual(['unchanged', '3'])
})
