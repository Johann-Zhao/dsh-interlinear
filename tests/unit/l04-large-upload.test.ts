import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import { createRpcHandler, type LibraryGateway } from '../../src/host/rpc'
import { UPLOAD_CHUNK_SIZE, UploadStore } from '../../src/host/vault/upload'
import { buildFixturePaper } from '../helpers/generated-paper'

const CHUNK = UPLOAD_CHUNK_SIZE
const signal = new AbortController().signal
const roots: string[] = []

/** A real generated PDF plus trailing PDF comment lines (valid padding). */
function largePdf(size: number): Buffer {
  const prefix = buildFixturePaper()
  const separator = Buffer.from('\n', 'latin1')
  const line = Buffer.from('% L04 large-upload deterministic padding 0123456789abcdef\n', 'latin1')
  const parts: Buffer[] = [prefix, separator]
  let written = prefix.length + separator.length
  while (written < size) {
    const take = Math.min(line.length, size - written)
    parts.push(take === line.length ? line : line.subarray(0, take))
    written += take
  }
  return Buffer.concat(parts, size)
}

function mem(): NodeJS.MemoryUsage {
  return process.memoryUsage()
}

function peakMemory(previous: NodeJS.MemoryUsage, current: NodeJS.MemoryUsage): NodeJS.MemoryUsage {
  return {
    rss: Math.max(previous.rss, current.rss),
    heapTotal: Math.max(previous.heapTotal, current.heapTotal),
    heapUsed: Math.max(previous.heapUsed, current.heapUsed),
    external: Math.max(previous.external, current.external),
    arrayBuffers: Math.max(previous.arrayBuffers, current.arrayBuffers),
  }
}

function mb(value: number): number {
  return Math.round((value / 1024 / 1024) * 100) / 100
}

let root: string
let dataRoot: string
let vault: string
let uploadDir: string
let gateway: ReturnType<typeof createGateway>
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-l04-large-'))
  roots.push(root)
  dataRoot = path.join(root, 'data')
  vault = path.join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  uploadDir = path.join(dataRoot, '.cache', 'uploads')
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline test')
  })
  gateway = createGateway(
    { get: () => undefined, inject: () => undefined },
    { dataRoot, vaultPath: vault, model: 'offline-test' },
  )
  rpc = createRpcHandler({
    version: '0.1.0',
    dataRoot,
    model: 'offline-test',
    library: gateway as unknown as LibraryGateway,
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const item of roots.splice(0)) rmSync(item, { recursive: true, force: true })
})

