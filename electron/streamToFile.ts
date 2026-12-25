import { createHash } from 'crypto'
import { open } from 'fs/promises'

/**
 * Writes a download to disk in large batches while hashing it.
 *
 * A network stream arrives in pieces of a few KB. The portable update used to write each piece on its own, about
 * 14,000 writes for one 109 MB exe, and on Windows (where Defender inspects writes to executables) that took about
 * 35 minutes against one minute in the browser (2.6.9-rc.1 test, 2026-12-25). Batching keeps it to a few dozen writes.
 */
export async function streamToFile(
  body: ReadableStream<Uint8Array>,
  path: string,
  onBytes: (got: number) => void = () => {},
  batchBytes = 4 << 20
): Promise<{ bytes: number; sha256: string; writes: number }> {
  const hash = createHash('sha256')
  const file = await open(path, 'w')
  let got = 0
  let writes = 0
  let pending: Uint8Array[] = []
  let pendingBytes = 0
  const flush = async () => {
    if (!pendingBytes) return
    await file.write(Buffer.concat(pending, pendingBytes))
    writes++
    pending = []
    pendingBytes = 0
  }
  try {
    const reader = body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      pending.push(value)
      pendingBytes += value.length
      got += value.length
      if (pendingBytes >= batchBytes) await flush()
      onBytes(got)
    }
    await flush()
  } finally {
    await file.close()
  }
  return { bytes: got, sha256: hash.digest('hex'), writes }
}
