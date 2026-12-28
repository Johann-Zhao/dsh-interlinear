import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGateway } from '../../src/host/index'
import { createRpcHandler, type LibraryGateway } from '../../src/host/rpc'
import { appError } from '../../src/shared/errors'
import type { UploadAbortResult } from '../../src/shared/rpc'
import { buildFixturePaper } from '../helpers/generated-paper'

const signal = new AbortController().signal

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64')
}

describe('import.uploadAbort / upload failure RPC cleanup', () => {
  it('routes uploadAbort and validates a non-empty string uploadId', async () => {
    const aborted: string[] = []
    const gateway = {
      uploadStart: async () => ({ uploadId: 'up-1', chunkSize: 4 }),
      uploadChunk: async (_id: string, _offset: number, base64: string) => ({
        received: base64.length,
        size: base64.length,
      }),
      uploadFinish: async () => ({ status: 'created' }),
      uploadAbort: async (uploadId: string): Promise<UploadAbortResult> => {
        aborted.push(uploadId)
        return { aborted: uploadId === 'up-1' }
      },
    } as unknown as LibraryGateway
    const rpc = createRpcHandler({
      version: '0.1.0',
      dataRoot: '/tmp/research-desk-test',
      model: 'offline-test',
      library: gateway,
    })

    expect(await rpc('import.uploadAbort', { uploadId: 'up-1' }, signal)).toEqual({
      ok: true,
      value: { aborted: true },
    })
    expect(await rpc('import.uploadAbort', { uploadId: 'finished' }, signal)).toEqual({
      ok: true,
      value: { aborted: false },
    })
    expect(aborted).toEqual(['up-1', 'finished'])

    for (const payload of [{}, { uploadId: '' }, { uploadId: '   ' }, { uploadId: 42 }]) {
      const result = await rpc('import.uploadAbort', payload, signal)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('ERR_VALIDATION')
    }
    expect(aborted).toEqual(['up-1', 'finished'])
  })

  it('aborts on chunk parameter failures and preserves the original error', async () => {
    const aborted: string[] = []
    let chunkCalls = 0
    let finishCalls = 0
    const gateway = {
      uploadChunk: async () => {
        chunkCalls += 1
        return { received: 0, size: 0 }
      },
      uploadFinish: async () => {
        finishCalls += 1
        throw appError('ERR_VALIDATION', '文件不完整')
      },
      uploadAbort: async (uploadId: string) => {
        aborted.push(uploadId)
        return { aborted: false }
      },
    } as unknown as LibraryGateway
    const rpc = createRpcHandler({
      version: '0.1.0',
      dataRoot: '/tmp/research-desk-test',
      model: 'offline-test',
      library: gateway,
    })

    // Invalid offset and empty base64 are rejected by the RPC layer before
    // uploadChunk is called, yet the upload id is still aborted.
    for (const payload of [
      { uploadId: 'up-1', offset: -1, base64: 'YWJj' },
      { uploadId: 'up-1', offset: 0, base64: '' },
      { uploadId: 'up-1', offset: 0.5, base64: 'YWJj' },
    ]) {
      const result = await rpc('import.uploadChunk', payload, signal)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error.code).toBe('ERR_VALIDATION')
    }
    expect(chunkCalls).toBe(0)
    expect(aborted).toEqual(['up-1', 'up-1', 'up-1'])

    // A gateway chunk rejection is also followed by a best-effort abort.
    const rejecting = createRpcHandler({
      version: '0.1.0',
      dataRoot: '/tmp/research-desk-test',
      model: 'offline-test',
      library: {
        ...gateway,
        uploadChunk: async () => {
          throw appError('ERR_VALIDATION', '分块顺序错误：期望 offset=0')
        },
      } as unknown as LibraryGateway,
    })
    aborted.length = 0
    const rejected = await rejecting(
      'import.uploadChunk',
      { uploadId: 'up-2', offset: 0, base64: 'YWJj' },
      signal,
    )
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) {
      expect(rejected.error.code).toBe('ERR_VALIDATION')
      expect(rejected.error.message).toContain('分块顺序错误')
    }
    expect(aborted).toEqual(['up-2'])

    // Finish failures also trigger defensive abort at the RPC boundary.
    aborted.length = 0
    const finishFailed = await rpc('import.uploadFinish', { uploadId: 'up-3' }, signal)
    expect(finishFailed.ok).toBe(false)
    if (!finishFailed.ok) {
      expect(finishFailed.error.code).toBe('ERR_VALIDATION')
      expect(finishFailed.error.message).toContain('文件不完整')
    }
    expect(finishCalls).toBe(1)
    expect(aborted).toEqual(['up-3'])
  })

  it('does not mask the original error when cleanup abort itself fails', async () => {
    const gateway = {
      uploadChunk: async () => {
        throw appError('ERR_VALIDATION', 'bad chunk')
      },
      uploadAbort: async () => {
        throw new Error('cleanup transport failed')
      },
    } as unknown as LibraryGateway
    const rpc = createRpcHandler({
      version: '0.1.0',
      dataRoot: '/tmp/research-desk-test',
      model: 'offline-test',
      library: gateway,
    })
    const result = await rpc(
      'import.uploadChunk',
      { uploadId: 'up-4', offset: 0, base64: 'YWJj' },
      signal,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('ERR_VALIDATION')
      expect(result.error.message).toBe('bad chunk')
    }
  })
})

