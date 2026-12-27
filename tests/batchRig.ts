// Shared test rig for #205, #213 and #233: the real server, downloader and store,
// with only the network faked.
import { mock } from 'bun:test'
import https from 'https'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { tmpdir } from 'os'
import { join } from 'path'

export const REPO = require('path').join(import.meta.dir, '..')
export const HERE = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'deemix-batch-'))
export const IMPL = REPO + '/src/stores' // where the store under test lives

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Stands in for https.get while a test sets it.
const realGet = https.get
let fakeGet: ((...args: any[]) => any) | null = null
const get = (...args: any[]) => (fakeGet ?? (realGet as any))(...args)
mock.module('https', () => ({ ...https, get, default: { ...https, get } }))
export const setGet = (f: ((...args: any[]) => any) | null) => { fakeGet = f }

/** Deezer's public API: `answer(url)` gives the JSON body for each request (always HTTP 200, as Deezer does). */
export function fakeDeezer(answer: (url: string) => any) {
  const urls: string[] = []
  setGet((url: any, a: any, b: any) => {
    const cb = typeof a === 'function' ? a : b
    urls.push(String(url))
    const req: any = Object.assign(new EventEmitter(), { destroy() {}, setTimeout() { return req } })
    const res: any = new EventEmitter()
    queueMicrotask(() => { cb(res); res.emit('data', Buffer.from(JSON.stringify(answer(String(url))))); res.emit('end') })
    return req
  })
  return urls
}

/** Qobuz's file server: every track is a three-byte file; `hold(url)` may return a promise to wait on first. */
export function fakeQobuzFiles(hold: (url: string) => Promise<void> | void = () => {}) {
  setGet((url: any, opts: any, cb: any) => {
    const req = Object.assign(new EventEmitter(), { destroy() {} })
    const res: any = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-length': '3' } })
    opts?.signal?.addEventListener?.('abort', () => res.destroy(new Error('aborted')))
    queueMicrotask(async () => { cb(res); await hold(String(url)); res.end('abc') })
    return req
  })
}

export const SETTINGS = (downloadPath: string, over: Record<string, any> = {}) => ({
  downloadPath, quality: 'FLAC', overwriteFiles: 'no', bitrateFallback: true, isrcFallback: false,
  createPlaylistFile: true, createAlbumPlaylistFile: true, m3uNameTemplate: '%playlist%',
  createPlaylistFolder: false, createArtistFolder: false, createAlbumFolder: false, createCDFolder: false,
  createPlaylistStructure: false, createSinglesStructure: false, createShortReleaseFolder: true,
  playlistFolderTemplate: '%playlist%', albumFolderTemplate: '%album%', artistFolderTemplate: '%artist%',
  trackNameTemplate: '%artist% - %title%', albumTrackTemplate: '%tracknumber% - %title%', playlistTrackTemplate: '%position% - %title%',
  saveArtwork: false, embedArtwork: false, saveLyrics: false, syncedLyrics: false, tags: {}, albumCovers: {},
  skipDuplicateTracks: false, createErrorLog: false, savePlaylistAsCompilation: false, ...over
})

/** The real server class, without a listening socket: handlers are called directly. */
export async function makeServer(settings: any) {
  const { DeemixServer } = await import(REPO + '/electron/server.ts')
  const server: any = Object.create(DeemixServer.prototype)
  server.settings = settings
  const call = async (handler: string, body: any = {}, url?: string) => {
    let sent: { status: number; body: any } = { status: 0, body: undefined }
    server.parseBody = async () => body
    server.sendJSON = (_res: any, data: any, status = 200) => { sent = { status, body: data } }
    await server[handler]({ url, headers: {} }, {}, url ? new URL(url, 'http://127.0.0.1') : undefined)
    return sent
  }
  return { server, call }
}

export async function services() {
  const { downloader } = await import(REPO + '/electron/services/downloader.ts')
  const { deezerAuth } = await import(REPO + '/electron/services/deezerAuth')
  const { qobuzAuth } = await import(REPO + '/electron/services/qobuzAuth')
  return { downloader: downloader as any, deezerAuth: deezerAuth as any, qobuzAuth: qobuzAuth as any }
}

/** Timers: waits shorter than `limit` ms run at once (retry back-off, pacing); longer ones are held for the test to fire. */
export function fastTimers(limit = 20000) {
  const real = globalThis.setTimeout
  const held: Array<{ fn: () => void; ms: number }> = []
  ;(globalThis as any).setTimeout = ((fn: any, ms = 0, ...a: any[]) => {
    if (ms >= limit) { const h = { fn: () => fn(...a), ms }; held.push(h); return real(() => {}, 0) }
    return real(fn, Math.min(ms, 1), ...a)
  }) as any
  return { held, restore: () => { globalThis.setTimeout = real }, real }
}
export const tick = (ms = 5) => new Promise(r => (globalThis as any).__realSetTimeout?.(r, ms) ?? setTimeout(r, ms))
