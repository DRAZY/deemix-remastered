// One Retag session for the whole app (not per page visit): leaving the Retag page and coming back keeps a running
// retag going and shows its progress, and the one-run-at-a-time guard covers every visit.
import { ref, reactive } from 'vue'
import { createRetagRuns } from './retagRuns'

export interface ScannedFile {
  path: string
  name: string
  format: 'mp3' | 'flac' | null
  isrc: string | null
  status: 'matched' | 'no-isrc' | 'unsupported' | 'unreadable'
}
export interface TagChange { field: string; tag?: string; from: string | null; to: string }
export interface FileResult {
  status: 'updated' | 'skipped' | 'failed' | 'preview' | 'pending'
  preview?: boolean // the mode this row was run in, so its retry runs the same way
  fields?: Readonly<Record<string, boolean>> // and the fields it was run with: a retry repeats exactly that attempt
  changes: TagChange[]
  unavailable?: string[]
  unchanged?: string[]
  kept?: string[]  // release tags left alone because the file already had a different value
  withheld?: Array<{ field: string; why: 'album' | 'barcode' | 'number' }>  // empty release tags not filled, and why
  reason?: string
  error?: string
  source?: 'deezer' | 'qobuz'  // which catalog sourced the tags (#108) — disclosed as a chip
}

// Fields the public API can source. UPC + Label default ON (the gap users hit);
// the rest are opt-in so we never silently overwrite carefully-tagged data.
export const fieldKeys = [
  'albumBarcode', 'albumLabel', 'copyright', 'releaseType', 'replayGain', 'genre', 'isrc', 'year', 'date', 'bpm', 'trackLength',
  'trackNumber', 'trackTotal', 'discNumber', 'explicitLyrics', 'albumArtist', 'album', 'artist', 'title'
] as const
export type FieldKey = typeof fieldKeys[number]
export const DEFAULT_FIELDS: Record<FieldKey, boolean> = {
  albumBarcode: true, albumLabel: true, copyright: true, releaseType: true, replayGain: false, genre: false, isrc: false, year: false, date: false,
  bpm: false, trackLength: false, trackNumber: false, trackTotal: false, discNumber: false,
  explicitLyrics: false, albumArtist: false, album: false, artist: false, title: false
}

export function createRetagSession() {
  const folder = ref<string>('')
  const isScanning = ref(false)
  const isRunning = ref(false)
  const dryRun = ref(false)
  const cancelRequested = ref(false)
  // Off by default and after every run: by default a retag only fills tags a file lacks (#223).
  const replaceExisting = ref(false)
  const overwriteShown = ref(false) // the results on screen came from a run that replaced existing details
  const runs = createRetagRuns()
  const files = ref<ScannedFile[]>([])
  const results = reactive<Record<string, FileResult>>({})
  const progress = reactive({ current: 0, total: 0 })
  const selected = reactive<Record<string, boolean>>({})
  const lastAttempt = ref<string | null>(null)
  const fields = reactive<Record<FieldKey, boolean>>({ ...DEFAULT_FIELDS })
  return { folder, isScanning, isRunning, dryRun, cancelRequested, replaceExisting, overwriteShown, runs, files, results, progress, selected, lastAttempt, fields }
}
export const retagSession = createRetagSession()
