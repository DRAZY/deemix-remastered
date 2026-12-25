import { expect, test } from 'bun:test'
import { readCredential } from '../electron/services/storedCredential'

const keychain = (available: boolean, unlocked = true) => ({
  isEncryptionAvailable: () => available,
  decryptString: (b: Buffer) => { if (!unlocked) throw new Error('locked'); return b.toString().replace('secret:', '') }
})
const encrypted = { data: Buffer.from('secret:login').toString('base64'), encrypted: true }

test('an encrypted login that cannot be read is no login, not scrambled text', () => {
  expect(readCredential(encrypted, keychain(true))).toBe('login')
  expect(readCredential(encrypted, keychain(true, false))).toBeUndefined()
  expect(readCredential(encrypted, keychain(false))).toBeUndefined()
})

test('logins saved in the other ways are still read', () => {
  const obfuscated = Buffer.from('login').toString('base64').split('').reverse().join('')
  expect(readCredential({ data: obfuscated, encrypted: false, obfuscated: true }, keychain(false))).toBe('login')
  expect(readCredential({ data: 'login' }, keychain(true))).toBe('login')
  expect(readCredential(undefined, keychain(true))).toBeUndefined()
})
