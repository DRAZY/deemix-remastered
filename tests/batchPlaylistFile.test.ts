// #213 "Create a playlist file for Link Analyzer downloads": with "Create playlist file" on, a converted playlist
// downloaded from the Link Analyzer got its songs but no .m3u8. The Link Analyzer sends a named batch to one of
// three handlers (Deezer, Qobuz, both). Real handlers, real downloader, real files in a temp folder.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'fs'
import { tmpdir } from 'os'
import { isAbsolute, join } from 'path'
import { SETTINGS, fakeQobuzFiles, fastTimers, makeServer, services, setGet } from './batchRig'

let dir = ''
let undo: Array<() => void> = []
let timers: ReturnType<typeof fastTimers>
const wait = (ms: number) => new Promise(r => timers.real(r, ms))

beforeEach(async () => {
  dir = fs.mkdtempSync(join(tmpdir(), 'b213-'))
  timers = fastTimers()
  const { downloader, deezerAuth, qobuzAuth } = await services()
  qobuzAuth.isLoggedIn = () => true
  deezerAuth.isLoggedIn = () => true
  qobuzAuth.getFileUrl = async (id: any) => ({ url: `https://files.test/${id}`, formatId: 6 })
  qobuzAuth.getTrack = async (id: any) => ({ id, title: `Song ${id}`, isrc: null, duration: 100, performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } })
  const ignore = () => {}
  downloader.on('error', ignore)
  undo = [() => { for (const k of ['isLoggedIn', 'getFileUrl', 'getTrack']) delete qobuzAuth[k]; delete deezerAuth.isLoggedIn },
    () => downloader.off('error', ignore), () => downloader.clearAll(), () => timers.restore(), () => setGet(null)]
})
afterEach(() => { undo.forEach(f => f()); fs.rmSync(dir, { recursive: true, force: true }) })

async function finished(ids: string[]) {
  const { downloader } = await services()
  for (let i = 0; i < 400; i++) {
    const rows = ids.map(id => downloader.getAllProgress().find((p: any) => p.id === id))
    if (rows.every((r: any) => r && (r.status === 'completed' || r.status === 'error'))) return rows
    await wait(10)
  }
  throw new Error('downloads did not finish')
}
const m3u = (name = 'Mix.m3u8', folder = dir) => fs.existsSync(join(folder, name)) ? fs.readFileSync(join(folder, name), 'utf8') : null
const entries = (text: string | null) => (text || '').split('\n').filter(l => l && !l.startsWith('#'))

// ---- the reported failure -------------------------------------------------------------------------------------

test('#213 a Qobuz Link Analyzer batch writes its playlist file, in playlist order', async () => {
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [11, 12, 13], playlistName: 'Mix' })
  expect(sent.status).toBe(200)
  await finished(sent.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '002 - Song 12.flac', '003 - Song 13.flac'])
})

test('#213 a "both services" batch writes its playlist file (its Qobuz tracks, end to end)', async () => {
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleMixedBatchDownload', { tracks: [{ id: 21, service: 'qobuz' }, { id: 22, service: 'qobuz' }], playlistName: 'Mix' })
  expect(sent.status).toBe(200)
  await finished(sent.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 21.flac', '002 - Song 22.flac'])
})

test('#213 with playlist folders on, the file lands in the playlist folder beside the songs', async () => {
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir, { createPlaylistFolder: true }))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })
  await finished(sent.body.ids)
  expect(entries(m3u('Mix.m3u8', join(dir, 'Mix')))).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
})

// The Deezer download itself needs Deezer; what the handlers decide is which playlist file each track reports to.
test('#213 Deezer and mixed batches put every track on one registered playlist file', async () => {
  const { downloader } = await services()
  const real = downloader.download
  const queued: any[] = []
  downloader.download = async (o: any) => { queued.push(o); return `id${queued.length}` }
  undo.push(() => { downloader.download = real })
  const { call } = await makeServer(SETTINGS(dir))
  for (const [handler, body] of [
    ['handleDownloadBatch', { trackIds: [1, 2, 3], playlistName: 'Mix' }],
    ['handleMixedBatchDownload', { tracks: [{ id: 1, service: 'deezer' }, { id: 2, service: 'qobuz' }, { id: 3, service: 'deezer' }], playlistName: 'Mix' }],
  ] as const) {
    queued.length = 0
    expect((await call(handler, body)).status).toBe(200)
    const ids = queued.map(o => o._m3uTrackerId)
    expect(ids.every(id => typeof id === 'string' && id === ids[0])).toBe(true)
    const tracker = downloader.playlistM3UTracker.get(ids[0])
    expect(tracker && { name: tracker.playlistName, total: tracker.totalTracks, dir: tracker.outputDir }).toEqual({ name: 'Mix', total: 3, dir })
    expect(queued.map(o => o.playlistPosition)).toEqual([1, 2, 3])
  }
})

