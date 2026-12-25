/**
 * Pure decisions behind app updates (no Electron imports, so tests/updatePlan.test.ts can run them).
 */
import { win32 } from 'path'

/** Apple Team ID the Developer ID builds are signed with. */
export const TEAM_ID = 'W966GFT83K'

/**
 * How an update gets onto this machine.
 * - installer: Windows NSIS build; electron-updater runs the installer silently, then relaunches.
 * - mac: Developer-ID-signed Mac build; electron-updater + Squirrel.Mac swap the bundle and relaunch.
 * - appimage: Linux AppImage; electron-updater replaces the AppImage and relaunches.
 * - portable: Windows portable exe in a writable folder; the app downloads, verifies and swaps the exe itself.
 * - manual: open the release page; `reason` says why, so the UI can explain it.
 */
export type InstallMode =
  | { kind: 'installer' | 'mac' | 'appimage' | 'portable' }
  | { kind: 'manual'; reason: ManualReason }
export type ManualReason = 'unsigned' | 'readonly' | 'dev' | 'unsupported'

export interface InstallEnv {
  platform: NodeJS.Platform
  packaged: boolean
  /** Windows portable: the exe the user started (PORTABLE_EXECUTABLE_FILE), else undefined. */
  portableExe?: string
  /** macOS: is the running bundle signed with our Developer ID? */
  developerIdSigned?: boolean
  /** Windows portable: can the app write next to its exe? */
  portableDirWritable?: boolean
  /** Linux: the AppImage being run (APPIMAGE), else undefined for .deb, AUR and source installs. */
  appImage?: string
}

export function installMode(env: InstallEnv): InstallMode {
  if (!env.packaged) return { kind: 'manual', reason: 'dev' }
  if (env.platform === 'win32') {
    if (!env.portableExe) return { kind: 'installer' }
    return env.portableDirWritable ? { kind: 'portable' } : { kind: 'manual', reason: 'readonly' }
  }
  if (env.platform === 'darwin') {
    // Squirrel.Mac installs an update only when it satisfies the running app's designated requirement. An ad-hoc
    // build's requirement is its own cdhash, which no other build can match, so ad-hoc builds update by hand once.
    return env.developerIdSigned ? { kind: 'mac' } : { kind: 'manual', reason: 'unsigned' }
  }
  if (env.platform === 'linux' && env.appImage) return { kind: 'appimage' }
  return { kind: 'manual', reason: 'unsupported' }
}

/**
 * Read `codesign -dv --verbose=2 <app>` output (codesign prints it on stderr): true only for a real Developer ID
 * Application signature from our team, never for ad-hoc or another team's certificate.
 */
export function isDeveloperIdSigned(codesignDisplay: string, teamId = TEAM_ID): boolean {
  if (/^Signature=adhoc$/m.test(codesignDisplay)) return false
  const team = codesignDisplay.match(/^TeamIdentifier=(\S+)$/m)?.[1]
  const leaf = codesignDisplay.match(/^Authority=(.+)$/m)?.[1] ?? ''
  return team === teamId && leaf.startsWith('Developer ID Application:') && leaf.endsWith(`(${teamId})`)
}

