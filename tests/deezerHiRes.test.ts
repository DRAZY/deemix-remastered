import { describe, expect, test } from 'bun:test'
import { deezerFormatChain, hasHiRes, normalizeDeezerFormat } from '../electron/services/deezerFormats'
import { flacSpecLabel } from '../electron/services/audioProbe'

// Sizes as song.getData reported them on 2026-11-30.
const getLucky = { FILESIZE_FLAC: '43637637', FILESIZE_FLAC_24: '134148358', FILESIZE_MP3_320: '14787395' }
const espresso = { FILESIZE_FLAC: '22417327', FILESIZE_FLAC_24: '0', FILESIZE_MP3_320: '7020668' }
const hiResOnly = { FILESIZE_FLAC: '0', FILESIZE_FLAC_24: '120000000', FILESIZE_MP3_320: '9000000' }
const noFlac = { FILESIZE_FLAC: '0', FILESIZE_FLAC_24: '0', FILESIZE_MP3_320: '9000000' }

describe('deezerFormatChain', () => {
  test('asks for hi-res first when the track has it', () => {
    expect(deezerFormatChain('FLAC', true, getLucky)).toEqual(['FLAC_24', 'FLAC', 'MP3_320', 'MP3_128'])
    expect(deezerFormatChain('FLAC', false, getLucky)).toEqual(['FLAC_24', 'FLAC'])
  })
  test('a track without a hi-res master sends the same request as before', () => {
    expect(deezerFormatChain('FLAC', true, espresso)).toEqual(['FLAC', 'MP3_320', 'MP3_128'])
    expect(deezerFormatChain('FLAC', false, espresso)).toEqual(['FLAC'])
  })
  test('with fallback off, a hi-res-only track is not refused', () => {
    expect(deezerFormatChain('FLAC', false, hiResOnly)).toEqual(['FLAC_24'])
  })
  test('with fallback off, a track with no FLAC at all is still refused', () => {
    expect(() => deezerFormatChain('FLAC', false, noFlac)).toThrow('PreferredBitrateNotFound')
  })
  test('field missing (older responses) means no hi-res, never an error', () => {
    expect(hasHiRes({ FILESIZE_FLAC: '1' })).toBe(false)
    expect(deezerFormatChain('FLAC', true, {})).toEqual(['FLAC', 'MP3_320', 'MP3_128'])
  })
  test('MP3 choices are unchanged', () => {
    expect(deezerFormatChain('MP3_320', true, getLucky)).toEqual(['MP3_320', 'MP3_128'])
    expect(deezerFormatChain('MP3_320', false, getLucky)).toEqual(['MP3_320'])
    expect(() => deezerFormatChain('MP3_320', false, { FILESIZE_MP3_320: '0' })).toThrow('PreferredBitrateNotFound')
    expect(deezerFormatChain('MP3_128', false, getLucky)).toEqual(['MP3_128'])
  })
  test('a hi-res answer is handled as FLAC downstream', () => {
    expect(normalizeDeezerFormat('FLAC_24')).toBe('FLAC')
    expect(normalizeDeezerFormat('MP3_320')).toBe('MP3_320')
  })
})

describe('flacSpecLabel', () => {
  test('labels hi-res and CD FLAC from the file itself', () => {
    expect(flacSpecLabel({ tier: 'FLAC', container: 'flac', bitsPerSample: 24, sampleRate: 88200 })).toBe('FLAC 24/88.2')
    expect(flacSpecLabel({ tier: 'FLAC', container: 'flac', bitsPerSample: 24, sampleRate: 192000 })).toBe('FLAC 24/192')
    expect(flacSpecLabel({ tier: 'FLAC', container: 'flac', bitsPerSample: 16, sampleRate: 44100 })).toBe('FLAC 16/44.1')
  })
  test('nothing for an MP3 or an unreadable probe', () => {
    expect(flacSpecLabel({ tier: 'MP3_320', container: 'mp3', bitrate: 320, sampleRate: 44100 })).toBeNull()
    expect(flacSpecLabel(null)).toBeNull()
  })
})

describe('getHiResMap (Hi-Res badge lookup)', () => {
  async function make() {
    const { DeezerAuth } = await import('../electron/services/deezerAuth')
    const auth: any = new DeezerAuth()
    const calls = { list: 0, info: [] as string[] }
    auth.getTrackListData = async (ids: string[]) => {
      calls.list++
      // Track 3 comes back without the hi-res field; track 4 not at all.
      return { data: ids.filter((id) => id !== '4').map((id) => id === '3'
        ? { SNG_ID: id, FILESIZE_FLAC: '1' }
        : { SNG_ID: id, FILESIZE_FLAC: '1', FILESIZE_FLAC_24: id === '1' ? '120000000' : '0' }) }
    }
    auth.getTrackInfo = async (id: string) => { calls.info.push(id); return { FILESIZE_FLAC_24: id === '3' ? '9' : '0' } }
    return { auth, calls }
  }
  test('reads the batch, falls back per track only where needed', async () => {
    const { auth, calls } = await make()
    expect(await auth.getHiResMap([1, 2, 3, 4])).toEqual({ '1': true, '2': false, '3': true, '4': false })
    expect(calls.list).toBe(1)
    expect(calls.info.sort()).toEqual(['3', '4'])
  })
  test('answers from the cache the second time', async () => {
    const { auth, calls } = await make()
    await auth.getHiResMap([1, 2])
    await auth.getHiResMap([1, 2])
    expect(calls.list).toBe(1)
  })
  test('a failed lookup leaves the track out (no badge), never true', async () => {
    const { auth } = await make()
    auth.getTrackListData = async () => { throw new Error('down') }
    auth.getTrackInfo = async () => { throw new Error('down') }
    expect(await auth.getHiResMap([5])).toEqual({})
  })
})
