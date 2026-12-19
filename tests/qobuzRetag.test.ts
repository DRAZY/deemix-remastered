import { expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// 2.6.0 to 2.6.7 threw a ReferenceError here, which the resolver swallowed and
// reported as "no Deezer or Qobuz match".
test('a Qobuz match comes back with its tags, copyright included', async () => {
  const { qobuzAuth } = await import('../electron/services/qobuzAuth')
  const { resolveByIsrcQobuz } = await import('../electron/services/retagger')
  const q = qobuzAuth as any
  q.isLoggedIn = () => true
  q.search = async () => ({ tracks: { items: [{ title: 'Song', isrc: 'USABC1234567', copyright: '(C) Label', performer: { name: 'Artist' }, album: { id: '9' } }] } })
  q.getAlbum = async () => ({ title: 'Album', artist: { name: 'Artist' } })
  const meta = await resolveByIsrcQobuz('usabc1234567')
  expect(meta).toMatchObject({ title: 'Song', artist: 'Artist', album: 'Album', copyright: '(C) Label', source: 'qobuz' })
})
