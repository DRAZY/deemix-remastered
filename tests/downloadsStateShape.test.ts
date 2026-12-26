import { expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { downloadsStatePayload, readDownloadsState } from '../electron/downloadsStateShape'

// A snapshot whose lists weren't arrays was saved with them replaced by [], erasing download history, and a file
// in that shape was read as empty and then overwritten.

test('a snapshot without a history list is refused, never saved as empty history', () => {
  expect(downloadsStatePayload({ downloads: [] })).toBeNull()
  expect(downloadsStatePayload({ downloads: [], downloadHistory: { 0: 'x' } })).toBeNull()
  expect(downloadsStatePayload({ downloads: 'x', downloadHistory: [] })).toBeNull()
  expect(downloadsStatePayload(null)).toBeNull()
})

test('a proper snapshot is saved as it is', () => {
  expect(JSON.parse(downloadsStatePayload({ downloads: [{ id: 'a' }], downloadHistory: [{ id: 'h' }] })!))
    .toEqual({ downloads: [{ id: 'a' }], downloadHistory: [{ id: 'h' }] })
})

test('a malformed file is reported as malformed, not read as an empty queue and history', () => {
  expect(readDownloadsState('{"downloads":[]}').status).toBe('malformed')
  expect(readDownloadsState('{"downloads":[],"downloadHistory":"x"}').status).toBe('malformed')
  expect(readDownloadsState('not json').status).toBe('malformed')
  expect(readDownloadsState('{"downloads":[1],"downloadHistory":[2]}')).toEqual({ status: 'ok', state: { downloads: [1], downloadHistory: [2] } })
})

test('main.ts uses these checks and sets a malformed file aside before anything can save over it', () => {
  const main = readFileSync(join(import.meta.dir, '../electron/main.ts'), 'utf-8')
  expect(main).toContain('const payload = downloadsStatePayload(state)')
  expect(main).toMatch(/readDownloadsState\(await readFile\(target, 'utf-8'\)\)[\s\S]{0,200}rename\(target, `\$\{target\}\.malformed-/)
  expect(main).not.toMatch(/downloadHistory: Array\.isArray\(state\.downloadHistory\) \? state\.downloadHistory : \[\]/)
})
