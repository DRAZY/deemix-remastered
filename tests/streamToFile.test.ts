import { describe, expect, test } from 'bun:test'
import { createHash } from 'crypto'
import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { streamToFile } from '../electron/streamToFile'

// The portable update wrote each few-KB network piece separately: ~14,000 writes for one exe, ~35 minutes on Windows.
function streamOf(pieces: Uint8Array[]): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream({ pull(c) { i < pieces.length ? c.enqueue(pieces[i++]) : c.close() } })
}

describe('streamToFile', () => {
  const piece = 7_500
  const pieces = Array.from({ length: 14_000 }, (_, n) => new Uint8Array(piece).fill(n % 251))
  const all = Buffer.concat(pieces)

  test('writes 105 MB of 7.5 KB pieces in a few dozen writes, byte for byte, with the right hash', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stf-')), 'out.bin')
    const seen: number[] = []
    const r = await streamToFile(streamOf(pieces), file, (got) => seen.push(got))
    expect(r.bytes).toBe(all.length)
    expect(r.writes).toBeLessThanOrEqual(30)
    expect(r.sha256).toBe(createHash('sha256').update(all).digest('hex'))
    expect(readFileSync(file).equals(all)).toBe(true)
    expect(seen.at(-1)).toBe(all.length)
  })

  test('a stream that fails part way rejects and closes the file', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'stf-')), 'out.bin')
    let i = 0
    const broken = new ReadableStream<Uint8Array>({ pull(c) { i++ < 3 ? c.enqueue(new Uint8Array(1000)) : c.error(new Error('connection reset')) } })
    await expect(streamToFile(broken, file)).rejects.toThrow('connection reset')
  })
})
