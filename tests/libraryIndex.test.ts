import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import fs from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

let dir = '', file = ''
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), 'deemix-index-'))
  file = join(dir, 'library-index.json')
  fs.writeFileSync(join(dir, 'song.mp3'), 'x')
  fs.writeFileSync(file, JSON.stringify({ version: 1, byIsrc: Object.fromEntries(['OLD1', 'OLD2'].map(k => [k, { path: join(dir, 'song.mp3'), addedAt: '' }])) }))
})
afterEach(() => { for (const f of fs.readdirSync(dir)) fs.unlinkSync(join(dir, f)); fs.rmdirSync(dir) })

async function freshIndex() {
  const { libraryIndex } = await import('../electron/services/libraryIndex')
  const index = new (libraryIndex as any).constructor()
  index.getPath = () => file
  return index
}
const onDisk = () => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).byIsrc).sort()
const settle = () => new Promise(r => setTimeout(r, 60))

test('a download with "skip duplicates" off adds to the index instead of replacing it', async () => {
  const index = await freshIndex()
  index.add('new1', join(dir, 'song.mp3'))
  index.add('new2', join(dir, 'song.mp3'))
  await settle()
  expect(onDisk()).toEqual(['NEW1', 'NEW2', 'OLD1', 'OLD2'])
  expect(index.findExisting('OLD1')).toBe(join(dir, 'song.mp3'))
})
