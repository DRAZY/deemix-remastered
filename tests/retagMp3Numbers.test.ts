import { expect, mock, test } from 'bun:test'
import { chmodSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import NodeID3 from 'node-id3'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// The MP3 writer built TRCK (track "n/total") and TPOS (disc "n/total") one field at a time: "5/10" resolved to
// track 3 of 12 was written "5/12" while the preview claimed "3/10", a file with no number got "/12", and a disc
// "1/2" lost its total. A failed write was also reported as updated, because node-id3 returns an Error on failure.

function mp3(tags: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'trck-'))
  const file = join(dir, 'a.mp3')
  writeFileSync(file, Buffer.alloc(2048))
  NodeID3.write(tags as any, file)
  return file
}
const meta = (extra: any = {}) => ({ title: 'T', artist: 'A', album: 'Al', albumArtist: 'A', trackNumber: '3', trackTotal: '12', discNumber: '2', isrc: '', year: '', date: '', bpm: '', genre: '', duration: '', explicit: false, upc: '', label: '', copyright: '', recordType: '', gain: undefined, source: 'deezer', ...extra }) as any

test('number and total are written together, and each is reported against its own old value', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ trackNumber: '5/10', partOfSet: '1/2' })
  const res = applyMergeFromMeta(file, meta(), { trackNumber: true, trackTotal: true, discNumber: true } as any, false)
  expect(res.status).toBe('updated')
  const changes = Object.fromEntries(res.changes.map((c: any) => [c.field, [c.from, c.to]]))
  expect(changes).toEqual({ trackNumber: ['5', '3'], trackTotal: ['10', '12'], discNumber: ['1', '2'] })
  const after: any = NodeID3.read(file)
  expect(after.trackNumber).toBe('3/12')
  expect(after.partOfSet).toBe('2/2') // the disc total is kept
})

test('only the number selected keeps the existing total', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ trackNumber: '5/10' })
  applyMergeFromMeta(file, meta(), { trackNumber: true } as any, false)
  expect((NodeID3.read(file) as any).trackNumber).toBe('3/10')
})

test('only the total selected keeps the existing number', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ trackNumber: '5/10' })
  applyMergeFromMeta(file, meta(), { trackTotal: true } as any, false)
  expect((NodeID3.read(file) as any).trackNumber).toBe('5/12')
})

test('a total with no track number on file is not written as "/12"', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ title: 'Old' })
  const res = applyMergeFromMeta(file, meta(), { trackTotal: true } as any, false)
  expect((NodeID3.read(file) as any).trackNumber).toBeUndefined()
  expect(res.changes).toEqual([])
})

test('a write that fails is reported as failed, not updated', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ title: 'Old' })
  chmodSync(file, 0o444)
  try {
    const res = applyMergeFromMeta(file, meta({ title: 'New' }), { title: true } as any, false)
    expect(res.status).toBe('failed')
    expect(String(res.error)).toContain('Could not write the tags')
  } finally {
    chmodSync(file, 0o644)
  }
})

test('an unchanged number is left exactly as written, and an odd frame is left alone', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const spaced = mp3({ trackNumber: '3/ 10 ', title: 'Old' })
  applyMergeFromMeta(spaced, meta({ title: 'New' }), { title: true, trackNumber: true } as any, false)
  expect((NodeID3.read(spaced) as any).trackNumber).toBe('3/ 10 ')
  const odd = mp3({ trackNumber: '1/2/3' })
  const res = applyMergeFromMeta(odd, meta(), { trackNumber: true, trackTotal: true } as any, false)
  expect((NodeID3.read(odd) as any).trackNumber).toBe('1/2/3')
  expect(res.changes).toEqual([])
})

test('a disc total is kept only when the new disc still fits inside it', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const fits = mp3({ partOfSet: '1/2' })
  applyMergeFromMeta(fits, meta({ discNumber: '2' }), { discNumber: true } as any, false)
  expect((NodeID3.read(fits) as any).partOfSet).toBe('2/2')
  const beyond = mp3({ partOfSet: '1/2' })
  applyMergeFromMeta(beyond, meta({ discNumber: '3' }), { discNumber: true } as any, false)
  expect((NodeID3.read(beyond) as any).partOfSet).toBe('3') // never "3/2"
})

test('a number above its total is never written: the contradicting total is left out', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  // Refresh with an alternate single: position 7 from the requested album, total 1 from the single
  const sub = mp3({ trackNumber: '1/1' })
  const res = applyMergeFromMeta(sub, meta({ trackNumber: '7', trackTotal: '1' }), { trackNumber: true, trackTotal: true } as any, false)
  expect((NodeID3.read(sub) as any).trackNumber).toBe('7')
  expect(res.changes.map((c: any) => c.field)).toEqual(['trackNumber'])
  // An old total the new number exceeds is dropped too
  const old = mp3({ trackNumber: '2/5' })
  applyMergeFromMeta(old, meta({ trackNumber: '9' }), { trackNumber: true } as any, false)
  expect((NodeID3.read(old) as any).trackNumber).toBe('9')
})
