// Loads the real <script setup> of src/views/<name>.vue for a probe: compiled with @vue/compiler-sfc into a uniquely
// named file beside the view (so its relative imports, and the probe's mock.module paths, resolve), imported, and
// deleted again at once. A copy left by a run that was killed mid-load is swept on the next run.
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parse, compileScript } from '@vue/compiler-sfc'

export const SRC = join(import.meta.dir, '..', '..', 'src')

const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

export async function loadView(name: string): Promise<any> {
  const dir = join(SRC, 'views')
  for (const f of readdirSync(dir)) {
    const m = f.match(/^__.+\.(\d+)\.\d+\.probe\.ts$/)
    if (m && !alive(Number(m[1]))) unlinkSync(join(dir, f))
  }
  const out = join(dir, `__${name}.${process.pid}.${Date.now()}.probe.ts`)
  try {
    const { descriptor } = parse(readFileSync(join(dir, `${name}.vue`), 'utf8'))
    writeFileSync(out, compileScript(descriptor, { id: name, inlineTemplate: false }).content)
    return (await import(out)).default
  } finally {
    if (existsSync(out)) unlinkSync(out)
  }
}

/** Runs the component's setup outside a mounted app (onMounted is a no-op there) and returns its bindings. */
export const setupOf = (component: any) => component.setup({}, { expose() {}, emit() {}, attrs: {}, slots: {} })

/** Requests a test holds back: `gate(key, value)` answers at once unless the test called `hold(key)` first; then it
 *  waits for `release(key)` (or `release(key, new Error())`). */
export function gates() {
  const held = new Set<string>()
  const waiting = new Map<string, (fail?: Error) => void>()
  return {
    hold: (...keys: string[]) => keys.forEach(k => held.add(k)),
    release: (key: string, fail?: Error) => { const go = waiting.get(key); if (!go) throw new Error(`nothing waiting on ${key}`); waiting.delete(key); go(fail) },
    reset: () => { held.clear(); waiting.clear() },
    gate<T>(key: string, value: () => T): Promise<T> {
      if (!held.has(key)) return Promise.resolve().then(value)
      held.delete(key)
      return new Promise<T>((resolve, reject) => waiting.set(key, fail => fail ? reject(fail) : resolve(value())))
    }
  }
}
