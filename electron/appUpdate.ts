import { app, autoUpdater as nativeUpdater, BrowserWindow, net, powerMonitor, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import { execFile, spawn } from 'child_process'
import { closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { promisify } from 'util'
import {
  installMode, isDeveloperIdSigned, newer, parkedExePath, portableApplyCommandLine, PORTABLE_APPLY_FILE, PORTABLE_APPLY_SCRIPT, PORTABLE_UPDATE_DIR,
  portableAsset, portableOutcome, portableOutcomeMessage, verifyDigest, type InstallMode, type ManualReason, type ReleaseAsset
} from './updatePlan'
import { streamToFile } from './streamToFile'

/**
 * App updates, from GitHub Releases. A check 15 s after launch, then on the schedule the user picked in Settings,
 * again when the machine wakes past the interval, and a manual one from Settings. Results go to the renderer as
 * `update:status`; the renderer owns the Update now / Update later / Skip this version dialog. Nothing is
 * downloaded until the user says so.
 *
 * Installing (see updatePlan.installMode): "Update now" downloads with progress, then restarts into the new version.
 * If downloads are running it waits and offers "Restart now" instead, so an update never cuts one off.
 * Anything that cannot update in place (ad-hoc Mac builds, .deb, AUR, a read-only portable folder) or whose
 * in-place install failed opens the release page.
 */

export type UpdateSchedule = 'hour' | 'sixHours' | 'day' | 'launch' | 'never'

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error'
  current: string
  latest?: string
  notes?: string
  progress?: number
  error?: string
  /** Set when "Update now" means opening the release page, and why. */
  manualReason?: ManualReason | 'failed'
  /** Downloads are running, so a restart now would interrupt them. */
  busy?: boolean
}

const REPO = 'DRAZY/deemix-remastered'
const RELEASE_URL = `https://github.com/${REPO}/releases/latest`
const SCHEDULE_MS: Record<UpdateSchedule, number> = {
  hour: 60 * 60_000,
  sixHours: 6 * 60 * 60_000,
  day: 24 * 60 * 60_000,
  launch: 0,
  never: 0
}

let status: UpdateStatus = { state: 'idle', current: app.getVersion() }
let schedule: UpdateSchedule = 'launch'
let timer: NodeJS.Timeout | undefined
let launchChecked = false
let resumeHooked = false
let listenersReady = false
let lastCheckAt = 0
/** Assets of the newest release seen by the last check (the portable self-update downloads from these). */
let latestAssets: ReleaseAsset[] = []
let latestUrl = RELEASE_URL
/** Set by "Update now": restart on our own once the download is ready (unless downloads are running). */
let restartWhenReady = false
/** An in-place install failed this session: fall back to the release page until the next launch. */
let inPlaceFailed = false
let isBusy: () => boolean = () => false
let modePromise: Promise<InstallMode> | undefined
let pendingRestart: (() => void) | undefined

const portableExe = process.platform === 'win32' ? process.env.PORTABLE_EXECUTABLE_FILE : undefined

/** main.ts tells us whether downloads are running, so a finished update never cuts one off. */
export function setUpdateBusyCheck(fn: () => boolean): void {
  isBusy = fn
}

function dirWritable(dir: string): boolean {
  const probe = join(dir, `.deemix-write-test-${process.pid}`)
  try {
    writeFileSync(probe, '')
    unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

async function macDeveloperIdSigned(): Promise<boolean> {
  // process.execPath = <bundle>.app/Contents/MacOS/Deemix Remastered
  const bundle = resolve(process.execPath, '..', '..', '..')
  try {
    const { stdout, stderr } = await promisify(execFile)('/usr/bin/codesign', ['-dv', '--verbose=2', bundle], { timeout: 15000 })
    return isDeveloperIdSigned(`${stdout}\n${stderr}`)
  } catch (e) {
    console.warn('[Update] codesign check failed:', (e as Error).message)
    return false
  }
}

/** How this build installs updates; computed once (the codesign check takes a moment). */
function updateInstallMode(): Promise<InstallMode> {
  return (modePromise ??= (async () => {
    const mode = installMode({
      platform: process.platform,
      packaged: app.isPackaged,
      portableExe,
      developerIdSigned: process.platform === 'darwin' && app.isPackaged ? await macDeveloperIdSigned() : undefined,
      portableDirWritable: portableExe ? dirWritable(dirname(portableExe)) : undefined,
      appImage: process.env.APPIMAGE
    })
    console.log(`[Update] install mode: ${mode.kind}${mode.kind === 'manual' ? ` (${mode.reason})` : ''}`)
    return mode
  })())
}

/**
 * Appends one line to userData/logs/update.log and the console. Never throws. The file is opened once and its size
 * read from that handle, so there is no check-then-act on the path; past 200 KB it is truncated before the write.
 * Lines are reduced to printable ASCII and 300 characters, since some parts come from a GitHub release or a log.
 */
function updateLog(line: string): void {
  const safe = line.replace(/[^\x20-\x7E]/g, '?').slice(0, 300)
  console.log(`[Update] ${safe}`)
  let fd: number | undefined
  try {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    fd = openSync(join(dir, 'update.log'), 'a+')
    if (fstatSync(fd).size > 200_000) ftruncateSync(fd, 0)
    writeSync(fd, `${new Date().toISOString()} ${app.getVersion()} ${safe}\n`)
  } catch {
    /* the log is a convenience */
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch { /* ignore */ }
  }
}

function set(next: Partial<UpdateStatus>): void {
  status = { ...status, ...next, current: app.getVersion() }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:status', status)
  }
}

export function updateStatus(): UpdateStatus {
  return status
}

/** Ask GitHub for the latest release. */
export async function checkForUpdate(manual = false): Promise<UpdateStatus> {
  if (status.state === 'checking' || status.state === 'downloading' || status.state === 'ready') return status
  lastCheckAt = Date.now()
  set({ state: 'checking', error: undefined })
  try {
    const mode = await updateInstallMode()
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `DeemixRemastered/${app.getVersion()}` },
      signal: AbortSignal.timeout(20000)
    })
    if (!res.ok) throw new Error(`GitHub ${res.status}`)
    const rel = (await res.json()) as { tag_name: string; html_url?: string; body?: string; assets?: ReleaseAsset[] }
    const latest = rel.tag_name.replace(/^v/, '')
    latestAssets = rel.assets ?? []
    latestUrl = rel.html_url?.startsWith(`https://github.com/${REPO}/`) ? rel.html_url : RELEASE_URL
    if (newer(latest, app.getVersion())) {
      console.log(`[Update] check (${manual ? 'manual' : 'scheduled'}): ${latest} available, running ${app.getVersion()}`)
      set({
        state: 'available',
        latest,
        notes: rel.body?.slice(0, 4000),
        manualReason: inPlaceFailed ? 'failed' : mode.kind === 'manual' ? mode.reason : undefined
      })
    } else {
      console.log(`[Update] check (${manual ? 'manual' : 'scheduled'}): up to date`)
      set({ state: 'none', latest, notes: undefined, manualReason: undefined })
    }
  } catch (e) {
    console.warn('[Update] check failed:', (e as Error).message)
    set({ state: 'error', error: (e as Error).message })
  }
  return status
}

