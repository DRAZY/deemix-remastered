// Run state for RetagView (no Vue). One run at a time. A run takes its folder, fields and mode when it starts, and
// uses up the "replace existing" tick in that same step, so one tick can never authorise a second run. Starting a
// run, picking a folder or rescanning supersedes every earlier run: nothing more is sent for it or shown from it.
export interface RetagRun {
  readonly generation: number
  readonly folder: string
  readonly fields: Readonly<Record<string, boolean>>
  readonly replaceExisting: boolean // consent to overwrite, for this run only
  readonly preview: boolean
  readonly modeChanged: boolean     // the results on screen came from the other mode: clear them before this run's
}
export interface RunSink {
  pending(path: string): void
  result(path: string, data: any): void
  failed(path: string, message: string): void
  done(): void
}
export function createRetagRuns() {
  let generation = 0
  let active: RetagRun | null = null
  let lastMode: boolean | null = null
  const isCurrent = (run: RetagRun) => run.generation === generation
  return {
    /** Folder picked or rescanned: any run in flight is superseded and the mode on screen is forgotten. */
    invalidate(): void { generation++; active = null; lastMode = null },
    isCurrent,
    /** Start a run, or return null while another is still out. `consent` is the tick box: read once, then cleared. */
    start(folder: string, fields: Record<string, boolean>, consent: { value: unknown }, preview: boolean): RetagRun | null {
      if (active) return null
      const replace = consent.value === true
      consent.value = false
      generation++
      active = Object.freeze({ generation, folder, fields: Object.freeze({ ...fields }), replaceExisting: replace, preview, modeChanged: lastMode !== null && lastMode !== replace })
      lastMode = replace
      return active
    },
    /** Send a run's files one at a time. Every update goes through `sink`, and only while the run is current. */
    async drive(run: RetagRun, paths: string[], post: (body: object) => Promise<any>, sink: RunSink, stop: () => boolean = () => false, gapMs = 250): Promise<void> {
      try {
        for (const path of paths) {
          if (!isCurrent(run) || stop()) break
          sink.pending(path)
          let data: any
          let error = ''
          try { data = await post({ path, folder: run.folder, fields: run.fields, dryRun: run.preview, replaceExisting: run.replaceExisting }) } catch (e: any) { error = e?.message || 'failed' }
          if (!isCurrent(run)) return // superseded while the request was out: show nothing
          if (error) sink.failed(path, error); else sink.result(path, data)
          await new Promise(resolve => setTimeout(resolve, gapMs)) // a small gap between catalog calls
        }
      } finally {
        if (active === run) { active = null; sink.done() }
      }
    }
  }
}