test('#213 the setting is respected: no playlist file when "Create playlist file" is off, or the batch has no name', async () => {
  fakeQobuzFiles()
  const off = await makeServer(SETTINGS(dir, { createPlaylistFile: false }))
  await finished((await off.call('handleQobuzDownloadBatch', { trackIds: [11], playlistName: 'Mix' })).body.ids)
  const { call } = await makeServer(SETTINGS(dir))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [12] })).body.ids)
  expect(fs.readdirSync(dir).filter(f => f.endsWith('.m3u8'))).toEqual([])
})

// ---- what the earlier attempts broke (reviews: two HIGH, one MEDIUM, one LOW) ----------------------------------

test('#213 a batch never replaces a playlist file that is already there, whatever it downloaded', async () => {
  fakeQobuzFiles()
  const old = '#EXTM3U\n001 - Song 11.flac\n002 - Song 12.flac\n'
  fs.writeFileSync(join(dir, 'Mix.m3u8'), old)
  const { call } = await makeServer(SETTINGS(dir))
  // The same playlist converted again with fewer matches: every song that was sent downloads.
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [14], playlistName: 'Mix' })).body.ids)
  expect(m3u()).toBe(old)
  // And again with more.
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12, 13], playlistName: 'Mix' })).body.ids)
  expect(m3u()).toBe(old)
})

test('#213 playlist folders on, every song already there: a playlist file in the download folder itself is not touched', async () => {
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir, { createPlaylistFolder: true }))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  const inFolder = m3u('Mix.m3u8', join(dir, 'Mix'))
  expect(entries(inFolder)).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
  fs.writeFileSync(join(dir, 'Mix.m3u8'), 'PERSONAL')                           // someone's own playlist, same name
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  expect(m3u()).toBe('PERSONAL')
  expect(m3u('Mix.m3u8', join(dir, 'Mix'))).toBe(inFolder)
})

test('#213 songs that are already on disk: the first playlist file still lands beside them, in the playlist folder', async () => {
  fakeQobuzFiles()
  const before = await makeServer(SETTINGS(dir, { createPlaylistFolder: true, createPlaylistFile: false }))
  await finished((await before.call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  const { call } = await makeServer(SETTINGS(dir, { createPlaylistFolder: true }))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  expect(entries(m3u('Mix.m3u8', join(dir, 'Mix')))).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
  expect(fs.readdirSync(dir)).toEqual(['Mix'])
})

test('#213 a playlist folder named with %date%: the file is in the folder the songs are in', async () => {
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir, { createPlaylistFolder: true, playlistFolderTemplate: '%playlist% %date%' }))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [15], playlistName: 'Mix' })).body.ids)
  const folders = fs.readdirSync(dir)
  expect(folders.length).toBe(1)
  expect(folders[0]).toMatch(/^Mix \d{4}-\d\d-\d\d$/)
  expect(fs.readdirSync(join(dir, folders[0])).sort()).toEqual(['001 - Song 15.flac', 'Mix.m3u8'])
})

test('#213 a slow song: the file waits for it, is never cut short by the 30-second quiet timer, and lists every song', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  fakeQobuzFiles(url => url.endsWith('/12') ? gate : undefined)                 // the second song is slow
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })
  await finished([sent.body.ids[0]])
  timers.held.forEach(h => h.fn())                                              // any amount of quiet time passes
  expect(m3u()).toBe(null)
  release()
  await finished(sent.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
})

// Pausing fails a Qobuz song that is mid-transfer (that is #231, not this). A song still waiting in the queue stays
// waiting, and the file must wait with it.
test('#213 a paused batch: nothing is written while a song still waits, and the file comes when the batch ends', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  fakeQobuzFiles(url => url.endsWith('/12') ? gate : undefined)
  const { downloader } = await services()
  downloader.setMaxConcurrent(1)
  undo.push(() => downloader.setMaxConcurrent(5))
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [11, 12, 13], playlistName: 'Mix' })
  await finished([sent.body.ids[0]])
  downloader.pauseQueue()                                                       // 12 is mid-transfer, 13 still waits
  await wait(30)
  timers.held.forEach(h => h.fn())                                              // any amount of quiet time passes
  expect(m3u()).toBe(null)
  release()
  downloader.resumeQueue()
  await finished(sent.body.ids)
  const list = entries(m3u())
  expect(list[0]).toBe('001 - Song 11.flac')
  expect(list[list.length - 1]).toBe('003 - Song 13.flac')
})

