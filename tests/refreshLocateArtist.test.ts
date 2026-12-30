// #244: Refresh tags never picks another artist's file that happens to share the title.
import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import fs from 'fs'
import NodeID3 from 'node-id3'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const SERVICES = '../electron/services'

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(join(tmpdir(), 'deemix-locate-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const track = (title: string, artist: string, over = {}) =>
  ({ SNG_ID: 1, SNG_TITLE: title, ART_NAME: artist, ALB_TITLE: 'Album', TRACK_NUMBER: 5, ...over })
const options = (over = {}) =>
  ({ trackId: 1, outputPath: dir, quality: 'MP3_320', isSingle: true, folderSettings: {}, trackTemplates: {}, ...over }) as any

/** Put these files in the folder (a [name, isrc] pair gets an ID3 ISRC tag), then locate the track as Refresh tags would (expected file absent). */
async function locate(files: (string | [string, string])[], trackInfo: any, opts = options()) {
  for (const f of files) {
    if (typeof f === 'string') fs.writeFileSync(join(dir, f), 'x')
    else fs.writeFileSync(join(dir, f[0]), NodeID3.write({ title: 'x', ISRC: f[1] } as any, Buffer.alloc(64)) as Buffer)
  }
  const { downloader } = await import(`${SERVICES}/downloader`)
  const found = await (downloader as any).locateExistingTrackFile(trackInfo, opts, join(dir, 'not here.mp3'), 'MP3_320')
  return found ? found.slice(dir.length + 1) : null
}

const RIGHT = 'USMO18300001'
const lionel = (over = {}) => track('Hello', 'Lionel Richie', { ISRC: RIGHT, ...over })

test("another artist's song with the same title is left alone (the #244 report)", async () => {
  expect(await locate(['03 - Adele - Hello.mp3'], track('Hello', 'Lionel Richie'))).toBeNull()
})

test("another artist's file is not picked even beside other songs", async () => {
  expect(await locate(['003 - Adele - Hello.mp3', '004 - Adele - Skyfall.mp3'], track('Hello', 'Lionel Richie'))).toBeNull()
})

test("another artist named in a non-Latin script is left alone too", async () => {
  expect(await locate(['03 - 宇多田ヒカル - Hello.mp3'], track('Hello', 'Lionel Richie'))).toBeNull()
})

test('two same-titled files and no track-number pick: skipped even when one has this ISRC, as 2.6.11 did', async () => {
  const files: [string, string][] = [['03 - Adele - Hello.mp3', 'GBBKS1500214'], ['07 - Lionel Richie - Hello.mp3', 'USMO18300001']]
  expect(await locate(files, lionel())).toBeNull()
})

// Guards: the renames the fallback exists for still resolve to this track's file.
test('a playlist file whose position changed is still found', async () => {
  expect(await locate(['012 - Lionel Richie - Hello.mp3'], track('Hello', 'Lionel Richie'))).toBe('012 - Lionel Richie - Hello.mp3')
})

test('a file named by an older artist template is still found', async () => {
  expect(await locate(['Lionel Richie - Hello.mp3'], track('Hello', 'Lionel Richie'))).toBe('Lionel Richie - Hello.mp3')
})

test('a file named by a track-number template is still found', async () => {
  expect(await locate(['05 - Hello.mp3'], track('Hello', 'Lionel Richie'))).toBe('05 - Hello.mp3')
})

test('a file named by a disc-and-track template is still found', async () => {
  expect(await locate(['1-05 - Hello.mp3'], track('Hello', 'Lionel Richie'))).toBe('1-05 - Hello.mp3')
})

test('a file named by the title alone is still found', async () => {
  expect(await locate(['Hello.mp3'], track('Hello', 'Lionel Richie'))).toBe('Hello.mp3')
})

test('case, a version suffix and non-Latin names still match', async () => {
  expect(await locate(['02 - lionel richie - hello (live).mp3'], track('Hello', 'Lionel Richie', { VERSION: 'Live' })))
    .toBe('02 - lionel richie - hello (live).mp3')
  expect(await locate(['01 - Кино - Звезда по имени Солнце.mp3'], track('Звезда по имени Солнце', 'Кино')))
    .toBe('01 - Кино - Звезда по имени Солнце.mp3')
})

test('an artist name with a character the filename replaces still matches', async () => {
  expect(await locate(['01 - AC_DC - Thunderstruck.mp3'], track('Thunderstruck', 'AC/DC'))).toBe('01 - AC_DC - Thunderstruck.mp3')
})

test('two same-titled files are still told apart by track number', async () => {
  expect(await locate(['05 - Intro.mp3', '09 - Intro.mp3'], track('Intro', 'Band'))).toBe('05 - Intro.mp3')
})

test('the expected path still wins when it exists', async () => {
  fs.writeFileSync(join(dir, 'here.mp3'), 'x')
  const { downloader } = await import(`${SERVICES}/downloader`)
  expect(await (downloader as any).locateExistingTrackFile(track('Hello', 'Adele'), options(), join(dir, 'here.mp3'), 'MP3_320')).toBe(join(dir, 'here.mp3'))
})

// A filter must never turn a set the old code skipped into a wrong pick.
test('another artist beside an artistless file with another track number: skipped, as 2.6.11 did', async () => {
  expect(await locate(['003 - Adele - Hello.mp3', '07 - Hello.mp3'], lionel())).toBeNull()
})

test('another artist beside a longer name that only contains the artist: skipped, as 2.6.11 did', async () => {
  expect(await locate(['003 - Adele - Hello.mp3', '007 - Lionel Richie Tribute Band - Hello.mp3'], lionel())).toBeNull()
})

test('a name that only contains the artist is not trusted on its own', async () => {
  expect(await locate(['007 - Lionel Richie Tribute Band - Hello.mp3'], lionel())).toBeNull()
})

test("a file tagged with another recording's ISRC is never picked", async () => {
  expect(await locate([['007 - Lionel Richie Tribute Band - Hello.mp3', 'GBXXX0000001'], '003 - Adele - Hello.mp3'], lionel())).toBeNull()
})

test("2.6.11's pick with this track's ISRC tag is found, whatever its name", async () => {
  expect(await locate([['Can\'t Slow Down - 05 - Hello.mp3', RIGHT]], lionel())).toBe('Can\'t Slow Down - 05 - Hello.mp3')
})

test('a file 2.6.11 would not pick is never chosen, even with this ISRC', async () => {
  expect(await locate(['003 - Adele - Hello.mp3', ['07 - Hello.mp3', RIGHT]], lionel())).toBeNull()
})

test('a multi-artist name is found through its ISRC tag', async () => {
  expect(await locate([['Lionel Richie, Diana Ross - Hello.mp3', RIGHT]], lionel())).toBe('Lionel Richie, Diana Ross - Hello.mp3')
})

test('two files tagged with this ISRC are not guessed between', async () => {
  expect(await locate([['Album - Hello.mp3', RIGHT], ['Other - Hello.mp3', RIGHT]], lionel())).toBeNull()
})

test('several untagged same-titled files and no track-number pick: skipped, as 2.6.11 did', async () => {
  expect(await locate(['003 - Adele - Hello.mp3', '07 - Hello.mp3', '012 - Lionel Richie - Hello.mp3'], lionel())).toBeNull()
  expect(await locate(['07 - Lionel Richie - Hello.mp3'], lionel())).toBeNull() // Adele's file is still there
})

test('an artist name starting with digits is still found', async () => {
  expect(await locate(['003 - 50 Cent - In Da Club.mp3'], track('In Da Club', '50 Cent'))).toBe('003 - 50 Cent - In Da Club.mp3')
})

test('a name that ends with the artist but has other words before it is not trusted on its own', async () => {
  expect(await locate(['003 - Tribute To Lionel Richie - Hello.mp3'], lionel())).toBeNull()
})

// A name is never enough against a file's own ISRC tag.
test("this artist's name with another recording's ISRC tag is skipped", async () => {
  expect(await locate(['003 - Adele - Hello.mp3', ['012 - Lionel Richie - Hello.mp3', 'USMO18300002']], lionel())).toBeNull()
  fs.rmSync(join(dir, '003 - Adele - Hello.mp3'))
  expect(await locate([], lionel())).toBeNull() // now the only same-titled file: still skipped
})

test('beside it, the file tagged with this ISRC is the pick', async () => {
  const files: (string | [string, string])[] = ['003 - Adele - Hello.mp3', ['012 - Lionel Richie - Hello.mp3', 'USMO18300002'], ['05 - Studio - Hello.mp3', RIGHT]]
  expect(await locate(files, lionel())).toBe('05 - Studio - Hello.mp3')
})

test('an ISRC with stray spaces still matches the tag', async () => {
  expect(await locate([['Live - Hello.mp3', RIGHT]], lionel({ ISRC: ` ${RIGHT} ` }))).toBe('Live - Hello.mp3')
})

test('a longer artist name ending in this one is not trusted: 2Pac is not Pac', async () => {
  expect(await locate(['003 - 2Pac - Changes.mp3'], track('Changes', 'Pac'))).toBeNull()
})

/** Locate a playlist track whose album-layout folder is `albumDir` (the second folder searched). */
async function locateTwoFolders(albumDir: string) {
  const { downloader } = await import(`${SERVICES}/downloader`)
  const d = downloader as any
  const own = d.buildOutputPath
  d.buildOutputPath = () => join(albumDir, 'not here either.mp3')
  try {
    const found = await d.locateExistingTrackFile(lionel(), options({ isFromPlaylist: true }), join(dir, 'not here.mp3'), 'MP3_320')
    return found ? found.slice(found.lastIndexOf('/') + 1) : null
  } finally { d.buildOutputPath = own }
}

test('a rejected pick in the first folder never redirects to an untagged file in another folder', async () => {
  const albumDir = fs.mkdtempSync(join(tmpdir(), 'deemix-locate-album-'))
  try {
    fs.writeFileSync(join(dir, '05 - Lionel Richie - Hello.mp3'), NodeID3.write({ ISRC: 'USMO18300002' } as any, Buffer.alloc(64)) as Buffer)
    fs.writeFileSync(join(albumDir, '05 - Hello.mp3'), 'x')
    expect(await locateTwoFolders(albumDir)).toBeNull()
  } finally { fs.rmSync(albumDir, { recursive: true, force: true }) }
})

test('guard: an ambiguous first folder still moves on to the album folder, as 2.6.11 did', async () => {
  const albumDir = fs.mkdtempSync(join(tmpdir(), 'deemix-locate-album-'))
  try {
    fs.writeFileSync(join(dir, '003 - Adele - Hello.mp3'), 'x')
    fs.writeFileSync(join(dir, '011 - Lionel Richie - Hello.mp3'), 'x')
    fs.writeFileSync(join(albumDir, '05 - Hello.mp3'), 'x')
    expect(await locateTwoFolders(albumDir)).toBe('05 - Hello.mp3')
  } finally { fs.rmSync(albumDir, { recursive: true, force: true }) }
})

// A matching ISRC alone never picks a file 2.6.11 would not.
test('a Greatest Hits copy with this ISRC beside another artist is skipped, as 2.6.11 did', async () => {
  expect(await locate(['003 - Adele - Hello.mp3', ['012 - Lionel Richie - Hello.mp3', RIGHT]], lionel())).toBeNull()
})

test('…and with the album copy in the album folder, that copy is refreshed, as 2.6.11 did', async () => {
  const albumDir = fs.mkdtempSync(join(tmpdir(), 'deemix-locate-album-'))
  try {
    fs.writeFileSync(join(dir, '003 - Adele - Hello.mp3'), 'x')
    fs.writeFileSync(join(dir, '012 - Lionel Richie - Hello.mp3'), NodeID3.write({ ISRC: RIGHT } as any, Buffer.alloc(64)) as Buffer)
    fs.writeFileSync(join(albumDir, '07 - Hello.mp3'), NodeID3.write({ ISRC: RIGHT } as any, Buffer.alloc(64)) as Buffer)
    expect(await locateTwoFolders(albumDir)).toBe('07 - Hello.mp3')
  } finally { fs.rmSync(albumDir, { recursive: true, force: true }) }
})

// A rejection is a terminal skip, never "not found". The caller then
// does not fall back to the expected path, even if a file appears there during the lookup.
test("a rejected pick returns '' (skip), while nothing found returns null", async () => {
  const { downloader } = await import(`${SERVICES}/downloader`)
  const d = downloader as any
  expect(await d.locateExistingTrackFile(lionel(), options(), join(dir, 'not here.mp3'), 'MP3_320')).toBeNull()
  fs.writeFileSync(join(dir, '03 - Adele - Hello.mp3'), 'x')
  expect(await d.locateExistingTrackFile(lionel(), options(), join(dir, 'not here.mp3'), 'MP3_320')).toBe('')
})

test('after a rejection, refresh skips: no write even if a file appeared at the expected path, and the row settles like 2.6.11\'s skip', async () => {
  const { downloader } = await import(`${SERVICES}/downloader`)
  const { deezerAuth } = await import(`${SERVICES}/deezerAuth`)
  const d = downloader as any, a = deezerAuth as any
  const info = { SNG_ID: '77', SNG_TITLE: 'Hello', ART_NAME: 'Lionel Richie', ALB_TITLE: 'Album', ISRC: RIGHT, DURATION: 10, TRACK_NUMBER: 5 }
  const opts = options({ trackId: 77, overwriteMode: 'refresh-tags', saveArtwork: false, embedArtwork: false, trackTemplates: { trackNameTemplate: '%artist% - %title%' } })
  const was = [a.getTrackInfo, a.getTrackUrl, a.getAlbumInfo, d.albumInfoFor, d.locateExistingTrackFile]
  a.getTrackInfo = async () => ({ ...info }); a.getTrackUrl = async () => ({ url: 'https://files.test/77', format: 'MP3_320' })
  a.getAlbumInfo = async () => ({}); d.albumInfoFor = async () => ({})
  const expected = d.buildOutputPath({ ...info }, opts, 'MP3_320')
  // The lookup rejects a file, and meanwhile a file appears at the expected path.
  d.locateExistingTrackFile = async () => { fs.writeFileSync(expected, 'UNTOUCHED'); return '' }
  const completions: any[] = []
  const onComplete = (p: any) => completions.push(p)
  const ignore = () => {}
  d.on('error', ignore); d.on('complete', onComplete)
  try {
    const id = await d.download(opts)
    let row: any
    for (let i = 0; i < 300; i++) {
      row = d.getAllProgress().find((p: any) => p.id === id)
      if (row?.status === 'completed' || row?.status === 'error') break
      await new Promise(r => setTimeout(r, 10))
    }
    expect(fs.readFileSync(expected, 'utf8')).toBe('UNTOUCHED')
    // A playlist-file tracker counts a song as ended when it is completed with a path (2.6.11's skip reports the expected path)
    expect([row.status, row.path]).toEqual(['completed', expected])
    expect(completions.find(p => p.id === id)?.retagSkipped).toBe(true)
  } finally {
    ;[a.getTrackInfo, a.getTrackUrl, a.getAlbumInfo, d.albumInfoFor, d.locateExistingTrackFile] = was
    d.off('error', ignore); d.off('complete', onComplete); d.clearAll()
  }
})