/** "Update now": download and restart into the new version, or open the release page for a manual install. */
export async function installUpdate(): Promise<void> {
  if (status.state === 'ready') return restartNow()
  if (status.state !== 'available') return
  const mode = await updateInstallMode()
  if (inPlaceFailed || mode.kind === 'manual') {
    await shell.openExternal(latestUrl)
    return
  }
  restartWhenReady = true
  set({ state: 'downloading', progress: 0, error: undefined })
  try {
    if (mode.kind === 'portable') await downloadPortable()
    else await downloadWithUpdater()
  } catch (e) {
    failInPlace(e as Error)
  }
}

/** "Restart later" after the download: stay running; the update waits in the ready state. */
export function deferRestart(): void {
  restartWhenReady = false
}

/** An in-place install went wrong: say so, keep the app running, and offer the release page instead. */
function failInPlace(err: Error): void {
  inPlaceFailed = true
  restartWhenReady = false
  console.error('[Update] in-place install failed:', err.message)
  set({ state: 'available', progress: undefined, manualReason: 'failed', error: err.message })
}

function downloaded(version: string): void {
  console.log(`[Update] ${version} ready to install`)
  const busy = isBusy()
  set({ state: 'ready', latest: version, progress: 100, busy })
  if (restartWhenReady && !busy) restartNow()
}

