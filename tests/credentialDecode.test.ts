import { expect, test } from 'bun:test'
import { decodeCredential } from '../electron/credentialDecode'

// #227: an encrypted saved login that couldn't be decrypted (locked keychain) came back as the encrypted text,
// Deezer refused it, and the app deleted the good saved login.
const cipher = Buffer.from('not-really-encrypted-but-long-enough-to-pass-the-length-check'.repeat(3)).toString('base64')
const locked = { isEncryptionAvailable: () => true, decryptString: () => { throw new Error('keychain locked') } }
const unavailable = { isEncryptionAvailable: () => false, decryptString: () => 'never' }
const working = { isEncryptionAvailable: () => true, decryptString: (b: Buffer) => `arl:${b.length}` }

test('an encrypted login that cannot be decrypted is reported missing, never as its encrypted text', () => {
  expect(decodeCredential({ data: cipher, encrypted: true }, locked)).toBeUndefined()
})

test('an encrypted login while encryption is unavailable is reported missing too', () => {
  expect(decodeCredential({ data: cipher, encrypted: true }, unavailable)).toBeUndefined()
})

test('an encrypted login that decrypts is returned', () => {
  expect(decodeCredential({ data: cipher, encrypted: true }, working)).toBe(`arl:${Buffer.from(cipher, 'base64').length}`)
})

test('obfuscated and plaintext logins still decode', () => {
  const obfuscated = Buffer.from('my-arl').toString('base64').split('').reverse().join('')
  expect(decodeCredential({ data: obfuscated, obfuscated: true }, unavailable)).toBe('my-arl')
  expect(decodeCredential({ data: 'plain-arl' }, unavailable)).toBe('plain-arl')
  expect(decodeCredential(undefined, working)).toBeUndefined()
  expect(decodeCredential({ data: '' }, working)).toBeUndefined()
})

// Review of #227: startup restore and the legacy decrypt call kept their own decoders, which still returned the
// encrypted text when encryption was unavailable.
test('every credential path in main.ts goes through the shared decoder or refuses encrypted text', async () => {
  const { readFileSync } = await import('fs')
  const { join } = await import('path')
  const main = readFileSync(join(import.meta.dir, '../electron/main.ts'), 'utf-8')
  expect(main).toContain("const decodeField = (stored: any): string => decodeCredential(stored, safeStorage) ?? ''")
  expect(main).toMatch(/if \(!isEncrypted\) \{[\s\S]{0,120}return encryptedBase64\s*\}[\s\S]{0,140}if \(!safeStorage\.isEncryptionAvailable\(\)\) return ''/)
})
