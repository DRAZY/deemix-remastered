import { afterEach, expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// If startup failed before the sync engines loaded their files, quitting saved their empty default state over
// the real sync lists.
const restores: (() => void)[] = []
afterEach(() => { while (restores.length) restores.pop()!() })

for (const [name, mod] of [['artist', '../electron/services/artistSync'], ['playlist', '../electron/services/playlistSync']] as const) {
  test(`${name} sync: quitting before it loaded saves nothing; after loading it saves`, async () => {
    const m: any = await import(mod)
    const eng = m.artistSync ?? m.playlistSync
    const saves: number[] = []
    const old = { save: eng.saveState, init: eng.isInitialized }
    eng.saveState = async () => { saves.push(1) }
    restores.push(() => { eng.saveState = old.save; eng.isInitialized = old.init })
    eng.isInitialized = false
    await eng.shutdown()
    expect(saves.length).toBe(0)
    eng.isInitialized = true
    await eng.shutdown()
    expect(saves.length).toBe(1)
  })
}
