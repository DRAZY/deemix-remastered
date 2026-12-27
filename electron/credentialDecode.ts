// Decodes one stored credential from credentials.json (storage:loadCredentials in main.ts).
// An encrypted value that can't be decrypted right now (a locked keychain, a keyring that isn't unlocked at
// login) decodes to undefined and stays saved for the next launch. It used to fall through and come back as the
// encrypted text itself: Deezer refused that as a login and the app then deleted the good saved login (#227).

export interface StoredCredential {
  data: string
  encrypted?: boolean
  obfuscated?: boolean
}

export interface Decryptor {
  isEncryptionAvailable(): boolean
  decryptString(buffer: Buffer): string
}

export function decodeCredential(stored: StoredCredential | undefined, safeStorage: Decryptor): string | undefined {
  if (!stored || !stored.data) return undefined

  if (stored.encrypted) {
    if (!safeStorage.isEncryptionAvailable()) return undefined
    try {
      return safeStorage.decryptString(Buffer.from(stored.data, 'base64'))
    } catch {
      return undefined
    }
  }

  // Obfuscated (base64 reversed): written when encryption wasn't available
  if (stored.obfuscated) {
    try {
      return Buffer.from(stored.data.split('').reverse().join(''), 'base64').toString('utf-8')
    } catch {
      // fall through to plaintext
    }
  }

  // Legacy plaintext storage
  return stored.data
}
