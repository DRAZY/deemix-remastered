import { describe, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { effectiveTemplate, exampleTrack, insertAtCursor, previewFilename, type TrackTemplate } from '../src/utils/templatePreview'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const words = { title: 'Title', artist: 'Artist Name', album: 'Album', label: 'Label', genre: 'Genre' }
const kinds: TrackTemplate[] = ['trackNameTemplate', 'albumTrackTemplate', 'playlistTrackTemplate']

/** The same made-up track, named by the real downloader. */
async function realName(kind: TrackTemplate, template: string, quality: string, all: Record<string, string> = { [kind]: template }) {
  const { downloader } = await import('../electron/services/downloader')
  const x = exampleTrack(words, kind)
  const playlist = kind === 'playlistTrackTemplate'
  const file: string = (downloader as any).buildOutputPath({
    SNG_ID: x.track_id, SNG_TITLE: x.title, ART_NAME: x.artist, ART_ID: x.artist_id, ALB_ID: x.album_id, ALB_TITLE: x.album, ALB_ART_NAME: x.albumartist,
    ARTISTS: [{ ART_NAME: x.artist }, { ART_NAME: x.featartists }], SNG_CONTRIBUTORS: { mainartist: [x.artist], featartist: [x.featartists] },
    TRACK_NUMBER: 1, TRACKS_COUNT: 12, DISK_NUMBER: 1, DISKS_COUNT: 2, PHYSICAL_RELEASE_DATE: x.date, BPM: 120, ISRC: x.isrc, EXPLICIT_LYRICS: 1
  }, {
    trackId: 1, outputPath: join(tmpdir(), 'music'), quality, isSingle: kind === 'trackNameTemplate', isFromPlaylist: playlist,
    playlistName: playlist ? x.playlist_id : undefined, playlistPosition: playlist ? 1 : undefined, trackTemplates: all,
    albumContext: { albumId: 1, albumTitle: x.album, albumArtist: x.artist, upc: x.upc, genre: x.genre, label: x.label, year: x.year, releaseDate: x.date }
  }, quality)
  return basename(file)
}

describe('file name examples in Settings', () => {
  // Genre, label and year depend on album lookups, so they are left out of the comparison.
  const templates = [
    '%artist% - %title%', '%tracknumber% - %title%', '%position% - %artist% - %title%', '%TITLE% (%date%) [%explicit%]',
    '%artists%_%allartists%_%mainartists%_%featartists%', '%album% %albumartist% %tracktotal% %discnumber%-%disctotal%',
    '%bpm% %isrc% %upc% %barcode%', '%track_id% %album_id% %artist_id%', '%title% (%playlist_id%)', '%unknown% 50% %title%',
    'a/b\\c: %title%?', '..%title%... ', '   ', '()'
  ]
  for (const kind of kinds) test(`${kind} matches the downloader`, async () => {
    for (const template of templates) for (const quality of ['FLAC', 'MP3_320'])  {
      expect(previewFilename(template, exampleTrack(words, kind), quality)).toBe(await realName(kind, template, quality))
    }
  })
})

test('an empty template falls back like the downloader does', async () => {
  for (const kind of kinds) for (const album of ['', 'A %title%']) for (const track of ['', 'T %title%']) {
    const all = { trackNameTemplate: track, albumTrackTemplate: album, playlistTrackTemplate: '' }
    expect(previewFilename(effectiveTemplate(all, kind), exampleTrack(words, kind), 'FLAC')).toBe(await realName(kind, '', 'FLAC', all))
  }
})

describe('inserting a variable', () => {
  test('goes in at the cursor', () => expect(insertAtCursor('ab', 'X', 1, 1)).toEqual({ value: 'aXb', cursor: 2 }))
  test('replaces a selection', () => expect(insertAtCursor('abcd', 'X', 1, 3)).toEqual({ value: 'aXd', cursor: 2 }))
  test('goes at the end when there is no cursor', () => expect(insertAtCursor('ab', 'X', null, null)).toEqual({ value: 'abX', cursor: 3 }))
})