function restartNow(): void {
  if (status.state !== 'ready') return
  console.log(`[Update] restarting into ${status.latest}`)
  if (pendingRestart) return pendingRestart()
  // Windows installer: silent install, then start the new version. macOS: Squirrel.Mac swaps and relaunches.
  // The Linux AppImage updater starts the new version before this one has quit, and the new copy would find the
  // single-instance lock held and exit, leaving nothing running. So only there the lock is released first, and
  // taken back if the update fails and this copy keeps running. The Windows installer, Squirrel.Mac and the
  // portable swap all start the new version after this one has exited, so they keep the lock.
  setImmediate(() => {
    const appImage = process.platform === 'linux' && !!process.env.APPIMAGE
    if (appImage) app.releaseSingleInstanceLock()
    try {
      autoUpdater.quitAndInstall(true, true)
    } catch (e) {
      if (appImage) app.requestSingleInstanceLock()
      throw e
    }
  })
}

// ---- electron-updater (Windows installer, macOS Developer ID, Linux AppImage) ----

function wireUpdater(): void {
  if (listenersReady) return
  listenersReady = true
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  // The release ships no blockmaps; always fetch the whole file.
  autoUpdater.disableDifferentialDownload = true
  autoUpdater.logger = console
  autoUpdater.on('download-progress', (p) => set({ state: 'downloading', progress: Math.min(99, Math.round(p.percent)) }))
  if (process.platform === 'darwin') {
    // electron-updater reports the zip as downloaded before Squirrel.Mac has taken it and checked its code
    // signature against this app; ready means Squirrel accepted it, so a mismatch surfaces before any restart.
    let version = ''
    autoUpdater.on('update-downloaded', (info) => {
      version = info.version
      console.log(`[Update] ${info.version} zip downloaded; handing it to Squirrel.Mac`)
    })
    nativeUpdater.on('update-downloaded', () => downloaded(version || status.latest || ''))
  } else {
    autoUpdater.on('update-downloaded', (info) => downloaded(info.version))
  }
  autoUpdater.on('error', (err) => {
    // electron-updater reports a failed install here rather than throwing. If the AppImage restart had released the
    // single-instance lock, take it back, since this copy keeps running.
    if (process.platform === 'linux' && process.env.APPIMAGE) app.requestSingleInstanceLock()
    if (status.state === 'downloading' || status.state === 'ready') failInPlace(err)
    else console.warn('[Update] updater error:', err.message)
  })
}

async function downloadWithUpdater(): Promise<void> {
  wireUpdater()
  const r = await autoUpdater.checkForUpdates()
  if (!r?.updateInfo || !newer(r.updateInfo.version, app.getVersion())) throw new Error('the release has no update feed for this platform')
  await autoUpdater.downloadUpdate()
  // 'update-downloaded' follows; Squirrel.Mac has verified the signature by the time quitAndInstall runs.
}

// ---- Windows portable self-update ----

async function downloadPortable(): Promise<void> {
  const exe = portableExe as string
  const asset = portableAsset(latestAssets, process.arch)
  if (!asset) throw new Error('the release has no portable build for this machine')
  const work = join(dirname(exe), PORTABLE_UPDATE_DIR)
  rmSync(work, { recursive: true, force: true })
  mkdirSync(work, { recursive: true })
  const staging = join(work, `${asset.name}.download`)
  console.log(`[Update] portable: downloading ${asset.name}`)
  // Chromium's network stack, the same one the browser uses: Node's fetch was far slower on Windows (see streamToFile.ts).
  const started = Date.now()
  const res = await net.fetch(asset.browser_download_url, { headers: { 'User-Agent': `DeemixRemastered/${app.getVersion()}` } })
  if (!res.ok || !res.body) throw new Error(`download ${res.status} for ${asset.name}`)
  const total = Number(res.headers.get('content-length')) || asset.size || 0
  let lastPct = -1
  try {
    const result = await streamToFile(res.body as ReadableStream<Uint8Array>, staging, (got) => {
      const pct = total ? Math.min(99, Math.floor((got / total) * 100)) : 0
      if (pct !== lastPct) set({ state: 'downloading', progress: (lastPct = pct) })
    })
    const secs = Math.max(0.001, (Date.now() - started) / 1000)
    updateLog(`portable: downloaded the update, ${(result.bytes / 1e6).toFixed(1)} MB in ${secs.toFixed(1)} s (${(result.bytes / 1e6 / secs).toFixed(1)} MB/s, ${result.writes} writes)`)
    const sha = verifyDigest(result.sha256, asset.name, asset.digest)
    console.log(`[Update] portable: ${asset.name} verified, sha256 ${sha}`)
  } catch (e) {
    rmSync(work, { recursive: true, force: true })
    throw e
  }
  writeFileSync(join(work, 'version'), status.latest ?? '')
  pendingRestart = () => applyPortableAndRelaunch(exe, work, staging)
  downloaded(status.latest ?? '')
}