describe('L04 >4MiB chunked upload acceptance', () => {
  it('stores a 9MiB valid PDF in 3 incremental chunks through RPC, imports it byte-exact, and cleans temp files', async () => {
    const targetSize = 9 * 1024 * 1024 + 12345
    const pdf = largePdf(targetSize)
    expect(pdf.length).toBe(targetSize)
    expect(pdf.length).toBeGreaterThan(2 * CHUNK)
    expect(pdf.length % CHUNK).not.toBe(0)
    const expectedSha = createHash('sha256').update(pdf).digest('hex')

    const memoryBefore = mem()
    let memoryPeak = memoryBefore
    const wallStart = performance.now()
    const started = await rpc(
      'import.uploadStart',
      { name: 'large-9mib.pdf', size: pdf.length },
      signal,
    )
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const { uploadId, chunkSize } = started.value as { uploadId: string; chunkSize: number }
    expect(chunkSize).toBe(CHUNK)
    const tempFile = path.join(uploadDir, `${uploadId}-large-9mib.pdf`)
    expect(existsSync(tempFile)).toBe(true)
    expect(statSync(tempFile).size).toBe(0)

    const chunkLengths: number[] = []
    const chunkBase64Chars: number[] = []
    let offset = 0
    while (offset < pdf.length) {
      const end = Math.min(offset + chunkSize, pdf.length)
      const bytes = pdf.subarray(offset, end)
      const base64 = bytes.toString('base64')
      chunkBase64Chars.push(base64.length)
      memoryPeak = peakMemory(memoryPeak, mem())
      const appended = await rpc('import.uploadChunk', { uploadId, offset, base64 }, signal)
      expect(appended.ok).toBe(true)
      if (!appended.ok) return
      expect(appended.value).toEqual({ received: end, size: pdf.length })
      // The temp file grows after every chunk; no full-size allocation at start.
      expect(statSync(tempFile).size).toBe(end)
      chunkLengths.push(bytes.length)
      offset = end
      memoryPeak = peakMemory(memoryPeak, mem())
    }
    expect(chunkLengths).toEqual([CHUNK, CHUNK, targetSize - 2 * CHUNK])
    expect(chunkLengths.reduce((sum, size) => sum + size, 0)).toBe(targetSize)
    expect(statSync(tempFile).size).toBe(targetSize)
    expect(readFileSync(tempFile).equals(pdf)).toBe(true)

    const finishStart = performance.now()
    const finished = await rpc('import.uploadFinish', { uploadId }, signal)
    const finishMs = Math.round(performance.now() - finishStart)
    expect(finished.ok).toBe(true)
    if (!finished.ok) return
    const result = finished.value as {
      status: string
      record: { id: string; pdfPath?: string; notePath: string }
    }
    expect(result.status).toBe('created')
    const vaultPdf = path.join(
      vault,
      'Research',
      'Papers',
      result.record.id,
      `${result.record.id}.pdf`,
    )
    expect(statSync(vaultPdf).size).toBe(targetSize)
    expect(createHash('sha256').update(readFileSync(vaultPdf)).digest('hex')).toBe(expectedSha)
    expect(readFileSync(vaultPdf).equals(pdf)).toBe(true)
    expect(
      existsSync(
        path.join(vault, 'Research', 'Papers', result.record.id, `${result.record.id}.md`),
      ),
    ).toBe(true)
    // Finish hands the temp file to ingest then removes it; session is gone.
    expect(existsSync(tempFile)).toBe(false)
    expect(readdirSync(uploadDir).filter((name) => name.startsWith(uploadId))).toEqual([])

    // Duplicate finish is a clean not-found failure, not a second ingest.
    const again = await rpc('import.uploadFinish', { uploadId }, signal)
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.error.code).toBe('ERR_NOT_FOUND')

    memoryPeak = peakMemory(memoryPeak, mem())
    const metrics = {
      targetBytes: targetSize,
      chunkCount: chunkLengths.length,
      chunkBytes: chunkLengths,
      chunkBase64Chars,
      decodedReadBytes: targetSize,
      tempWriteBytes: targetSize,
      base64CharsTotal: chunkBase64Chars.reduce((sum, size) => sum + size, 0),
      finishMs,
      totalMs: Math.round(performance.now() - wallStart),
      rssBeforeMb: mb(memoryBefore.rss),
      rssPeakMb: mb(memoryPeak.rss),
      rssPeakDeltaMb: mb(memoryPeak.rss - memoryBefore.rss),
      heapUsedBeforeMb: mb(memoryBefore.heapUsed),
      heapUsedPeakMb: mb(memoryPeak.heapUsed),
      heapUsedPeakDeltaMb: mb(memoryPeak.heapUsed - memoryBefore.heapUsed),
      externalPeakMb: mb(memoryPeak.external),
      arrayBuffersPeakMb: mb(memoryPeak.arrayBuffers),
    }
    console.info('L04_LARGE_STREAM_METRICS', JSON.stringify(metrics))
    expect(metrics.chunkCount).toBe(3)
    expect(metrics.decodedReadBytes).toBe(targetSize)
  }, 90_000)

  it('counts real UploadStore append calls/bytes, grows the temp file incrementally, and rejects duplicate finish', async () => {
    const dir = path.join(root, 'direct-uploads')
    const size = 5 * 1024 * 1024 + 17
    const payload = Buffer.alloc(size)
    for (let index = 0; index < size; index += 1) payload[index] = (index * 31 + 7) % 256
    const events: Array<{ bytes: number; received: number; size: number }> = []
    const store = new UploadStore(dir, { onChunkWritten: (info) => events.push(info) })
    const started = store.start('direct.pdf', size)
    const file = path.join(dir, `${started.uploadId}-direct.pdf`)
    expect(statSync(file).size).toBe(0)
    let offset = 0
    while (offset < size) {
      const end = Math.min(offset + CHUNK, size)
      store.append(started.uploadId, offset, payload.subarray(offset, end).toString('base64'))
      expect(statSync(file).size).toBe(end)
      offset = end
    }
    expect(events.map((event) => event.bytes)).toEqual([CHUNK, size - CHUNK])
    expect(events.map((event) => event.received)).toEqual([CHUNK, size])
    expect(events.reduce((sum, event) => sum + event.bytes, 0)).toBe(size)
    const finished = store.finish(started.uploadId)
    expect(readFileSync(finished.path).equals(payload)).toBe(true)
    expect(createHash('sha256').update(readFileSync(finished.path)).digest('hex')).toBe(
      createHash('sha256').update(payload).digest('hex'),
    )
    expect(() => store.finish(started.uploadId)).toThrowError(/上传会话不存在或已结束/)
    expect(store.activeCount).toBe(0)
    rmSync(finished.path, { force: true })
  }, 30_000)

  it('accepts valid padded base64 and rejects misplaced padding or trailing characters', () => {
    const dir = path.join(root, 'padding-uploads')
    const store = new UploadStore(dir)
    for (const [name, encoded, expected] of [
      ['one-byte', 'YQ==', Buffer.from([0x61])],
      ['two-byte', 'YWI=', Buffer.from([0x61, 0x62])],
      ['three-byte', 'YWJj', Buffer.from([0x61, 0x62, 0x63])],
    ] as const) {
      const started = store.start(`${name}.pdf`, expected.length)
      expect(store.append(started.uploadId, 0, encoded).received).toBe(expected.length)
      const finished = store.finish(started.uploadId)
      expect(readFileSync(finished.path).equals(expected)).toBe(true)
      rmSync(finished.path, { force: true })
    }
    for (const invalid of ['YQ', '====', 'A===', 'AA=A', 'YQ==YQ==', 'YWJj!', 'YWJj\n', 'YWJ j']) {
      const started = store.start('invalid.pdf', 4)
      expect(() => store.append(started.uploadId, 0, invalid), invalid).toThrowError(
        /base64 数据不合法/,
      )
      store.abort(started.uploadId)
    }
    expect(store.activeCount).toBe(0)
  })

  it('isolates interleaved same-name uploads and releases temp files/sessions on large partial abort', async () => {
    const dir = path.join(root, 'concurrent-uploads')
    const store = new UploadStore(dir)
    const a = Buffer.from('%PDF-1.4 same-name A unique bytes')
    const b = Buffer.from('%PDF-1.4 same-name B other bytes!!')
    const sa = store.start('same.pdf', a.length)
    const sb = store.start('same.pdf', b.length)
    expect(sa.uploadId).not.toBe(sb.uploadId)
    expect(sa.uploadId).not.toBe(sb.uploadId)
    const a1 = Math.floor(a.length / 2)
    const b1 = Math.floor(b.length / 2)
    store.append(sa.uploadId, 0, a.subarray(0, a1).toString('base64'))
    store.append(sb.uploadId, 0, b.subarray(0, b1).toString('base64'))
    store.append(sa.uploadId, a1, a.subarray(a1).toString('base64'))
    store.append(sb.uploadId, b1, b.subarray(b1).toString('base64'))
    const fa = store.finish(sa.uploadId)
    const fb = store.finish(sb.uploadId)
    expect(readFileSync(fa.path).equals(a)).toBe(true)
    expect(readFileSync(fb.path).equals(b)).toBe(true)
    expect(fa.path).not.toBe(fb.path)
    expect(store.activeCount).toBe(0)
    rmSync(fa.path, { force: true })
    rmSync(fb.path, { force: true })

    // Large partial abort through the real gateway: free session + temp bytes.
    const partialBytes = CHUNK + 1024
    const partial = Buffer.alloc(partialBytes, 0x41)
    const started = await gateway.uploadStart('partial-large.pdf', partialBytes + CHUNK)
    expect(started.chunkSize).toBe(CHUNK)
    const tempFile = path.join(uploadDir, `${started.uploadId}-partial-large.pdf`)
    await gateway.uploadChunk(started.uploadId, 0, partial.subarray(0, CHUNK).toString('base64'))
    await gateway.uploadChunk(started.uploadId, CHUNK, partial.subarray(CHUNK).toString('base64'))
    expect(statSync(tempFile).size).toBe(partialBytes)
    expect(await gateway.uploadAbort(started.uploadId)).toEqual({ aborted: true })
    expect(existsSync(tempFile)).toBe(false)
    expect(readdirSync(uploadDir).filter((name) => name.startsWith(started.uploadId))).toEqual([])
    expect(await gateway.uploadAbort(started.uploadId)).toEqual({ aborted: false })
    await expect(
      gateway.uploadChunk(started.uploadId, partialBytes, Buffer.from('x').toString('base64')),
    ).rejects.toMatchObject({ code: 'ERR_NOT_FOUND' })
  }, 60_000)
})
