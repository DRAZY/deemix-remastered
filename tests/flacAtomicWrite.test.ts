import { describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// MyLife #9: FLAC tags were written straight over the only copy of the track, so a crash mid-write could damage it.
// They now go through writeFileAtomic (temp file, then rename), like MP3 tags and cover art.
function tinyFlac(audio: Buffer): Buffer {
  const header = Buffer.from([0x80, 0, 0, 34]) // last block, STREAMINFO, 34 bytes
  return Buffer.concat([Buffer.from('fLaC'), header, Buffer.alloc(34), audio])
}
const options = { metadataSettings: { tags: { title: true, artist: true, cover: false } } } as any
const track = { SNG_TITLE: 'Lay Down, Stay Down', ART_NAME: 'Test Artist' }

describe('FLAC tag writes', () => {
  test('go through the temp-file writer and keep the audio intact', async () => {
    const { downloader } = await import('../electron/services/downloader')
    const d = downloader as any
    const dir = mkdtempSync(join(tmpdir(), 'flac-'))
    const file = join(dir, 'song.flac')
    const audio = Buffer.from('AUDIO-FRAMES-'.repeat(50))
    writeFileSync(file, tinyFlac(audio))
    const calls: string[] = []
    const real = d.writeFileAtomic.bind(d)
    d.writeFileAtomic = async (p: string, data: Buffer) => { calls.push(p); return real(p, data) }
    try {
      await d.tagFlacFile(file, track, options)
    } finally {
      d.writeFileAtomic = real
    }
    expect(calls).toEqual([file])
    const out = readFileSync(file)
    expect(out.subarray(0, 4).toString()).toBe('fLaC')
    expect(out.subarray(out.length - audio.length).equals(audio)).toBe(true)
    expect(out.includes(Buffer.from('TITLE=Lay Down, Stay Down'))).toBe(true)
    expect(readdirSync(dir)).toEqual(['song.flac']) // no temp file left behind
  })

  test('a write that dies part way leaves the original file untouched', async () => {
    const { downloader } = await import('../electron/services/downloader')
    const d = downloader as any
    const dir = mkdtempSync(join(tmpdir(), 'flac-'))
    const file = join(dir, 'song.flac')
    const original = tinyFlac(Buffer.from('AUDIO'.repeat(40)))
    writeFileSync(file, original)
    const real = d.writeFileAtomic
    d.writeFileAtomic = async () => { throw new Error('simulated crash before the rename') }
    try {
      await d.tagFlacFile(file, track, options)
    } finally {
      d.writeFileAtomic = real
    }
    expect(readFileSync(file).equals(original)).toBe(true)
  })
})
