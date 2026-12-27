import { expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { readCredentialFileForSave } from '../electron/credentialFile'

// Every read error used to count as "no file yet", so a passing failure started a credential save from empty and
// deleted the other saved logins.
const err = (code: string) => Object.assign(new Error(code), { code })

test('a missing file starts empty', async () => {
  const io = { readFile: async () => { throw err('ENOENT') }, rename: async () => { throw new Error('no rename') } }
  expect(await readCredentialFileForSave('/c.json', io)).toEqual({})
})

test('any other read error stops the save instead of starting empty', async () => {
  for (const code of ['EIO', 'EACCES', 'EBUSY']) {
    const io = { readFile: async () => { throw err(code) }, rename: async () => {} }
    await expect(readCredentialFileForSave('/c.json', io)).rejects.toThrow('nothing was changed')
  }
})

test('the saved logins are returned to merge into', async () => {
  const io = { readFile: async () => '{"arl":{"data":"x","encrypted":true},"spotifyClientId":{"data":"y"}}', rename: async () => {} }
  expect(Object.keys(await readCredentialFileForSave('/c.json', io))).toEqual(['arl', 'spotifyClientId'])
})

test('a corrupt file is kept aside before starting over', async () => {
  const moved: string[] = []
  const io = { readFile: async () => 'not json', rename: async (a: string, b: string) => { moved.push(`${a} -> ${b}`) } }
  expect(await readCredentialFileForSave('/c.json', io, 123)).toEqual({})
  expect(moved).toEqual(['/c.json -> /c.json.corrupt-123'])
})

test('the save handler uses this read and no longer swallows every error', () => {
  const main = readFileSync(join(import.meta.dir, '../electron/main.ts'), 'utf-8')
  const handler = main.slice(main.indexOf("ipcMain.handle('storage:saveCredentials'"), main.indexOf("ipcMain.handle('storage:saveCredentials'") + 1200)
  expect(handler).toContain('await readCredentialFileForSave(credentialsPath')
  expect(handler).not.toContain("// File doesn't exist yet, start fresh")
})
