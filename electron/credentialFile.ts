// Reads credentials.json before a save merges into it.
// Every read error used to count as "no file yet", so a passing read failure (EIO, a locked file) started the save
// from empty and wrote the file back with only the login being saved: the other saved logins were deleted.
// Now only a missing file starts empty; a corrupt file is kept aside first; anything else stops the save.

export interface CredentialFileIo {
  readFile(path: string): Promise<string>
  rename(from: string, to: string): Promise<void>
}

export async function readCredentialFileForSave(path: string, io: CredentialFileIo, now = Date.now()): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = await io.readFile(path)
  } catch (e: any) {
    if (e?.code === 'ENOENT') return {} // first save
    throw new Error(`Could not read the saved logins (${e?.code || e?.message || 'unknown error'}); nothing was changed`)
  }
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch { /* corrupt: handled below */ }
  // Unreadable as JSON: keep the original beside it before starting over, so nothing is lost for good.
  await io.rename(path, `${path}.corrupt-${now}`)
  return {}
}
