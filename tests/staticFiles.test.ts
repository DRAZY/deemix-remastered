import { expect, mock, test } from 'bun:test'
import { tmpdir } from 'os'
import { join } from 'path'

mock.module('electron', () => ({
  app: { getPath: () => join(tmpdir(), 'deemix-test'), getVersion: () => '0', on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => false }
}))

async function get(path: string): Promise<{ status: number; type?: string }> {
  const { DeemixServer } = await import('../electron/server')
  const sent = { status: 0, type: undefined as string | undefined }
  const res = {
    writeHead: (status: number, headers?: Record<string, string>) => { sent.status = status; sent.type = headers?.['Content-Type'] },
    end() {}
  }
  await Object.create(DeemixServer.prototype).handleStaticFile(path, res)
  return sent
}

// On Windows every one of these was refused: the check compared the URL path with a backslashed copy of itself.
test('the Spotify help page images are served on every platform', async () => {
  for (const name of ['CreateApp', 'CreateAppForm', 'ClientIdSecret']) {
    expect(await get(`/res/InfoSpotifyFeatures/${name}.png`)).toEqual({ status: 200, type: 'image/png' })
  }
})

test('paths that leave the folder are still refused', async () => {
  for (const path of ['/res/../../package.json', '/res/..\\..\\package.json', '/res//icon.png', '/res/./icon.png']) {
    expect((await get(path)).status).toBe(403)
  }
})
