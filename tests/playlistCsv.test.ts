import { describe, expect, test } from 'bun:test'
import { buildPlaylistCsv, playlistCsvFileName, PLAYLIST_CSV_COLUMNS } from '../src/utils/playlistCsv'

const lines = (csv: string) => csv.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean)

describe('Playlist CSV export (#188)', () => {
  test('header, BOM and one row per track in playlist order', () => {
    const csv = buildPlaylistCsv([
      { id: 3135556, title: 'Harder, Better', duration: 224, isrc: 'GBDUW0000059', time_add: 1700000000,
        link: 'https://www.deezer.com/track/3135556', artist: { name: 'Daft Punk' }, album: { title: 'Discovery' } },
      { id: 42, title: 'Second', artist: { name: 'B' }, album: { title: 'C' } },
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const [header, first, second] = lines(csv)
    expect(header).toBe(PLAYLIST_CSV_COLUMNS.join(','))
    expect(first).toBe('1,3135556,"Harder, Better",Daft Punk,Discovery,224,GBDUW0000059,2023-11-14T22:13:20.000Z,https://www.deezer.com/track/3135556')
    expect(second).toBe('2,42,Second,B,C,,,,https://www.deezer.com/track/42')
  })

  test('duplicates are kept', () => {
    const t = { id: 1, title: 'Same', artist: { name: 'A' }, album: { title: 'B' } }
    expect(lines(buildPlaylistCsv([t, t]))).toHaveLength(3)
  })

  test('quotes and new lines are escaped', () => {
    const csv = buildPlaylistCsv([{ id: 1, title: 'Say "Hi"\nAgain', artist: { name: 'A' }, album: { title: 'B' } }])
    expect(csv).toContain('\r\n1,1,"Say ""Hi""\nAgain",A,B,')
  })

  test('text that a spreadsheet would run as a formula is neutralised', () => {
    const [, row] = lines(buildPlaylistCsv([{ id: 1, title: '=HYPERLINK("x")', artist: { name: '@me' }, album: { title: '-1' } }]))
    expect(row).toContain(`"'=HYPERLINK(""x"")"`)
    expect(row).toContain(",'@me,'-1,")
  })

  test('personal uploads keep their negative ID but get no link', () => {
    const [, row] = lines(buildPlaylistCsv([{ id: -1234, title: 'My MP3', artist: { name: 'Me' }, album: { title: '' } }]))
    expect(row.startsWith('1,-1234,')).toBe(true)
    expect(row.endsWith(',')).toBe(true)
  })

  test('Qobuz tracks link to Qobuz', () => {
    const [, row] = lines(buildPlaylistCsv([{ id: 9, qobuzId: 9, source: 'qobuz', title: 'Q', artist: { name: 'A' }, album: { title: 'B' } }]))
    expect(row.endsWith('https://open.qobuz.com/track/9')).toBe(true)
  })

  test('file name is safe on every platform', () => {
    expect(playlistCsvFileName('AC/DC: Best? <Live>')).toBe('AC_DC_ Best_ _Live_.csv')
    expect(playlistCsvFileName('...')).toBe('playlist.csv')
    expect(playlistCsvFileName(undefined)).toBe('playlist.csv')
  })
})