/** "2.6.6" > "2.6.5" by numeric parts; pre-release suffixes are ignored. */
export function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((n) => Number(n) || 0)
  const pb = b.replace(/^v/, '').split(/[.-]/).map((n) => Number(n) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

export interface ReleaseAsset {
  name: string
  browser_download_url: string
  /** "sha256:<hex>", recorded by GitHub when the asset was uploaded. */
  digest?: string | null
  size?: number
}

/** Releases are published from github.com/DRAZY/deemix-remastered only; anything else is refused before download. */
export const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/DRAZY/deemix-remastered/releases/download/'

/** The portable exe for this architecture in a release (GitHub turns the space in its name into a dot). */
export function portableAsset(assets: ReleaseAsset[], arch: string): ReleaseAsset | null {
  const pattern = new RegExp(`^Deemix\\.Remastered-Portable-[\\w.-]+-${arch}\\.exe$`)
  const exe = assets.find((a) => pattern.test(a.name))
  return exe && exe.browser_download_url.startsWith(RELEASE_DOWNLOAD_PREFIX) ? exe : null
}

/** Accept a downloaded exe only when its SHA-256 matches the digest GitHub recorded; with no digest, nothing installs. */
export function verifyDigest(actualSha256: string, fileName: string, apiDigest: string | null | undefined): string {
  const actual = actualSha256.toLowerCase()
  const expected = apiDigest?.startsWith('sha256:') ? apiDigest.slice(7).toLowerCase() : null
  if (!expected) throw new Error(`the release publishes no checksum for ${fileName}; update not installed`)
  if (expected !== actual) throw new Error(`${fileName} does not match the digest GitHub recorded; update not installed`)
  return actual
}

/** Where the portable exe being replaced is parked until the next start deletes it. */
export function parkedExePath(exe: string): string {
  return `${exe}.old`
}

// ---- Windows portable: swap the exe after the app has closed ----

/** Working folder beside the portable exe: the downloaded exe, the swap script, its log and the version it installs. */
export const PORTABLE_UPDATE_DIR = '.deemix-update'

/** File name of PORTABLE_APPLY_SCRIPT inside the working folder, which must be the current folder when it starts. */
export const PORTABLE_APPLY_FILE = 'apply.cmd'

/**
 * Swaps in a downloaded portable exe once Deemix has closed. Arguments: %1 the downloaded exe, %2 the exe to replace,
 * %3 a log the next start reads, %4 the exe's folder. Paths arrive as arguments, never as script text, so a folder
 * name containing % or & is not read as batch syntax.
 * The portable exe is a launcher that unpacks Deemix to a temp folder and keeps its own file open until Deemix has
 * closed and the temp folder is gone, and Windows refuses to rename a file held that way. So the script retries the
 * rename for up to two minutes instead of renaming while Deemix runs (2.6.6 to 2.6.8 did, and the update failed).
 * If the new exe cannot be moved in, the old one is put back; Deemix is started again either way. The wait is a ping
 * because timeout.exe quits at once without console input. start /D makes the new app run from its own folder, so
 * it does not hold the working folder open.
 */
export const PORTABLE_APPLY_SCRIPT = [
  '@echo off',
  'setlocal DisableDelayedExpansion',
  'set /a tries=0',
  'if exist "%~2.old" del /F /Q "%~2.old" >NUL 2>&1',
  ':wait',
  'move /Y "%~2" "%~2.old" >NUL 2>&1',
  'if not errorlevel 1 goto swap',
  'set /a tries+=1',
  'if %tries% GEQ 120 goto running',
  '"%SystemRoot%\\System32\\ping.exe" -n 2 127.0.0.1 >NUL',
  'goto wait',
  ':swap',
  'move /Y "%~1" "%~2" >NUL 2>&1',
  'if errorlevel 1 goto restore',
  '>"%~3" echo applied after waiting %tries% s',
  'goto launch',
  ':restore',
  'move /Y "%~2.old" "%~2" >NUL 2>&1',
  'if errorlevel 1 goto broken',
  '>"%~3" echo restored after waiting %tries% s',
  'goto launch',
  ':broken',
  '>"%~3" echo incomplete after waiting %tries% s',
  'exit /b 0',
  ':running',
  '>"%~3" echo still running after %tries% s',
  ':launch',
  'start "" /D "%~4" "%~2"',
  'exit /b 0',
  '',
].join('\r\n')

/**
 * cmd.exe arguments (passed verbatim) for a launcher that starts PORTABLE_APPLY_SCRIPT and ends at once. The script
 * has to outlive Deemix and still have a console: Node's `detached` gives it none, and then the tools it runs hang
 * (TuberX 0.3.16 to 0.3.18). So the launcher is an ordinary hidden child, and `start /b` leaves the script running
 * in the launcher's hidden console. The script is named relative to the current folder: a command that does not
 * begin with a quote keeps the quotes around its arguments.
 */
export function portableApplyCommandLine(cmdExe: string, staged: string, exe: string, log: string): string {
  const q = (s: string) => `"${s.replace(/"/g, '')}"`
  return `/d /s /c "start "" /b ${q(cmdExe)} /d /c .\\${PORTABLE_APPLY_FILE} ${q(staged)} ${q(exe)} ${q(log)} ${q(win32.dirname(exe))}"`
}

/** What the swap script's log says happened. A missing or unreadable log counts as incomplete. */
export type PortableOutcome = 'applied' | 'restored' | 'stillRunning' | 'incomplete'
export function portableOutcome(log: string): PortableOutcome {
  if (/^applied\b/m.test(log)) return 'applied'
  if (/^restored\b/m.test(log)) return 'restored'
  if (/^still running\b/m.test(log)) return 'stillRunning'
  return 'incomplete'
}

/** The sentence a failed portable swap shows inside the update dialog's "could not install" message. */
export function portableOutcomeMessage(outcome: Exclude<PortableOutcome, 'applied'>): string {
  switch (outcome) {
    case 'restored': return 'the new version could not be moved into place, so the old one was kept'
    case 'stillRunning': return 'Deemix did not close within two minutes, so nothing was changed'
    case 'incomplete': return 'the swap did not finish; download the new version from the release page'
  }
}
