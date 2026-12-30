// #245: a backup of synced playlists or artists over 1 MB could not be restored, and text in a large request could
// lose characters that were split between two chunks. Real server, real sync engines, state in a temp folder.
import { afterAll, beforeAll, expect, mock, test } from 'bun:test'
import { mkdtempSync } from 'fs'
import { request } from 'http'
import { tmpdir } from 'os'
import { join } from 'path'
const TREE = join(import.meta.dir, '..') // the repository itself
const userData = mkdtempSync(join(tmpdir(), 'rc245-'))
mock.module('electron', () => ({
  app: { getPath: () => userData, getVersion: () => '0', getAppPath: () => process.cwd(), isPackaged: false, on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))
console.log = () => {}
console.error = () => {}
console.warn = () => {}

let server: any
let port = 0
const send = (path: string, method = 'GET', body?: string) =>
  new Promise<{ status: number; json: any }>((resolve) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, 'x-deemix-token': server.getApiToken(), 'Content-Type': 'application/json' } }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => { let json: any = null; try { json = JSON.parse(text) } catch {} resolve({ status: res.statusCode ?? 0, json }) })
    })
    req.on('error', () => resolve({ status: 0, json: null }))   // a refused body: the server destroys the request
    if (body) req.write(body)
    req.end()
  })

// The shapes playlistSync and artistSync keep, sized like a real large state (measure/size.ts).
let seq = 0
const id = () => String(1000000000 + (seq++ * 7919) % 2000000000)
const iso = '2026-12-01T10:00:00.000Z'
const playlist = (i: number, tracks = 300) => ({
  id: `sync_${i}`, source: 'deezer', sourcePlaylistId: id(), sourcePlaylistName: `Playlist ${i}`, sourcePlaylistUrl: '', schedule: '24h', enabled: true,
  lastSyncAt: iso, lastSyncStatus: 'success', lastSyncError: null, knownTrackIds: Array.from({ length: tracks }, id), failedTracks: [],
  totalTracksDownloaded: tracks, m3uPath: null, downloadPath: userData, createdAt: iso, origin: 'favorites', lastSeenInFavoritesAt: iso
})
const artist = (i: number, albums = 40) => ({
  id: `artist_sync_${i}`, source: 'deezer', sourceArtistId: id(), sourceArtistName: `Artist ${i}`, sourceArtistUrl: '', schedule: '24h', enabled: true,
  lastSyncAt: iso, lastSyncStatus: 'success', firstSyncCompletedAt: iso, lastSyncError: null, knownAlbumIds: Array.from({ length: albums }, id),
  failedAlbums: [], partialAlbums: [], totalAlbumsDownloaded: albums, totalTracksDownloaded: albums * 11, downloadPath: userData,
  filters: { includeAlbums: true, includeSingles: false, includeEPs: true, includeCompilations: false, includeFeatures: false, minReleaseDate: null },
  firstSyncMode: 'subscribe-forward', createdAt: iso, origin: 'favorites', lastSeenInFavoritesAt: iso
})
const MB = 1024 * 1024

beforeAll(async () => {
  const { DeemixServer } = await import(TREE + '/electron/server.ts')
  server = new DeemixServer('127.0.0.1', 30000 + Math.floor(Math.random() * 20000))
  await server.start()
  port = server.getPort()
})
afterAll(async () => {
  await send('/api/sync/playlists/restore', 'POST', JSON.stringify({ playlists: [] }))
  await send('/api/sync/artists/restore', 'POST', JSON.stringify({ artists: [] }))
  server?.stop()
})

// ---- the fix -----------------------------------------------------------------------------------------------------

test('#245 a 3.5 MB backup of 300 synced playlists (1,000 known tracks each) is restored, every entry and known id intact', async () => {
  const playlists = Array.from({ length: 300 }, (_, i) => playlist(i, 1000))
  const body = JSON.stringify({ playlists })
  expect(body.length).toBeGreaterThan(3 * MB)
  const r = await send('/api/sync/playlists/restore', 'POST', body)
  expect(r.status).toBe(200)
  expect(r.json).toMatchObject({ success: true, accepted: 300, rejected: 0 })
  const back = (await send('/api/sync/playlists')).json.playlists
  expect(back.length).toBe(300)
  expect(back[299].knownTrackIds).toEqual(playlists[299].knownTrackIds)
})

test('#245 a backup of 1,500 synced artists (2 MB, past the 500-entry bulk cap) is restored', async () => {
  const artists = Array.from({ length: 1500 }, (_, i) => artist(i))
  const body = JSON.stringify({ artists })
  expect(body.length).toBeGreaterThan(MB)
  const r = await send('/api/sync/artists/restore', 'POST', body)
  expect(r.status).toBe(200)
  expect(r.json).toMatchObject({ success: true, accepted: 1500, rejected: 0 })
  expect((await send('/api/sync/artists')).json.artists.length).toBe(1500)
})

test('#245 a playlist backup under 1 MB but with more than 500 entries is restored', async () => {
  const r = await send('/api/sync/playlists/restore', 'POST', JSON.stringify({ playlists: Array.from({ length: 600 }, (_, i) => playlist(i, 10)) }))
  expect(r.status).toBe(200)
  expect(r.json).toMatchObject({ success: true, accepted: 600 })
})

// ---- what already worked keeps working ------------------------------------------------------------------

