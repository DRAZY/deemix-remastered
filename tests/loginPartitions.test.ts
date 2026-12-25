import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { DEEZER_LOGIN_PARTITION, QOBUZ_LOGIN_PARTITION, isDeezerCookieDomain, oldLoginPartitionDirs } from '../electron/loginPartitions'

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
