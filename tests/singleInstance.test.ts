import { expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'

// #225: two running copies wrote over each other's settings, queue and sync files. main.ts can't run outside
// Electron, so this checks its shape; the RC test plan launches the app twice for the real proof.
const main = readFileSync(join(import.meta.dir, '../electron/main.ts'), 'utf-8')

test('the app takes the single-instance lock before it starts anything', () => {
  const lock = main.indexOf('app.requestSingleInstanceLock()')
  expect(lock).toBeGreaterThan(-1)
  expect(lock).toBeLessThan(main.indexOf('app.whenReady()'))
})

test('a second copy leaves with app.exit, which skips the quit handlers that save state', () => {
  expect(main).toMatch(/if \(!isPrimaryInstance\) \{\s*app\.exit\(0\)/)
  expect(main).not.toMatch(/if \(!isPrimaryInstance\) \{\s*app\.quit\(\)/)
})

test('startup and the quit handler do nothing in a second copy', () => {
  expect(main).toMatch(/app\.whenReady\(\)\.then\(async \(\) => \{\s*if \(!isPrimaryInstance\) return/)
  expect(main).toMatch(/app\.on\('before-quit', async \(\) => \{\s*if \(!isPrimaryInstance\) return/)
})

test('the first copy brings its window forward when a second launch is attempted', () => {
  expect(main).toMatch(/app\.on\('second-instance'[\s\S]{0,800}mainWindow\.focus\(\)/)
})

// Review of #225: a windowless macOS app swallowed a second launch.
test('a second launch opens a window when none is open, once startup is done', () => {
  expect(main).toMatch(/app\.on\('second-instance'[\s\S]{0,400}if \(!mainWindow \|\| mainWindow\.isDestroyed\(\)\) \{\s*(\/\/[^\n]*\n\s*)*if \(startupDone\) createWindow\(\)/)
  expect(main).toMatch(/createWindow\(\)\s*startupDone = true/)
})

test('only the AppImage restart releases the lock, and a failed update takes it back', async () => {
  const { readFileSync } = await import('fs')
  const upd = readFileSync(join(import.meta.dir, '../electron/appUpdate.ts'), 'utf-8')
  // Released only for an AppImage, right before installing, and re-requested if the install throws
  expect(upd).toMatch(/const appImage = process\.platform === 'linux' && !!process\.env\.APPIMAGE\s*if \(appImage\) app\.releaseSingleInstanceLock\(\)\s*try \{\s*autoUpdater\.quitAndInstall\(true, true\)\s*\} catch \(e\) \{\s*if \(appImage\) app\.requestSingleInstanceLock\(\)/)
  // ...and when electron-updater reports the failure as an error event
  expect(upd).toMatch(/autoUpdater\.on\('error'[\s\S]{0,400}process\.env\.APPIMAGE\) app\.requestSingleInstanceLock\(\)/)
  // The portable swap waits for this copy to exit, so it never releases the lock
  expect(upd.match(/releaseSingleInstanceLock/g)?.length).toBe(1)
})
