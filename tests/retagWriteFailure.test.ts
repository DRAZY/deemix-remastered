import { expect, mock, test } from 'bun:test'
import { chmodSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import NodeID3 from 'node-id3'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// node-id3 reports a failed write by returning an Error object, which is truthy, so a write that never happened
// was reported as "updated".

function mp3(tags: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'trck-'))
  const file = join(dir, 'a.mp3')
  writeFileSync(file, Buffer.alloc(2048))
  NodeID3.write(tags as any, file)
  return file
}
const meta = (extra: any = {}) => ({ title: 'T', artist: 'A', album: 'Al', albumArtist: 'A', trackNumber: '3', trackTotal: '12', discNumber: '2', isrc: '', year: '', date: '', bpm: '', genre: '', duration: '', explicit: false, upc: '', label: '', copyright: '', recordType: '', gain: undefined, source: 'deezer', ...extra }) as any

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

test('a write that succeeds is still reported as updated', async () => {
  const { applyMergeFromMeta } = await import('../electron/services/retagger')
  const file = mp3({ title: 'Old' })
  const res = applyMergeFromMeta(file, meta({ title: 'New' }), { title: true } as any, false)
  expect(res.status).toBe('updated')
  expect((NodeID3.read(file) as any).title).toBe('New')
})