// Review of the build: a partial file from an interrupted batch could never be replaced, because a batch never
// replaces a file. So an interrupted batch writes none.
test('#213 a batch cancelled part-way writes no file, and queued again it writes the whole list', async () => {
  const { downloader } = await services()
  let stuck = true
  fakeQobuzFiles(url => url.endsWith('/13') && stuck ? new Promise<void>(() => {}) : undefined)   // the third never arrives
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [11, 12, 13], playlistName: 'Mix' })
  await finished(sent.body.ids.slice(0, 2))
  downloader.cancelDownload(sent.body.ids[2])
  await finished(sent.body.ids)
  expect(m3u()).toBe(null)
  expect(downloader.playlistM3UTracker.size).toBe(0)
  stuck = false
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12, 13], playlistName: 'Mix' })).body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '002 - Song 12.flac', '003 - Song 13.flac'])
})

test('#213 Clear All part-way through a batch writes no file, and the batch queued again writes the whole list', async () => {
  const { downloader } = await services()
  let stuck = true
  fakeQobuzFiles(url => url.endsWith('/12') && stuck ? new Promise<void>(() => {}) : undefined)
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })
  await finished([sent.body.ids[0]])
  downloader.clearAll()
  await wait(30)
  expect(m3u()).toBe(null)
  stuck = false
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
})

test('#213 a batch with a failed track writes the songs it got; with a file already there it writes nothing', async () => {
  const { qobuzAuth } = await services()
  const getFileUrl = qobuzAuth.getFileUrl
  qobuzAuth.getFileUrl = async (id: any) => { if (String(id) === '12') throw new Error('Qobuz: track not available'); return getFileUrl(id) }
  fakeQobuzFiles()
  fs.writeFileSync(join(dir, 'Mix.m3u8'), 'ORIGINAL')
  const { call } = await makeServer(SETTINGS(dir))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  expect(m3u()).toBe('ORIGINAL')
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Other' })).body.ids)
  expect(entries(m3u('Other.m3u8'))).toEqual(['001 - Song 11.flac'])
})

// ---- unchanged on purpose -------------------------------------------------------------------------------------

test('#213 a Qobuz playlist download still writes its playlist file as before', async () => {
  fakeQobuzFiles()
  const { qobuzAuth } = await services()
  qobuzAuth.getPlaylist = async () => ({ name: 'Mix', owner: { name: 'Me' }, tracks: { items: [11, 12].map(id => ({ id, title: `Song ${id}`, isrc: null, duration: 100, performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } })) } })
  undo.push(() => { delete qobuzAuth.getPlaylist })
  fs.writeFileSync(join(dir, 'Mix.m3u8'), 'ORIGINAL')
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadAlbum', { playlistId: '77' })
  await finished(sent.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
})

// The rule above is for Link Analyzer batches only. A playlist download keeps the behaviour it had (it rewrites its
// file with what it got); changing that is outside #213.
test('#213 a Qobuz playlist download with a failed track still rewrites its playlist file, as before', async () => {
  const { qobuzAuth } = await services()
  const getFileUrl = qobuzAuth.getFileUrl
  qobuzAuth.getFileUrl = async (id: any) => { if (String(id) === '12') throw new Error('Qobuz: track not available'); return getFileUrl(id) }
  qobuzAuth.getPlaylist = async () => ({ name: 'Mix', owner: { name: 'Me' }, tracks: { items: [11, 12].map(id => ({ id, title: `Song ${id}`, isrc: null, duration: 100, performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } })) } })
  undo.push(() => { delete qobuzAuth.getPlaylist })
  fakeQobuzFiles()
  fs.writeFileSync(join(dir, 'Mix.m3u8'), 'ORIGINAL')
  const { call } = await makeServer(SETTINGS(dir))
  await finished((await call('handleQobuzDownloadAlbum', { playlistId: '77' })).body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac'])
})

// ---- the batch tracker's own rules ----------------------------------------------------------------------------

test('#213 the same song twice in a batch is listed twice, at both places', async () => {
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 11, 12], playlistName: 'Mix' })).body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '001 - Song 11.flac', '003 - Song 12.flac'])
})

