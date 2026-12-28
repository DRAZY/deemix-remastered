// Library index for opt-in "skip duplicates already in my library" (de-dup by ISRC).
//
// Identity = ISRC (stable across album versions), NOT filename/path. The index maps
// ISRC -> the on-disk path of a file we already have. When the toggle is on, a new
// download whose ISRC is already in the index is skipped (it's the same recording,
// just a different release/playlist). Tracks with no ISRC are never deduped.
//
// Persisted as library-index.json in userData, written race-safe via safeWriteJson
// + a serialized save-promise chain (same pattern as playlistSync/artistSync).
import { app } from 'electron'
import { join, extname } from 'path'
import * as fs from 'fs'
import { readFile, readdir, stat } from 'fs/promises'
import { safeWriteJson } from './playlistSync'
import { readTags } from './retagger'
import { normalizeAlbumBarcode } from './albumBarcode'
import { isLowerTier } from './audioProbe'

interface LibraryIndexEntry {
  path: string
  addedAt: string
}

interface LibraryIndexState {
  version: 1
  byIsrc: Record<string, LibraryIndexEntry>
  byAlbumIsrc?: Record<string, LibraryIndexEntry>
}

const AUDIO_EXTS = new Set(['.mp3', '.flac'])

class LibraryIndex {
  private state: LibraryIndexState = { version: 1, byIsrc: {} }
  private loaded = false
  // One load, shared by every caller: a second read finishing later would replace entries added after the first
  private loading: Promise<void> | null = null
  private savePromise: Promise<void> = Promise.resolve()

  private getPath(): string {
    return join(app.getPath('userData'), 'library-index.json')
  }

  private norm(isrc: string): string {
    return isrc.trim().toUpperCase()
  }

  /** Load the index from disk once. Safe to call repeatedly. */
  ensureLoaded(): Promise<void> {
    return (this.loading ??= this.load())
  }

  private async load(): Promise<void> {
    try {
      const data = await readFile(this.getPath(), 'utf-8')
      const parsed = JSON.parse(data)
      if (parsed && typeof parsed === 'object' && parsed.byIsrc && typeof parsed.byIsrc === 'object') {
        this.state = { version: 1, byIsrc: parsed.byIsrc, byAlbumIsrc: parsed.byAlbumIsrc && typeof parsed.byAlbumIsrc === 'object' ? parsed.byAlbumIsrc : {} }
      }
    } catch (err: any) {
      if (err.code !== 'ENOENT') {
        console.error('[LibraryIndex] Failed to load index:', err.message)
      }
      this.state = { version: 1, byIsrc: {} }
    }
    this.loaded = true
  }

  private save(): Promise<void> {
    this.savePromise = this.savePromise.then(async () => {
      try {
        await safeWriteJson(this.getPath(), this.state)
      } catch (err: any) {
        console.error('[LibraryIndex] Failed to save index:', err.message)
      }
    })
    return this.savePromise
  }

  /**
   * Return the existing on-disk path for this ISRC, or null if we don't have it.
   * Evicts stale entries (file moved/deleted by the user) so a re-download proceeds.
   */
  findExisting(isrc: string | null | undefined): string | null {
    if (!isrc) return null
    const key = this.norm(isrc)
    const entry = this.state.byIsrc[key]
    if (!entry) return null
    if (!fs.existsSync(entry.path)) {
      delete this.state.byIsrc[key]
      this.save()
      return null
    }
    return entry.path
  }

  /** In album-scoped mode missing release identity must never fall back to an
   * ISRC-only match (which could be the intro on an entirely different album). */
  findExistingInAlbum(isrc: string | null | undefined, barcode: unknown): string | null {
    const key = this.albumKey(isrc, barcode)
    const entries = this.state.byAlbumIsrc
    if (!key || !entries?.[key]) return null
    const entry = entries[key]
    if (fs.existsSync(entry.path)) return entry.path
    delete entries[key]
    void this.save()
    return null
  }

  private albumKey(isrc: string | null | undefined, barcode: unknown): string | undefined {
    const release = normalizeAlbumBarcode(barcode)
    return release && isrc?.trim() ? release + ':' + this.norm(isrc) : undefined
  }

  private recordAlbum(key: string, filePath: string, written?: string): boolean {
    const entries = this.state.byAlbumIsrc ??= {}
    const existing = entries[key]
    if (existing && fs.existsSync(existing.path) &&
        !(written && existing.path !== filePath && isLowerTier(existing.path, written))) return false
    entries[key] = { path: filePath, addedAt: new Date().toISOString() }
    return true
  }

