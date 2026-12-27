// Runs a probe file in its own bun process. Used for suites that replace a real service module (mock.module on a
// file path): in the shared test process that replacement would leak into every later file that uses the service.
import { expect } from 'bun:test'
import { join } from 'path'

export function runIsolated(probe: string, tests: number): void {
  const run = Bun.spawnSync([process.execPath, 'test', `./tests/fixtures/${probe}`], { cwd: join(import.meta.dir, '..'), stdout: 'pipe', stderr: 'pipe' })
  const out = run.stdout.toString() + run.stderr.toString()
  if (run.exitCode !== 0) console.error(out.split('\n').filter(l => /\(fail\)|error:|Expected|Received/.test(l)).slice(0, 40).join('\n'))
  expect(out).toContain(` ${tests} pass`)
  expect(out).toContain(' 0 fail')
  expect(run.exitCode).toBe(0)
}
