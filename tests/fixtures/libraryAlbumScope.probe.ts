import { afterEach, expect, mock, test } from 'bun:test'
import { mkdtempSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import NodeID3 from 'node-id3'
import { MP3_CBR, FLAC_TONE } from '../safeWriteFixtures'

let userData = ''
mock.module('electron', () => ({ app: { getPath: () => userData, getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() }, safeStorage: { isEncryptionAvailable: () => false } }))
const ISRC = 'XXABC2600001'
const A = '123456789012', B = '123456789013'
afterEach(() => { if (userData) rmSync(userData, { recursive: true, force: true }) })
async function setup() {
  userData = mkdtempSync(join(tmpdir(), 'album-scope-'))
  const music = join(userData, 'music'); mkdirSync(music)
  const { libraryIndex } = await import('../../electron/services/libraryIndex')
  const fresh = () => new (libraryIndex.constructor as any)()
  return { music, fresh }
}
function mp3(path: string, tags: Record<string, string>) {
  writeFileSync(path, MP3_CBR)
  NodeID3.write({ ISRC, userDefinedText: Object.entries(tags).map(([description, value]) => ({ description, value })) }, path)
}
function flac(path: string, tags: string[]) {
  const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }
  const block = (type: number, data: Buffer) => { const h = Buffer.alloc(4); h[0] = type; h.writeUIntBE(data.length, 1, 3); return Buffer.concat([h, data]) }
  let o = 4
  for (;;) { const h = FLAC_TONE[o]; o += 4 + FLAC_TONE.readUIntBE(o + 1, 3); if (h & 0x80) break }
  const vendor = Buffer.from('fixture')
  const comments = ['ISRC=' + ISRC, ...tags].map(t => Buffer.from(t))
  const data = Buffer.concat([u32(vendor.length), vendor, u32(comments.length), ...comments.flatMap(c => [u32(c.length), c])])
  writeFileSync(path, Buffer.concat([Buffer.from('fLaC'), block(0, FLAC_TONE.subarray(8, 42)), block(0x84, data), FLAC_TONE.subarray(o)]))
}
test('legacy ISRC mapping is preserved; scoped lookup never falls back and can store multiple releases', async () => {
  const { music, fresh } = await setup()
  const one = join(music, 'one.mp3'), two = join(music, 'two.mp3')
  mp3(one, { BARCODE: A }); mp3(two, { BARCODE: B })
  writeFileSync(join(userData, 'library-index.json'), JSON.stringify({ version: 1, byIsrc: { [ISRC]: { path: one, addedAt: 'old' } } }))
  const index = fresh(); await index.ensureLoaded()
  expect(index.findExisting(ISRC)).toBe(one)
  expect(index.findExistingInAlbum(ISRC, A)).toBeNull()
  index.add(ISRC, one, 'MP3_128', A)
  index.add(ISRC, two, 'MP3_128', B)
  expect(index.findExisting(ISRC)).toBe(one)
  expect(index.findExistingInAlbum(ISRC, '0' + A)).toBe(one)
  expect(index.findExistingInAlbum(ISRC, B)).toBe(two)
  expect(index.findExistingInAlbum(ISRC, undefined)).toBeNull()
  expect(index.findExistingInAlbum(undefined, A)).toBeNull()
  expect(index.findExistingInAlbum(ISRC, '000000000000')).toBeNull()
  await index.savePromise
  const next = fresh(); await next.ensureLoaded()
  expect(next.findExistingInAlbum(ISRC, B)).toBe(two)
})
test('a scan reads real MP3 BARCODE/UPC and FLAC EAN tags, refusing conflicting or missing tags', async () => {
  const { music, fresh } = await setup()
  const one = join(music, 'one.mp3'), two = join(music, 'two.flac'), three = join(music, 'three.mp3'), conflict = join(music, 'conflict.mp3')
  mp3(one, { BARCODE: A, UPC: '0' + A }); flac(two, ['EAN=' + B])
  mp3(three, {}); mp3(conflict, { BARCODE: '123456789014', EAN: '123456789015' })
  const index = fresh(); await index.buildFromFolder(music)
  expect(index.findExistingInAlbum(ISRC, A)).toBe(one)
  expect(index.findExistingInAlbum(ISRC, B)).toBe(two)
  expect(index.findExistingInAlbum(ISRC, '123456789014')).toBeNull()
  expect(index.findExistingInAlbum(ISRC, '123456789015')).toBeNull()
  const next = fresh(); await next.ensureLoaded()
  expect(next.findExistingInAlbum(ISRC, B)).toBe(two)
  unlinkSync(one)
  expect(next.findExistingInAlbum(ISRC, A)).toBeNull()
  await next.savePromise
})
test('file overwrite invalidates old release entries even if the replacement has no barcode', async () => {
  const { music, fresh } = await setup()
  const file = join(music, 'one.flac'); flac(file, ['BARCODE=' + A])
  const index = fresh(); await index.ensureLoaded()
  index.add(ISRC, file, 'FLAC', A)
  expect(index.findExistingInAlbum(ISRC, A)).toBe(file)
  index.add('OTHER', file, 'FLAC')
  expect(index.findExistingInAlbum(ISRC, A)).toBeNull()
  await index.savePromise
})
test('rescan discards previously indexed release tags that were removed or changed', async () => {
  const { music, fresh } = await setup()
  const file = join(music, 'one.mp3'); mp3(file, { BARCODE: A })
  const index = fresh(); await index.buildFromFolder(music)
  expect(index.findExistingInAlbum(ISRC, A)).toBe(file)
  mp3(file, { BARCODE: B })
  await index.buildFromFolder(music)
  expect(index.findExistingInAlbum(ISRC, A)).toBeNull()
  expect(index.findExistingInAlbum(ISRC, B)).toBe(file)
})