  /**
   * Record an ISRC -> path mapping. Keeps the first still-on-disk entry we saw.
   * `written` is the format a download has just written to filePath. Leave it out when the file was already
   * there and the download was skipped: only a real write says what the file holds now.
   */
  add(isrc: string | null | undefined, filePath: string, written?: string, barcode?: unknown): void {
    if (!filePath || (!isrc && !written)) return
    // Every download records its track here, but only "skip tracks already in my library" loaded the saved
    // index. With that option off, the first download after a restart replaced the file with itself (#237).
    if (!this.loaded) {
      void this.ensureLoaded().then(() => this.add(isrc, filePath, written, barcode))
      return
    }
    const key = isrc ? this.norm(isrc) : ''
    let changed = false
    // The file was written over: another recording indexed at this path is not there any more.
    if (written) {
      for (const [other, entry] of Object.entries(this.state.byIsrc)) {
        if (other !== key && entry?.path === filePath) { delete this.state.byIsrc[other]; changed = true }
      }
    }
    const existing = key ? this.state.byIsrc[key] : undefined
    // Already tracked and valid, unless this download wrote a better copy somewhere else (the MP3 kept, a FLAC added)
    const keep = existing && fs.existsSync(existing.path) && !(written && existing.path !== filePath && isLowerTier(existing.path, written))
    if (key && !keep) {
      this.state.byIsrc[key] = { path: filePath, addedAt: new Date().toISOString() }
      changed = true
    }
    const albumKey = this.albumKey(isrc, barcode)
    if (written) {
      // A write at this path invalidates any other release/recording identity
      // previously recorded there, even if the new track has no barcode.
      for (const [other, entry] of Object.entries(this.state.byAlbumIsrc || {})) {
        if (other !== albumKey && entry.path === filePath) {
          delete this.state.byAlbumIsrc![other]
          changed = true
        }
      }
    }
    if (albumKey && this.recordAlbum(albumKey, filePath, written)) changed = true
    if (changed) this.save()
  }

  count(): number {
    return Object.keys(this.state.byIsrc).length
  }

  /**
   * One-time backfill: walk a folder recursively, read each audio file's ISRC, and
   * populate the index so the feature works against a pre-existing library.
   * Returns counts so the UI can report what happened.
   */
  async buildFromFolder(
    rootPath: string,
    onProgress?: (scanned: number) => void
  ): Promise<{ scanned: number; indexed: number; noIsrc: number }> {
    await this.ensureLoaded()
    let scanned = 0
    let indexed = 0
    let noIsrc = 0

    const files: string[] = []
    const walk = async (dir: string): Promise<void> => {
      let entries: string[]
      try {
        entries = await readdir(dir)
      } catch {
        return
      }
      for (const name of entries) {
        const full = join(dir, name)
        let st
        try {
          st = await stat(full)
        } catch {
          continue
        }
        if (st.isDirectory()) {
          await walk(full)
        } else if (AUDIO_EXTS.has(extname(name).toLowerCase())) {
          files.push(full)
        }
      }
    }
    await walk(rootPath)

    // The rescan reads tags again, so discard previous release identities for
    // the files being scanned (they may have been retagged). Retain other folders.
    const scannedPaths = new Set(files)
    for (const [key, entry] of Object.entries(this.state.byAlbumIsrc || {})) {
      if (scannedPaths.has(entry.path)) delete this.state.byAlbumIsrc![key]
    }

    for (const file of files) {
      scanned++
      try {
        const { isrc, barcode } = await readTags(file)
        if (isrc) {
          const key = this.norm(isrc)
          // Don't clobber an existing valid entry; first seen wins.
          if (!this.state.byIsrc[key] || !fs.existsSync(this.state.byIsrc[key].path)) {
            this.state.byIsrc[key] = { path: file, addedAt: new Date().toISOString() }
          }
          const albumKey = this.albumKey(isrc, barcode)
          if (albumKey) this.recordAlbum(albumKey, file)
          indexed++
        } else {
          noIsrc++
        }
      } catch {
        noIsrc++
      }
      if (onProgress && scanned % 50 === 0) onProgress(scanned)
    }

    await this.save()
    if (onProgress) onProgress(scanned)
    return { scanned, indexed, noIsrc }
  }
}

export const libraryIndex = new LibraryIndex()
