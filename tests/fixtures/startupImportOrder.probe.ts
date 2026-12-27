// Run by startupImportOrder.test.ts in its own bun process, so no other test file's electron stand-in is loaded first.
// The production import graph, unmodified: electron/main.ts loads its modules in this order, and the services
// import each other in a circle (downloader → libraryIndex → playlistSync → downloader). A sync engine that
// touches the downloader while it is being constructed crashes the app at startup, before any window opens.
//
import { expect, mock, test } from 'bun:test'
import { readFileSync } from 'fs'
import { tmpdir } from 'os'
const TREE = require('path').join(import.meta.dir, '..', '..') // the repository itself
const stub: any = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : stub), apply: () => stub, construct: () => stub })
mock.module('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0', on() {}, whenReady: () => new Promise(() => {}), requestSingleInstanceLock: () => true, isPackaged: false, quit() {}, exit() {} },
  safeStorage: { isEncryptionAvailable: () => false },
  autoUpdater: stub, BrowserWindow: stub, ipcMain: stub, shell: stub, dialog: stub, session: stub, nativeTheme: stub, Menu: stub, screen: stub, net: stub, Notification: stub, nativeImage: stub, clipboard: stub, powerMonitor: stub, Tray: stub
}))
console.log = () => {}

test('startup: the modules electron/main.ts imports load, in its order, without touching a module that is still loading', async () => {
  // Exactly the local imports of electron/main.ts, in file order.
  const main = readFileSync(TREE + '/electron/main.ts', 'utf8')
  const imports = Array.from(main.matchAll(/^import .* from '(\.\/[^']+)'/gm)).map(m => m[1])
  // ./server comes before the engines, so the circle is entered from the downloader's side, as in the app.
  expect(imports.indexOf('./server')).toBeGreaterThanOrEqual(0); expect(imports.indexOf('./server')).toBeLessThan(imports.indexOf('./services/playlistSync'))
  expect(imports).toContain('./services/artistSync')
  for (const path of imports) await import(TREE + '/electron/' + path.slice(2) + '.ts')
  const { downloader } = await import(TREE + '/electron/services/downloader.ts')
  const { playlistSync } = await import(TREE + '/electron/services/playlistSync.ts')
  const { artistSync } = await import(TREE + '/electron/services/artistSync.ts')
  expect(typeof downloader.clearAll).toBe('function'); expect(typeof playlistSync.init).toBe('function'); expect(typeof artistSync.init).toBe('function')
})
