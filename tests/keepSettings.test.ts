import { afterEach, beforeEach, expect, test } from 'bun:test'

// Minimal browser surface the stores touch outside Vue.
const memory = new Map<string, string>()
;(globalThis as any).window = (globalThis as any).window ?? {
  matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
}
;(globalThis as any).localStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k)
}

const realFetch = globalThis.fetch
const secure: Record<string, string> = {}
beforeEach(() => {
  for (const k of Object.keys(secure)) delete secure[k]
  globalThis.fetch = (async () => new Response('{}', { status: 200 })) as any
  ;(window as any).electronAPI = {
    getServerPort: async () => 6595,
    storage: {
      saveSettings: async () => ({ success: true }),
      saveProfiles: async () => ({ success: true }),
      saveCredentials: async (c: any) => { Object.assign(secure, c); return { success: true } }
    }
  }
})
afterEach(() => { globalThis.fetch = realFetch; delete (window as any).electronAPI })

const logins = {
  arl: 'my-arl', spotifyClientId: 'sid', spotifyClientSecret: 'ssecret', spotifyUsername: 'me',
  qobuzUserId: '1', qobuzToken: 'qtoken', qobuzAppId: 'app', qobuzAppSecret: 'appsecret'
}
async function stores() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSettingsStore } = await import('../src/stores/settingsStore')
  const { useProfileStore } = await import('../src/stores/profileStore')
  const store = useSettingsStore()
  Object.assign(store.settings, logins, { downloadPath: '/my/music' })
  return { store, profiles: useProfileStore() }
}

test('presets, reset and import keep the download folder and every login', async () => {
  const { store, profiles } = await stores()
  const kept = { ...logins, downloadPath: '/my/music' }
  for (const p of profiles.builtInProfiles) {
    profiles.applyProfile(p.id)
    expect(store.settings).toMatchObject(kept)
    expect(profiles.isModified).toBe(false)
  }
  store.resetSettings()
  expect(store.settings).toMatchObject(kept)
  expect(store.importSettings(JSON.stringify({ quality: '128', arl: 'other' }))).toBe(true)
  expect(store.settings).toMatchObject({ ...kept, quality: '128' })
})

test('a profile or import that names a folder still switches to it', async () => {
  const { store, profiles } = await stores()
  const mine = profiles.saveCurrentAsProfile('Mine')
  store.settings.downloadPath = '/elsewhere'
  expect(profiles.isModified).toBe(true)
  profiles.applyProfile(mine.id)
  expect(store.settings.downloadPath).toBe('/my/music')
  store.importSettings(JSON.stringify({ downloadPath: '/imported' }))
  expect(store.settings.downloadPath).toBe('/imported')
})

test('reset undoes tag choices, however often it is used', async () => {
  const { store } = await stores()
  const genre = store.settings.tags.genre
  for (let i = 0; i < 2; i++) {
    store.settings.tags.genre = !genre
    store.resetSettings()
    expect(store.settings.tags.genre).toBe(genre)
  }
})

test('logins restored from a backup are saved to secure storage', async () => {
  const { store } = await stores()
  const { useBackupStore } = await import('../src/stores/backupStore')
  const restore = (credentials: object) => useBackupStore().applyBackup({ segments: { credentials } } as any, { credentials: true } as any)
  const result = await restore({ arl: 'backup-arl', spotifyClientId: 'bid', spotifyClientSecret: 'bsecret', spotifyUsername: 'them' })
  expect(result.credentials).toBe('ok')
  expect(secure).toMatchObject({ arl: 'backup-arl', spotifyClientId: 'bid', spotifyClientSecret: 'bsecret', spotifyUsername: 'them' })
  await restore({ arl: '', spotifyClientId: '', spotifyClientSecret: '', spotifyUsername: '' })
  expect(secure.arl).toBe('backup-arl')
  expect(store.settings.arl).toBe('backup-arl')
})

// With the keychain locked, the saved Spotify login reads as empty. Restoring a Deezer-only backup then wrote that
// empty value back, which deleted the saved Spotify login.
test('restoring a backup without a Spotify login leaves the saved one alone, even when it reads as empty', async () => {
  const { store } = await stores()
  const { useBackupStore } = await import('../src/stores/backupStore')
  Object.assign(secure, { spotifyClientId: 'saved-id', spotifyClientSecret: 'saved-secret', spotifyUsername: 'me' })
  store.settings.spotifyClientId = ''
  store.settings.spotifyClientSecret = ''
  const result = await useBackupStore().applyBackup({ segments: { credentials: { arl: 'backup-arl' } } } as any, { credentials: true } as any)
  expect(result.credentials).toBe('ok')
  expect(secure.arl).toBe('backup-arl')
  expect(secure).toMatchObject({ spotifyClientId: 'saved-id', spotifyClientSecret: 'saved-secret', spotifyUsername: 'me' })
})

// A save that can't reach secure storage (the saved-logins file couldn't be read) must fail the restore, not
// report success while the login went nowhere safe.
test('a restore whose login save fails reports an error', async () => {
  await stores()
  const { useBackupStore } = await import('../src/stores/backupStore')
  ;(window as any).electronAPI.storage.saveCredentials = async () => ({ success: false, error: 'Could not read the saved logins (EIO); nothing was changed' })
  const result = await useBackupStore().applyBackup({ segments: { credentials: { arl: 'backup-arl' } } } as any, { credentials: true } as any)
  expect(result.credentials).toBe('error')
})