test('#213 a batch is not done until every song it was told to expect has been queued and has ended', async () => {
  fakeQobuzFiles()
  const { downloader } = await services()
  const { server } = await makeServer(SETTINGS(dir))
  const id = server.registerBatchPlaylistFile('Mix', 2)
  const song = (trackId: number, position: number) => server.buildQobuzDownloadOptions(trackId, { playlistName: 'Mix', playlistPosition: position, m3uTrackerId: id })
  await finished([await downloader.download(song(11, 1))])
  expect(m3u()).toBe(null)                                                      // one of two: not yet
  await finished([await downloader.download(song(12, 2))])
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '002 - Song 12.flac'])
})

test('#213 a song skipped because the library already has it elsewhere does not drag the playlist file to that folder', async () => {
  fakeQobuzFiles()
  const { qobuzAuth } = await services()
  const { libraryIndex } = await import(join(import.meta.dir, '..', 'electron', 'services', 'libraryIndex'))
  fs.mkdirSync(join(dir, 'Other'))
  fs.writeFileSync(join(dir, 'Other', 'old.flac'), 'abc')
  await (libraryIndex as any).ensureLoaded()
  ;(libraryIndex as any).add('QB0000000011', join(dir, 'Other', 'old.flac'))
  const getTrack = qobuzAuth.getTrack
  qobuzAuth.getTrack = async (tid: any) => ({ ...(await getTrack(tid)), isrc: String(tid) === '11' ? 'QB0000000011' : null })
  const { call } = await makeServer(SETTINGS(dir, { createPlaylistFolder: true, skipDuplicateTracks: true }))
  await finished((await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })).body.ids)
  expect(fs.readdirSync(join(dir, 'Other'))).toEqual(['old.flac'])
  expect(entries(m3u('Mix.m3u8', join(dir, 'Mix'))).length).toBe(2)
  expect(entries(m3u('Mix.m3u8', join(dir, 'Mix')))[1]).toBe('002 - Song 12.flac')
})

// The queue gives a song that is already being fetched the job it has, and that job reports only to the playlist
// it was first queued for. The other batch still waits for it, and lists it at its own place from where it landed.
test('#213 a batch sharing a song another download is already fetching lists that song too, once it finishes', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  fakeQobuzFiles(url => url.endsWith('/12') ? gate : undefined)
  const { call } = await makeServer(SETTINGS(dir))
  const first = await call('handleQobuzDownloadBatch', { trackIds: [12], playlistName: 'First' })
  const mix = await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })
  expect(mix.body.ids[1]).toBe(first.body.ids[0])                               // one job for song 12
  await finished([mix.body.ids[0]])
  expect(m3u()).toBe(null)                                                      // song 12 is still coming
  release()
  await finished(mix.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac', '001 - Song 12.flac'])  // song 12 by the name First gave its file
  expect(entries(m3u('First.m3u8'))).toEqual(['001 - Song 12.flac'])
  const { downloader } = await services()
  expect(downloader.playlistM3UTracker.size).toBe(0)
})

test('#213 the same when the shared song fails', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  const { downloader, qobuzAuth } = await services()
  const getFileUrl = qobuzAuth.getFileUrl
  qobuzAuth.getFileUrl = async (id: any) => { if (String(id) === '12') { await gate; throw new Error('Qobuz: track not available') } return getFileUrl(id) }
  fakeQobuzFiles()
  const { call } = await makeServer(SETTINGS(dir))
  await call('handleQobuzDownloadBatch', { trackIds: [12], playlistName: 'First' })
  const mix = await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Mix' })
  await finished([mix.body.ids[0]])
  expect(m3u()).toBe(null)
  release()
  await finished(mix.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac'])
  expect(downloader.playlistM3UTracker.size).toBe(0)
})

test('#213 a batch whose every song another download is already fetching still gets its playlist file', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  fakeQobuzFiles(url => url.endsWith('/12') ? gate : undefined)
  const { call } = await makeServer(SETTINGS(dir))
  await call('handleQobuzDownloadBatch', { trackIds: [12], playlistName: 'First' })
  const mix = await call('handleQobuzDownloadBatch', { trackIds: [12], playlistName: 'Mix' })
  release()
  await finished(mix.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 12.flac'])
  expect(entries(m3u('First.m3u8'))).toEqual(['001 - Song 12.flac'])
})

