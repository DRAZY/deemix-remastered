import { deezerAuth } from './deezerAuth'

interface Entry {
  id: string
  enabled: boolean
  schedule: string
  lastSyncAt: string | null
}

/**
 * Decides when the playlist and artist sync engines start a sync by themselves.
 *
 * Nothing starts without a Deezer login: every track would fail, and artist sync
 * gives up on an album after a few failed tries. "On launch" entries stay
 * pending until their sync has really started, so the ones that don't fit under
 * the limit of parallel syncs run as soon as a slot is free.
 */
export class SyncScheduler {
  private pendingLaunch = new Set<string>()
  private timer: NodeJS.Timeout | null = null

  constructor(private engine: {
    entries: () => Entry[]
    isActive: (id: string) => boolean
    hasFreeSlot: () => boolean
    sync: (id: string) => Promise<unknown>
    intervals: Record<string, number>
  }) {}

  start(): void {
    this.stop()
    this.pendingLaunch = new Set(this.engine.entries().filter(e => e.enabled && e.schedule === 'launch').map(e => e.id))
    this.timer = setInterval(this.check, 60000)
    deezerAuth.on('login', this.check)
    this.check()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    deezerAuth.removeListener('login', this.check)
  }

  /** Start everything that is due and fits. Also called when a sync ends. */
  check = (): void => {
    if (!this.timer || !deezerAuth.isLoggedIn()) return
    for (const entry of this.engine.entries()) {
      if (!this.engine.hasFreeSlot()) return
      if (!entry.enabled || this.engine.isActive(entry.id) || !this.isDue(entry)) continue
      this.pendingLaunch.delete(entry.id)
      this.engine.sync(entry.id).catch(err => console.error(`[Sync] Scheduled sync failed for ${entry.id}:`, err))
    }
  }

  private isDue(entry: Entry): boolean {
    if (entry.schedule === 'launch') return this.pendingLaunch.has(entry.id)
    const lastSync = entry.lastSyncAt ? new Date(entry.lastSyncAt).getTime() : 0
    return Date.now() - lastSync >= this.engine.intervals[entry.schedule]
  }
}