describe('UploadStore upload RPC with a real gateway', () => {
  let root: string
  let dataRoot: string
  let vault: string
  let uploadDir: string
  let gateway: ReturnType<typeof createGateway>

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'rd-upload-rpc-'))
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
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    rmSync(root, { recursive: true, force: true })
  })

  function tempFile(uploadId: string, name = 'paper.pdf'): string {
    return path.join(uploadDir, `${uploadId}-${name}`)
  }

  it('uploadStart → chunk → uploadAbort removes the temp file and session idempotently', async () => {
    const payload = '%PDF-1.4 abort me'
    const started = await gateway.uploadStart('paper.pdf', payload.length)
    const file = tempFile(started.uploadId)
    expect(existsSync(file)).toBe(true)
    await gateway.uploadChunk(started.uploadId, 0, Buffer.from(payload).toString('base64'))
    expect(readdirSync(uploadDir)).toContain(path.basename(file))

    expect(await gateway.uploadAbort(started.uploadId)).toEqual({ aborted: true })
    expect(existsSync(file)).toBe(false)
    expect(await gateway.uploadAbort(started.uploadId)).toEqual({ aborted: false })
    expect(await gateway.uploadAbort('unknown-upload-id')).toEqual({ aborted: false })
    await expect(gateway.uploadChunk(started.uploadId, 0, b64('x'))).rejects.toMatchObject({
      code: 'ERR_NOT_FOUND',
    })
    expect(existsSync(file)).toBe(false)
  })

  it('cleans temp file and session after wrong offset, oversize, empty and invalid base64 chunks', async () => {
    const cases = [
      { label: 'wrong offset', size: 4, offset: 1, base64: b64('ab') },
      { label: 'oversize', size: 2, offset: 0, base64: b64('abc') },
      { label: 'empty', size: 4, offset: 0, base64: '' },
      { label: 'invalid base64', size: 4, offset: 0, base64: '!!!!' },
      { label: 'unpadded base64', size: 4, offset: 0, base64: 'YQ' },
    ]
    for (const entry of cases) {
      const started = await gateway.uploadStart('bad.pdf', entry.size)
      const file = tempFile(started.uploadId, 'bad.pdf')
      expect(existsSync(file)).toBe(true)
      await expect(
        gateway.uploadChunk(started.uploadId, entry.offset, entry.base64),
        entry.label,
      ).rejects.toMatchObject({ code: 'ERR_VALIDATION' })
      expect(existsSync(file), entry.label).toBe(false)
      expect(readdirSync(uploadDir).filter((name) => name.startsWith(started.uploadId))).toEqual([])
      // false proves the session was already removed by the failed chunk.
      expect(await gateway.uploadAbort(started.uploadId), entry.label).toEqual({ aborted: false })
    }
  })

  it('RPC-level chunk validation (negative offset) aborts the real upload', async () => {
    const rpc = createRpcHandler({
      version: '0.1.0',
      dataRoot,
      model: 'offline-test',
      library: gateway as unknown as LibraryGateway,
    })
    const started = await rpc('import.uploadStart', { name: 'rpc.pdf', size: 4 }, signal)
    expect(started.ok).toBe(true)
    if (!started.ok) return
    const uploadId = (started.value as { uploadId: string }).uploadId
    const file = tempFile(uploadId, 'rpc.pdf')
    expect(existsSync(file)).toBe(true)

    const bad = await rpc('import.uploadChunk', { uploadId, offset: -1, base64: b64('ab') }, signal)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.code).toBe('ERR_VALIDATION')
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(uploadDir).filter((name) => name.startsWith(uploadId))).toEqual([])
    expect(await rpc('import.uploadAbort', { uploadId }, signal)).toEqual({
      ok: true,
      value: { aborted: false },
    })
  })

  it('cleans both session and temp file when finish rejects incomplete or mismatched uploads', async () => {
    // Incomplete (received 2 of declared 4).
    const incomplete = await gateway.uploadStart('half.pdf', 4)
    const halfFile = tempFile(incomplete.uploadId, 'half.pdf')
    await gateway.uploadChunk(incomplete.uploadId, 0, b64('ab'))
    await expect(gateway.uploadFinish(incomplete.uploadId)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(existsSync(halfFile)).toBe(false)
    expect(await gateway.uploadAbort(incomplete.uploadId)).toEqual({ aborted: false })

    // Declared size matches received, but the file on disk was truncated.
    const mismatched = await gateway.uploadStart('mismatch.pdf', 3)
    const mismatchFile = tempFile(mismatched.uploadId, 'mismatch.pdf')
    await gateway.uploadChunk(mismatched.uploadId, 0, b64('abc'))
    truncateSync(mismatchFile, 2)
    await expect(gateway.uploadFinish(mismatched.uploadId)).rejects.toMatchObject({
      code: 'ERR_VALIDATION',
    })
    expect(existsSync(mismatchFile)).toBe(false)
    expect(await gateway.uploadAbort(mismatched.uploadId)).toEqual({ aborted: false })
  })

  it('removes the temp file and leaves no session when ingest rejects a finished upload', async () => {
    const pdf = buildFixturePaper()
    const started = await gateway.uploadStart('valid.pdf', pdf.length)
    const file = tempFile(started.uploadId, 'valid.pdf')
    await gateway.uploadChunk(started.uploadId, 0, pdf.toString('base64'))
    expect(existsSync(file)).toBe(true)

    // Occupy the Papers path with a file so vault publication fails after
    // `finish` has already handed off the temp file.
    const papersDir = path.join(vault, 'Research', 'Papers')
    rmSync(papersDir, { recursive: true, force: true })
    writeFileSync(papersDir, 'not a directory', 'utf8')

    await expect(gateway.uploadFinish(started.uploadId)).rejects.toThrow()
    expect(existsSync(file)).toBe(false)
    expect(readdirSync(uploadDir).filter((name) => name.startsWith(started.uploadId))).toEqual([])
    // `finish` removed the session before ingest; abort is a harmless false.
    expect(await gateway.uploadAbort(started.uploadId)).toEqual({ aborted: false })
  }, 30_000)
})
