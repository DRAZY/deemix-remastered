import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Minimal browser surface the stores touch outside Vue.
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}
;(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k)
}

const folders = (over = {}) => ({
  createPlaylistFolder: true, createArtistFolder: true, createAlbumFolder: true, createCDFolder: true,
  createPlaylistStructure: false, createSinglesStructure: false, createShortReleaseFolder: true,
  playlistFolderTemplate: '%playlist%', albumFolderTemplate: '%artist% - %album%', artistFolderTemplate: '%artist%', ...over
})
// One of Anitta's top tracks, released on another artist's album.
const track = { SNG_ID: '1', SNG_TITLE: 'Song', ART_NAME: 'The Weeknd', ALB_ART_NAME: 'The Weeknd', ALB_TITLE: 'Album' }

async function folderOf(options: any) {
  const { downloader } = await import('../electron/services/downloader')
  const file: string = (downloader as any).buildOutputPath({ ...track }, {
    trackId: 1, outputPath: '/music', quality: 'MP3_320', isSingle: true, folderSettings: folders(),
    trackTemplates: { trackNameTemplate: '%artist% - %title%' }, ...options
  }, 'MP3_320')
  // Windows builds the same path with backslashes.
  return file.replaceAll('\\', '/').split('/').slice(0, -1).join('/')
}

describe('Download Top Tracks into one artist folder (#194)', () => {
  test('off: each track is filed under its album artist, as before', async () => {
    expect(await folderOf({})).toBe('/music/The Weeknd')
  })

  test('on: filed under the page artist, not the album artist', async () => {
    expect(await folderOf({ topTracksArtist: 'Anitta', _resolvedAlbumArtist: 'The Weeknd' })).toBe('/music/Anitta')
  })

  test('on: still one folder with artist folders off, or single-track album folders on', async () => {
    expect(await folderOf({ topTracksArtist: 'Anitta', folderSettings: folders({ createArtistFolder: false }) })).toBe('/music/Anitta')
    expect(await folderOf({ topTracksArtist: 'Anitta', folderSettings: folders({ createSinglesStructure: true }) })).toBe('/music/Anitta')
  })

  test('never applies to album or playlist downloads', async () => {
    expect(await folderOf({ topTracksArtist: 'Anitta', isSingle: false })).toBe('/music/The Weeknd/The Weeknd - Album')
    expect(await folderOf({ topTracksArtist: 'Anitta', isSingle: false, isFromPlaylist: true, playlistName: 'Mix' })).toBe('/music/Mix')
  })

  test('slashes in an artist name do not create extra folders', async () => {
    expect(await folderOf({ topTracksArtist: 'AC/DC' })).toBe('/music/AC_DC')
  })
})

describe('Top tracks requests', () => {
  const realFetch = globalThis.fetch
  const posts: { url: string; body: any }[] = []
  beforeEach(() => {
    posts.length = 0
    globalThis.fetch = (async (url: any, init?: any) => {
      if (/\/api\/(qobuz\/)?download$/.test(String(url))) {
        posts.push({ url: String(url), body: JSON.parse(init.body) })
        return new Response('{"error":"nope"}', { status: 500 })
      }
      return new Response('{}', { status: 200 })
    }) as any
  })
  afterEach(() => {
    globalThis.fetch = realFetch
    delete (globalThis as any).document
  })

  test('the folder artist goes out for Deezer and Qobuz, and a retry keeps it', async () => {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useDownloadStore } = await import('../src/stores/downloadStore')
    // After the imports: Vue probes `document` while loading and would take this for a real one.
    ;(globalThis as any).document = { documentElement: { setAttribute() {} } }
    const store = useDownloadStore()
    const t = (id: number, extra = {}) => ({ id, title: 'T' + id, artist: { name: 'X' }, album: {}, ...extra }) as any

    await store.addDownload(t(1), { topTracksArtist: 'Anitta' })
    await store.addDownload(t(2, { source: 'qobuz', qobuzId: 2 }), { topTracksArtist: 'Anitta' })
    await store.addDownload(t(3))
    expect(posts.map(p => p.body.topTracksArtist)).toEqual(['Anitta', 'Anitta', undefined])
    expect(posts[1].url).toContain('/api/qobuz/download')

    posts.length = 0
    const failed = store.downloads.find((d: any) => d.track?.id === 1)!
    expect(failed.status).toBe('error')
    await store.retryDownload(failed.id)
    expect(posts[0].body.topTracksArtist).toBe('Anitta')

    // These stores watch settings and save on timers; let that finish and stop
    // them, or they leak into the next test file.
    const { useSettingsStore } = await import('../src/stores/settingsStore')
    await new Promise(r => setTimeout(r, 1200))
    store.$dispose()
    useSettingsStore().$dispose()
  })
})
