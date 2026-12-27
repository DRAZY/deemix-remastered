import { expect, mock, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import NodeID3 from 'node-id3'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// A tag write that cannot happen must say so and leave the file as it was. (node-id3 used to report a failed
// write by returning an Error object, which is truthy, so it was reported as "updated".)

// Audio the writer recognises as audio: MPEG-1 Layer III frame headers (128 kbps, 44.1 kHz), each 417 bytes long.
// The old fixture was 2,048 zero bytes, which the writer now rightly refuses before any write is attempted.
const AUDIO = Buffer.concat(Array.from({ length: 6 }, (_, i) => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413, i + 1)])))

function mp3(tags: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'retag-'))
  const file = join(dir, 'a.mp3')
  writeFileSync(file, AUDIO)
  NodeID3.write(tags as any, file)
  return file
}
const meta = (extra: any = {}) => ({ title: 'T', artist: 'A', album: 'Al', albumArtist: 'A', trackNumber: '3', trackTotal: '12', discNumber: '2', isrc: '', year: '', date: '', bpm: '', genre: '', duration: '', explicit: false, upc: '', label: '', copyright: '', recordType: '', gain: undefined, source: 'deezer', ...extra }) as any

test('a read-only file is refused, with the reason, and is left as it was', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ title: 'Old' })
  const before = readFileSync(file)
  chmodSync(file, 0o444)
  try {
    const res = await applyMergeFromMeta(file, meta({ title: 'New' }), { title: true } as any, false)
    expect(res.status).toBe('failed')
    expect(res.refusal).toBe('READ_ONLY')
    expect(String(res.error)).toContain('Not changed')
    expect(readFileSync(file).equals(before)).toBe(true)
  } finally {
    chmodSync(file, 0o644)
  }
})

test('a write that fails is reported as failed, not updated, and the file is left as it was', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ title: 'Old' })
  const before = readFileSync(file)
  chmodSync(dirname(file), 0o555) // the new copy cannot be created beside the file
  try {
    const res = await applyMergeFromMeta(file, meta({ title: 'New' }), { title: true } as any, false)
    expect(res.status).toBe('failed')
    expect(String(res.error)).toContain('Could not write the tags')
    expect(String(res.error)).not.toContain(dirname(file))
    expect(readFileSync(file).equals(before)).toBe(true)
  } finally {
    chmodSync(dirname(file), 0o755)
  }
  expect(readdirSync(dirname(file))).toEqual(['a.mp3'])
})

test('a write that succeeds is still reported as updated, and the audio is untouched', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ title: 'Old' })
  const res = await applyMergeFromMeta(file, meta({ title: 'New' }), { title: true } as any, false)
  expect(res.status).toBe('updated')
  expect((NodeID3.read(file) as any).title).toBe('New')
  const after = readFileSync(file)
  expect(after.subarray(after.length - AUDIO.length).equals(AUDIO)).toBe(true)
})
