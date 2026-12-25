import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import https from 'https'
import fs from 'fs'
import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Stands in for https.get while a test sets it; other test files keep the real one.
const realGet = https.get
let fakeGet: ((...args: any[]) => any) | null = null
const get = (...args: any[]) => (fakeGet ?? (realGet as any))(...args)
mock.module('https', () => ({ ...https, get, default: { ...https, get } }))

let dir = ''
let undo: (() => void)[] = []
beforeEach(async () => {
  dir = fs.mkdtempSync(join(tmpdir(), 'deemix-keep-'))
  const { qobuzAuth } = await import('../electron/services/qobuzAuth')
  const { downloader } = await import('../electron/services/downloader')
  const q = qobuzAuth as any
  q.isLoggedIn = () => true
  const ignore = () => {}
  downloader.on('error', ignore)
  undo = [() => { delete q.isLoggedIn; delete q.getFileUrl }, () => downloader.off('error', ignore), () => downloader.clearAll()]
})
afterEach(() => { fakeGet = null; undo.forEach(f => f()); for (const f of fs.readdirSync(dir)) fs.unlinkSync(join(dir, f)); fs.rmdirSync(dir) })

/** Qobuz offers this format and its file server answers like this. */
async function qobuz(formatId: number, answer: (res: any, url: string) => void, status = 200) {
  const { qobuzAuth } = await import('../electron/services/qobuzAuth')
  ;(qobuzAuth as any).getFileUrl = async (id: any) => ({ url: `https://files.test/${id}`, formatId })
  fakeGet = (url, opts, cb) => {
    const req = Object.assign(new EventEmitter(), { destroy() {} })
    const res: any = Object.assign(new PassThrough(), { statusCode: status, headers: { 'content-length': '3' } })
    opts.signal?.addEventListener('abort', () => res.destroy(new Error('aborted')))
    queueMicrotask(() => { cb(res); answer(res, String(url)) })
    return req
  }
}

const options = (trackId: number, over = {}) => ({
  trackId, service: 'qobuz', outputPath: dir, quality: 'FLAC', overwriteMode: 'overwrite', isSingle: true,
  qobuzMeta: { id: trackId, title: 'Song', isrc: null, performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } },
  folderSettings: {}, trackTemplates: { trackNameTemplate: '%artist% - %title%' }, ...over
}) as any

async function finished(...ids: string[]) {
  const { downloader } = await import('../electron/services/downloader')
  for (let i = 0; i < 300; i++) {
    const rows = ids.map(id => downloader.getAllProgress().find(p => p.id === id)!)
    if (rows.every(r => r.status === 'completed' || r.status === 'error')) return rows
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('downloads did not finish')
}
const files = () => fs.readdirSync(dir).sort()
const read = (name: string) => fs.readFileSync(join(dir, name), 'utf8')

test('a Qobuz download that fails leaves the file that was there', async () => {
  const { downloadQobuzTrack } = await import('../electron/services/qobuzDownloader')
  const target = join(dir, 'a.flac')
  fs.writeFileSync(target, 'OLD')
  await qobuz(6, res => res.end(), 403)
  await expect(downloadQobuzTrack(1, 'flac', target)).rejects.toThrow('403')
  await qobuz(6, res => { res.write('N'); setTimeout(() => res.destroy(new Error('disk or server trouble')), 20) })
  await expect(downloadQobuzTrack(1, 'flac', target)).rejects.toThrow('trouble')
  expect(files()).toEqual(['a.flac'])
  expect(read('a.flac')).toBe('OLD')
})

test('a Qobuz download that succeeds replaces it and leaves nothing else behind', async () => {
  const { downloadQobuzTrack } = await import('../electron/services/qobuzDownloader')
  fs.writeFileSync(join(dir, 'a.flac'), 'OLD')
  await qobuz(6, res => res.end('NEW'))
  await downloadQobuzTrack(1, 'flac', join(dir, 'a.flac'))
  expect(files()).toEqual(['a.flac'])
  expect(read('a.flac')).toBe('NEW')
})

for (const [mode, expected] of [['no', { 'Artist - Song.mp3': 'OLD' }], ['rename', { 'Artist - Song (1).mp3': 'NEW', 'Artist - Song.mp3': 'OLD' }], ['overwrite', { 'Artist - Song.mp3': 'NEW' }]] as const) {
  test(`FLAC delivered as MP3 follows the "${mode}" setting for an existing MP3`, async () => {
    const { downloader } = await import('../electron/services/downloader')
    fs.writeFileSync(join(dir, 'Artist - Song.mp3'), 'OLD')
    await qobuz(5, res => res.end('NEW'))
    const [row] = await finished(await downloader.download(options(11, { overwriteMode: mode })))
    expect(row.status).toBe('completed')
    expect(files()).toEqual(Object.keys(expected))
    // Tags are written around the audio, so look for it rather than compare.
    for (const [name, audio] of Object.entries(expected)) expect(read(name)).toContain(audio)
  })
}

test('two tracks with the same file name take turns instead of writing over each other', async () => {
  const { downloader } = await import('../electron/services/downloader')
  let active = 0, most = 0
  await qobuz(5, res => { most = Math.max(most, ++active); setTimeout(() => { active--; res.end('NEW') }, 40) })
  const rows = await finished(await downloader.download(options(21, { quality: 'MP3_320' })), await downloader.download(options(22, { quality: 'MP3_320' })))
  expect(rows.map(r => r.status)).toEqual(['completed', 'completed'])
  expect(most).toBe(1)
  expect(files()).toEqual(['Artist - Song.mp3'])
})

test('with "rename" both are kept', async () => {
  const { downloader } = await import('../electron/services/downloader')
  await qobuz(5, res => setTimeout(() => res.end('NEW'), 40))
  const o = { quality: 'MP3_320', overwriteMode: 'rename' }
  await finished(await downloader.download(options(31, o)), await downloader.download(options(32, o)))
  expect(files()).toEqual(['Artist - Song (1).mp3', 'Artist - Song.mp3'])
})