test('#213 a download from the other service that only shares the number is waited for but not listed', async () => {
  const { downloader } = await services()
  downloader.pauseQueue()                                                       // nothing starts
  const { call } = await makeServer(SETTINGS(dir))
  const deezer = await call('handleDownloadBatch', { trackIds: [17], playlistName: 'Deezer list' })
  const mix = await call('handleQobuzDownloadBatch', { trackIds: [17], playlistName: 'Mix' })
  expect(mix.body.ids[0]).toBe(deezer.body.ids[0])                              // the queue gave the Qobuz song the Deezer job
  // The Deezer download ends. Stood in for by hand: this rig has no Deezer file server.
  const p = downloader.getAllProgress().find((x: any) => x.id === deezer.body.ids[0])
  downloader.downloadQueue = []
  p.status = 'completed'; p.path = join(dir, 'a deezer song.mp3')
  downloader.emit('complete', p)
  expect(m3u()).toBe(null)
  expect(Array.from(downloader.playlistM3UTracker.values()).some((t: any) => t.playlistName === 'Mix')).toBe(false)
})

test('#213 a repeated song is listed at both places even when it is the last to finish', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  fakeQobuzFiles(url => url.endsWith('/11') ? gate : undefined)
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadBatch', { trackIds: [12, 11, 11], playlistName: 'Mix' })
  await finished([sent.body.ids[0]])
  release()
  await finished(sent.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 12.flac', '002 - Song 11.flac', '002 - Song 11.flac'])
})

// ---- unchanged on purpose: these two rules are for Link Analyzer batches only -----------------------------------
const qobuzPlaylist = async () => {
  const { qobuzAuth } = await services()
  qobuzAuth.getPlaylist = async () => ({ name: 'Mix', owner: { name: 'Me' }, tracks: { items: [11, 12].map(id => ({ id, title: `Song ${id}`, isrc: null, duration: 100, performer: { name: 'Artist' }, album: { title: 'Album', image: {}, artist: { name: 'Artist' } } })) } })
  undo.push(() => { delete qobuzAuth.getPlaylist })
}

test('#213 a playlist download with a cancelled song still writes its file, as before', async () => {
  await qobuzPlaylist()
  const { downloader } = await services()
  fakeQobuzFiles(url => url.endsWith('/12') ? new Promise<void>(() => {}) : undefined)
  const { call } = await makeServer(SETTINGS(dir))
  const sent = await call('handleQobuzDownloadAlbum', { playlistId: '77' })
  await finished([sent.body.ids[0]])
  downloader.cancelDownload(sent.body.ids[1])
  await finished(sent.body.ids)
  await wait(30)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac'])
})

test('#213 a playlist download sharing a song with another download lists what it fetched itself, as before', async () => {
  await qobuzPlaylist()
  const open: Record<string, () => void> = {}
  fakeQobuzFiles(url => new Promise<void>(r => { open[url.slice(-2)] = r }))     // every song waits to be let through
  const { call } = await makeServer(SETTINGS(dir))
  const first = await call('handleQobuzDownloadBatch', { trackIds: [12], playlistName: 'First' })
  const sent = await call('handleQobuzDownloadAlbum', { playlistId: '77' })
  expect(sent.body.ids[1]).toBe(first.body.ids[0])
  await wait(30)
  open['12']()                                                                  // the shared song finishes first
  await finished(first.body.ids)
  open['11']()
  await finished(sent.body.ids)
  expect(entries(m3u())).toEqual(['001 - Song 11.flac'])
})

// A sibling folder whose name starts with this playlist's ("Workout 2025" beside "Workout") is not inside it: the
// shared song's entry must still lead to the file, never a path with part of the folder name cut off.
test('#213 a shared song from a sibling folder with a longer name is listed by a path that exists', async () => {
  let release = () => {}
  const gate = new Promise<void>(r => { release = r })
  fakeQobuzFiles(url => url.endsWith('/12') ? gate : undefined)
  const { call } = await makeServer(SETTINGS(dir, { createPlaylistFolder: true }))
  const first = await call('handleQobuzDownloadBatch', { trackIds: [12], playlistName: 'Workout 2025' })
  const mix = await call('handleQobuzDownloadBatch', { trackIds: [11, 12], playlistName: 'Workout' })
  release()
  await finished([...first.body.ids, ...mix.body.ids])
  const listed = entries(m3u('Workout.m3u8', join(dir, 'Workout')))
  expect(listed.length).toBe(2)
  for (const e of listed) expect(fs.existsSync(isAbsolute(e) ? e : join(dir, 'Workout', e))).toBe(true)
})