test('a normal-size restore still works for both lists, and replaces the state', async () => {
  const p = await send('/api/sync/playlists/restore', 'POST', JSON.stringify({ playlists: [playlist(1, 5), playlist(2, 5)] }))
  expect(p.json).toMatchObject({ success: true, accepted: 2, rejected: 0 })
  expect((await send('/api/sync/playlists')).json.playlists.map((x: any) => x.id)).toEqual(['sync_1', 'sync_2'])
  const a = await send('/api/sync/artists/restore', 'POST', JSON.stringify({ artists: [artist(1, 5)] }))
  expect(a.json).toMatchObject({ success: true, accepted: 1, rejected: 0 })
  expect((await send('/api/sync/artists')).json.artists.map((x: any) => x.id)).toEqual(['artist_sync_1'])
})

test('a restore without a list is still refused', async () => {
  expect((await send('/api/sync/playlists/restore', 'POST', JSON.stringify({}))).status).toBe(400)
  expect((await send('/api/sync/artists/restore', 'POST', JSON.stringify({ artists: 'x' }))).status).toBe(400)
})

test('every other route still refuses a body over 1 MB (bulk add, settings, login)', async () => {
  const big = 'x'.repeat(MB + 10)
  const bulk = await send('/api/sync/playlists/bulk', 'POST', JSON.stringify({ playlists: [], pad: big }))
  expect(bulk.status === 0 || bulk.status >= 400).toBe(true)
  const before = (await send('/api/settings')).json
  const settings = await send('/api/settings', 'POST', JSON.stringify({ downloadPath: '/tmp/should-not-apply', pad: big }))
  expect(settings.status === 0 || settings.status >= 400).toBe(true)
  expect((await send('/api/settings')).json.downloadPath).toBe(before.downloadPath)
  const login = await send('/api/auth/login', 'POST', JSON.stringify({ arl: big }))
  expect(login.status === 0 || login.status >= 400).toBe(true)
})

test('the bulk-add 500-entry cap still holds', async () => {
  const r = await send('/api/sync/playlists/bulk', 'POST', JSON.stringify({ playlists: Array.from({ length: 501 }, () => ({ source: 'deezer', sourcePlaylistId: '1', sourcePlaylistName: 'x' })) }))
  expect(r.status).toBe(400)
})

test('a restore body past the 24 MB restore limit is refused, and the state is left alone', async () => {
  await send('/api/sync/artists/restore', 'POST', JSON.stringify({ artists: [artist(7, 1)] }))
  const r = await send('/api/sync/artists/restore', 'POST', JSON.stringify({ artists: [artist(8, 1)], pad: 'x'.repeat(24 * MB) }))
  expect(r.status === 0 || r.status >= 400).toBe(true)
  expect((await send('/api/sync/artists')).json.artists.map((x: any) => x.id)).toEqual(['artist_sync_7'])
}, 30_000)

test('#245 a 23 MB playlist backup, just under the restore limit, is restored', async () => {
  const playlists = Array.from({ length: 2000 }, (_, i) => playlist(i, 860))
  const body = JSON.stringify({ playlists })
  expect(body.length).toBeGreaterThan(22 * MB); expect(body.length).toBeLessThan(24 * MB)
  const r = await send('/api/sync/playlists/restore', 'POST', body)
  expect(r.json).toMatchObject({ success: true, accepted: 2000, rejected: 0 })
}, 60_000)

// ---- #245: text is decoded whole, so a character split across two chunks of the request survives ------------------

// The request as the server reads it, delivered in 7-byte chunks so that nearly every non-ASCII character is cut in two.
function choppedRequest(method: string, body: string) {
  const { EventEmitter } = require('events')
  const req: any = new EventEmitter(); req.method = method; req.headers = {}; req.destroy = () => {}
  const bytes = Buffer.from(body)
  setImmediate(function pump(o = 0) { if (o >= bytes.length) return req.emit('end'); req.emit('data', bytes.subarray(o, o + 7)); setImmediate(pump, o + 7) })
  return req
}
const reply = () => { const r: any = { status: 0, body: '' }; r.writeHead = (s: number) => { r.status = s }; r.setHeader = () => {}; r.end = (b: string) => { r.body = b }; return r }
const WORDS = 'Плейлист для дороги · 夜の歌 · 中文歌单 · 노래 · Ελληνικά · 🎵🎧🎶 · café'

test('#245 Cyrillic, CJK and emoji split across chunks come through a restore intact', async () => {
  const playlists = Array.from({ length: 40 }, (_, i) => ({ ...playlist(i, 3), sourcePlaylistName: `${WORDS} ${i}`, downloadPath: join(userData, `Музыка 音乐 🎵 ${i}`) }))
  const res = reply()
  await server.handleRestoreSyncPlaylists(choppedRequest('POST', JSON.stringify({ playlists })), res)
  expect(JSON.parse(res.body)).toMatchObject({ success: true, accepted: 40, rejected: 0 })
  const back = (await send('/api/sync/playlists')).json.playlists
  expect(back.map((p: any) => p.sourcePlaylistName)).toEqual(playlists.map(p => p.sourcePlaylistName))
  expect(back.map((p: any) => p.downloadPath)).toEqual(playlists.map(p => p.downloadPath))
  expect(JSON.stringify(back)).not.toContain('\uFFFD')
})

test('#245 the same holds for an ordinary route: a download folder with such a name is saved as sent', async () => {
  const folder = join(userData, `Музыка 音乐 노래 🎵`)
  require('fs').mkdirSync(folder, { recursive: true })
  const before = server.getSettings().downloadPath
  await server.handleSettings(choppedRequest('POST', JSON.stringify({ downloadPath: folder })), reply())
  expect(server.getSettings().downloadPath).toBe(folder)
  server.updateSettings({ downloadPath: before })
})
