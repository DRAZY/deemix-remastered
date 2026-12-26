import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { DEEZER_LOGIN_PARTITION, QOBUZ_LOGIN_PARTITION, bannerCss, forgetDeezerLogin, isDeezerCookieDomain, oldLoginPartitionDirs } from '../electron/loginPartitions'

// GHSA-f3j4-g83w-wx4q (@radialmonster): a browser login left the Deezer token unencrypted on disk.
describe('login sessions', () => {
  test('both login partitions are in memory only', () => {
    expect(DEEZER_LOGIN_PARTITION.startsWith('persist:')).toBe(false)
    expect(QOBUZ_LOGIN_PARTITION.startsWith('persist:')).toBe(false)
  })
  test('no window in the main process uses a persistent partition', () => {
    const main = readFileSync(join(import.meta.dir, '../electron/main.ts'), 'utf8')
    expect(main).not.toMatch(/['"`]persist:/)
    expect(main).toContain('fromPartition(DEEZER_LOGIN_PARTITION)')
    expect(main).toContain('fromPartition(QOBUZ_LOGIN_PARTITION)')
  })
  test("startup deletes exactly the folders 2.6.8's persistent partitions left", () => {
    expect(oldLoginPartitionDirs('/u')).toEqual([join('/u', 'Partitions', 'deezer-login'), join('/u', 'Partitions', 'qobuz-login')])
  })
  test('the ARL is only taken from deezer.com itself', () => {
    expect(isDeezerCookieDomain('.deezer.com')).toBe(true)
    expect(isDeezerCookieDomain('www.deezer.com')).toBe(true)
    expect(isDeezerCookieDomain('deezer.com')).toBe(true)
    expect(isDeezerCookieDomain('deezer.com.evil.example')).toBe(false)
    expect(isDeezerCookieDomain('notdeezer.com')).toBe(false)
    expect(isDeezerCookieDomain('mydeezer-login.net')).toBe(false)
    expect(isDeezerCookieDomain('')).toBe(false)
  })
})

// Deezer's timed security check ends back on its login page and asks for the login once more. Clearing every cookie
// each time the window opens threw the passed check away, so it started over.
describe('Deezer security check', () => {
  function fakeSession(names: string[], removeFails = false) {
    let jar = names.map((name) => ({ name, domain: '.deezer.com', path: '/' }))
    const cleared: any[] = []
    return {
      cleared, names: () => jar.map((c) => c.name),
      clearStorageData: async (o?: any) => { cleared.push(o); if (!o) jar = [] },
      cookies: {
        get: async () => [...jar],
        remove: async (url: string, name: string) => {
          if (removeFails) throw new Error('no')
          expect(url).toBe('https://deezer.com/')
          jar = jar.filter((c) => c.name !== name)
        }
      }
    }
  }
  test('the login is forgotten, a passed check is not', async () => {
    const s = fakeSession(['arl', 'sid', 'jwt', 'refresh-token', '_abck', 'bm_sz', 'ak_bmsc', 'sec_cpt', 'something-new'])
    await forgetDeezerLogin(s as any)
    expect(s.names()).toEqual(['_abck', 'bm_sz', 'ak_bmsc', 'sec_cpt'])
    expect(s.cleared[0].storages).toContain('localstorage')
    expect(s.cleared[0].storages).not.toContain('cookies')
  })
  test('if a cookie cannot be removed, everything goes', async () => {
    const s = fakeSession(['arl', '_abck'], true)
    await forgetDeezerLogin(s as any)
    expect(s.names()).toEqual([])
  })
  test('the hint cannot break out of its CSS string', () => {
    expect(bannerCss('a"} body{display:none} \\ \n b')).toContain('content: "a} body{display:none}    b"')
  })
  test('the note pushes the login page down instead of covering its logo', () => {
    expect(bannerCss('a')).toContain('display: block')
    expect(bannerCss('a')).not.toMatch(/position: (fixed|absolute)/)
  })
})
