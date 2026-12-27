// Run by tests/retagNavigation.test.ts in its own bun process: it replaces real modules.
// Leaving the Retag page mid-run (opening Downloads, pasting a link) must not stop the run: 2.6.10 kept going, and
// 2.6.11 keeps going too, with its progress still on screen when the user comes back. One run at a time still holds.
import { expect, mock, test } from 'bun:test'
import { gates, loadView, setupOf } from './loadView'

mock.module('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
const toasts: string[] = []
mock.module('../../src/stores/toastStore', () => ({ useToastStore: () => ({ success: (m: string) => toasts.push(m), error() {}, info() {} }) }))

const g = gates()
const posted: string[] = []
;(globalThis as any).window ??= {}
;(globalThis as any).fetch = (url: string, init: any) => {
  const body = JSON.parse(init.body)
  posted.push(body.path)
  return g.gate(`file:${body.path}`, () => ({ ok: true, json: async () => ({ status: 'updated', changes: [{ field: 'albumLabel', from: null, to: 'L' }] }) }))
}
const flush = (ms = 5) => new Promise(r => setTimeout(r, ms))
const files = ['a', 'b', 'c', 'd'].map(n => ({ path: `/m/${n}.mp3`, name: `${n}.mp3`, format: 'mp3', isrc: 'X', status: 'matched' }))

test('leaving Retag mid-run keeps the run going; coming back shows it, and a second run cannot start meanwhile', async () => {
  const component = await loadView('RetagView')
  const first = setupOf(component)
  first.folder.value = '/m'
  first.files.value = files
  for (const f of files) first.selected[f.path] = true
  g.hold('file:/m/b.mp3')
  const done = first.run(false)
  await flush(400)
  expect(posted).toEqual(['/m/a.mp3', '/m/b.mp3'])
  // The user goes to Downloads and back: the first page instance is gone, a new one is set up.
  const again = setupOf(component)
  expect(again.isRunning.value).toBe(true)
  expect(again.progress.total).toBe(4)
  await again.run(false)                        // a second run is refused while the first is out
  expect(posted).toEqual(['/m/a.mp3', '/m/b.mp3'])
  g.release('file:/m/b.mp3')
  await done
  expect(posted).toEqual(['/m/a.mp3', '/m/b.mp3', '/m/c.mp3', '/m/d.mp3'])
  expect(again.isRunning.value).toBe(false)
  expect(again.progress.current).toBe(4)
  expect(files.every(f => again.results[f.path]?.status === 'updated')).toBe(true)
  expect(toasts.length).toBe(1)                 // the completion notice still comes
}, 20_000)

test('picking another folder starts from the default fields, so a field ticked earlier does not carry over', async () => {
  const component = await loadView('RetagView')
  const page = setupOf(component)
  page.fields.title = true
  ;(globalThis as any).window.electronAPI = { selectFolder: async () => '/other' }
  await page.pickFolder()
  expect(page.folder.value).toBe('/other')
  expect(page.fields.title).toBe(false)
  expect(page.fields.albumLabel).toBe(true)
})