/**
 * Hands the swap to PORTABLE_APPLY_SCRIPT and quits. The portable exe cannot be renamed while its launcher waits for
 * Deemix to close, so the script retries after everything has closed, then starts the new exe (see updatePlan.ts).
 */
function applyPortableAndRelaunch(exe: string, work: string, staged: string): void {
  const log = join(work, 'apply.log')
  const cmdExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
  let settled = false
  const failed = (e: Error) => {
    if (settled) return
    settled = true
    pendingRestart = undefined
    rmSync(work, { recursive: true, force: true })
    failInPlace(e)
  }
  pendingRestart = () => {} // a second click must not start a second script
  try {
    writeFileSync(join(work, PORTABLE_APPLY_FILE), PORTABLE_APPLY_SCRIPT)
    const launcher = spawn(cmdExe, [portableApplyCommandLine(cmdExe, staged, exe, log)], {
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: work
    })
    launcher.on('error', failed)
    // Windows ends the launcher together with Deemix, so Deemix stays until the launcher has started the script.
    launcher.on('exit', (code) => {
      if (code !== 0) return failed(new Error(`could not start the update script (cmd exited ${code ?? '?'})`))
      if (settled) return
      settled = true
      console.log(`[Update] portable: swapping in ${staged} once Deemix exits, then relaunching`)
      app.quit()
    })
  } catch (e) {
    failed(e as Error)
  }
}

/**
 * Portable build, at start: report how the last swap went (a failure is shown in the update dialog once the window
 * is up), then delete the parked exe and the working folder. The old launcher and the script can hold their files
 * for a few seconds after the relaunch, so deletion retries.
 */
export function cleanupPortableUpdate(): void {
  if (!portableExe) return
  const work = join(dirname(portableExe), PORTABLE_UPDATE_DIR)
  const log = join(work, 'apply.log')
  if (existsSync(join(work, PORTABLE_APPLY_FILE))) {
    try {
      const text = existsSync(log) ? readFileSync(log, 'utf8').trim() : ''
      const outcome = portableOutcome(text)
      updateLog(`portable: last update ${outcome} (${text || 'no log'})`)
      if (outcome !== 'applied') {
        const versionFile = join(work, 'version')
        const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : ''
        setTimeout(() => {
          set({ latest: version || undefined })
          failInPlace(new Error(portableOutcomeMessage(outcome)))
        }, 5000)
      }
    } catch {
      /* the log is informational */
    }
  }
  const removeLater = (path: string, recursive: boolean, left: number) => {
    if (!existsSync(path)) return
    try {
      rmSync(path, { recursive, force: true })
    } catch {
      if (left > 0) setTimeout(() => removeLater(path, recursive, left - 1), 10_000)
    }
  }
  removeLater(parkedExePath(portableExe), false, 6)
  removeLater(work, true, 6)
}

/**
 * The renderer calls this once settings have loaded, and again when the setting changes. The launch check runs
 * 15 s after the first call (unless the setting is "never"), then the chosen interval takes over.
 */
export function scheduleUpdateChecks(every: UpdateSchedule): void {
  schedule = every in SCHEDULE_MS ? every : 'launch'
  if (timer) clearInterval(timer)
  timer = undefined
  const interval = SCHEDULE_MS[schedule]
  if (!launchChecked && schedule !== 'never') {
    launchChecked = true
    setTimeout(() => void checkForUpdate(false), 15_000)
  }
  if (interval > 0) timer = setInterval(() => void checkForUpdate(false), interval)
  if (!resumeHooked) {
    resumeHooked = true
    // A laptop asleep for the night should not wait another full interval after it wakes.
    powerMonitor.on('resume', () => {
      const ms = SCHEDULE_MS[schedule]
      if (ms > 0 && Date.now() - lastCheckAt > ms) void checkForUpdate(false)
    })
  }
}
