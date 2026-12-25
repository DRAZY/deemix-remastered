import { describe, expect, test } from 'bun:test'
import {
  PORTABLE_APPLY_FILE, PORTABLE_APPLY_SCRIPT, portableApplyCommandLine, portableOutcome, portableOutcomeMessage
} from '../electron/updatePlan'

// The portable exe is a launcher that holds its own file open until Deemix closes, so 2.6.6 to 2.6.8 failed to
// rename it in place. The swap now runs in a script after Deemix has closed (TuberX 0.3.19 pattern).
describe('portable swap script', () => {
  const lines = PORTABLE_APPLY_SCRIPT.split('\r\n')

  test('uses Windows line endings', () => {
    expect(PORTABLE_APPLY_SCRIPT.includes('\r\n')).toBe(true)
    expect(PORTABLE_APPLY_SCRIPT.replace(/\r\n/g, '').includes('\n')).toBe(false)
  })
  test('retries the rename instead of renaming while Deemix runs, for at most two minutes', () => {
    expect(lines).toContain('move /Y "%~2" "%~2.old" >NUL 2>&1')
    expect(lines).toContain('goto wait')
    expect(lines).toContain('if %tries% GEQ 120 goto running')
  })
  test('waits with ping, never timeout.exe (which quits without a console)', () => {
    expect(PORTABLE_APPLY_SCRIPT).toContain('ping.exe" -n 2 127.0.0.1')
    expect(PORTABLE_APPLY_SCRIPT.toLowerCase()).not.toContain('timeout')
  })
  test('puts the old exe back when the new one cannot be moved in', () => {
    const swap = lines.indexOf('move /Y "%~1" "%~2" >NUL 2>&1')
    expect(swap).toBeGreaterThan(-1)
    expect(lines[swap + 1]).toBe('if errorlevel 1 goto restore')
    expect(lines).toContain('move /Y "%~2.old" "%~2" >NUL 2>&1')
  })
  test('relaunches from the exe folder', () => {
    expect(lines).toContain('start "" /D "%~4" "%~2"')
  })
  test('every outcome it can log is one the next start understands', () => {
    const logged = lines.filter((l) => l.startsWith('>"%~3" echo ')).map((l) => l.slice('>"%~3" echo '.length).replace('%tries%', '7'))
    expect(logged.map(portableOutcome).sort()).toEqual(['applied', 'incomplete', 'restored', 'stillRunning'])
  })
})

describe('portableApplyCommandLine', () => {
  const cmd = 'C:\\Windows\\System32\\cmd.exe'
  const line = portableApplyCommandLine(cmd, 'D:\\Apps\\.deemix-update\\new.exe.download', 'D:\\Apps\\Deemix Remastered.exe', 'D:\\Apps\\.deemix-update\\apply.log')

  test('starts the script with start /b from a hidden launcher, relative to the working folder', () => {
    expect(line.startsWith(`/d /s /c "start "" /b "${cmd}" /d /c .\\${PORTABLE_APPLY_FILE} `)).toBe(true)
  })
  test('passes the staged exe, the target, the log and the exe folder, in that order', () => {
    expect(line).toContain('"D:\\Apps\\.deemix-update\\new.exe.download" "D:\\Apps\\Deemix Remastered.exe" "D:\\Apps\\.deemix-update\\apply.log" "D:\\Apps"')
  })
  test('a quote in a path cannot break out of its argument', () => {
    const odd = portableApplyCommandLine(cmd, 'C:\\a"b\\x.download', 'C:\\a"b\\x.exe', 'C:\\l.log')
    expect(odd).toContain('"C:\\ab\\x.download" "C:\\ab\\x.exe"')
  })
})

describe('portableOutcome', () => {
  test('reads each log line', () => {
    expect(portableOutcome('applied after waiting 3 s')).toBe('applied')
    expect(portableOutcome('restored after waiting 3 s')).toBe('restored')
    expect(portableOutcome('still running after 120 s')).toBe('stillRunning')
    expect(portableOutcome('incomplete after waiting 3 s')).toBe('incomplete')
  })
  test('a missing or unreadable log is incomplete', () => {
    expect(portableOutcome('')).toBe('incomplete')
    expect(portableOutcome('garbage')).toBe('incomplete')
  })
  test('every failure has a message', () => {
    for (const o of ['restored', 'stillRunning', 'incomplete'] as const) expect(portableOutcomeMessage(o).length).toBeGreaterThan(10)
  })
})
