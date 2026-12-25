export interface StoredCredential {
  data?: string
  encrypted?: boolean
  obfuscated?: boolean
}

interface Decryptor {
  isEncryptionAvailable(): boolean
  decryptString(encrypted: Buffer): string
}

/**
 * Read one saved login. Undefined when there is none, and also when it is encrypted
 * but can't be read right now, for example because the keychain is locked. Never
 * return the encrypted text: it would be tried as the login, be rejected, and the
 * good one would then be deleted.
 */
export function readCredential(stored: StoredCredential | undefined, safeStorage: Decryptor): string | undefined {
  if (!stored?.data) return undefined
  if (stored.encrypted) {
    try {
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(stored.data, 'base64')) : undefined
    } catch {
      return undefined
    }
  }
  // Saved without a keychain: base64, reversed
  if (stored.obfuscated) return Buffer.from(stored.data.split('').reverse().join(''), 'base64').toString('utf-8')
  // Plain text from old versions
  return stored.data
}
