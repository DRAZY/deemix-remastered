// The production import graph, unmodified: electron/main.ts loads its modules in this order, and the services
// import each other in a circle (downloader → libraryIndex → playlistSync → downloader). A sync engine that
// touches the downloader while it is being constructed crashes the app at startup, before any window opens.
// The check runs in its own process (fixtures/startupImportOrder.probe.ts): in the shared test process another
// file's electron stand-in may already be loaded, which would make the check meaningless.
import { expect, test } from 'bun:test'
import { join } from 'path'

test('startup: the modules electron/main.ts imports load, in its order, without touching a module that is still loading', () => {
  const run = Bun.spawnSync([process.execPath, 'test', './tests/fixtures/startupImportOrder.probe.ts'], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const out = run.stdout.toString() + run.stderr.toString()
  expect(out).toContain('1 pass')
  expect(run.exitCode).toBe(0)
}, 60_000)
