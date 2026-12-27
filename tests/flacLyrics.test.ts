import { expect, mock, test } from 'bun:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Discussion #105: unsynced lyrics in FLAC files showed "\n" at every line break, because the line breaks were
// written as the two characters backslash and n. They are real line breaks now, and Windows line endings are plain.
function tinyFlac(audio: Buffer): Buffer {
  return Buffer.concat([Buffer.from('fLaC'), Buffer.from([0x80, 0, 0, 34]), Buffer.alloc(34), audio])
}

test('FLAC unsynced lyrics keep real line breaks', async () => {
  const { downloader } = await import('../electron/services/downloader')
  const file = join(mkdtempSync(join(tmpdir(), 'flac-lyrics-')), 'song.flac')
  writeFileSync(file, tinyFlac(Buffer.from('AUDIO'.repeat(40))))
  const track = { SNG_TITLE: 'Song', ART_NAME: 'Artist', LYRICS: { LYRICS_TEXT: 'First line\r\nSecond line\nThird line' } }
  await (downloader as any).tagFlacFile(file, track, { metadataSettings: { tags: { title: true, unsyncLyrics: true, cover: false } } })
  const out = readFileSync(file)
  expect(out.includes(Buffer.from('LYRICS=First line\nSecond line\nThird line'))).toBe(true)
  expect(out.includes(Buffer.from('\\n'))).toBe(false)
  expect(out.includes(Buffer.from('\r'))).toBe(false)
})
