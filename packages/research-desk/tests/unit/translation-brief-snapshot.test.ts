import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isPaperBriefCacheSnapshotCurrent,
  MAX_PAPER_BRIEF_CACHE_BYTES,
  snapshotPaperBriefCache,
} from '../../src/host/translate/brief'

const fsProbe = vi.hoisted(() => ({
  failRead: false,
  symlinkPaths: new Set<string>(),
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: ((...args: unknown[]) => {
      if (fsProbe.failRead) {
        throw Object.assign(new Error('simulated read failure'), { code: 'EIO' })
      }
      return (actual.readFileSync as (...input: unknown[]) => unknown)(...args)
    }) as typeof actual.readFileSync,
    lstatSync: ((...args: unknown[]) => {
      const result = (
        actual.lstatSync as (
          ...input: unknown[]
        ) => NonNullable<ReturnType<typeof actual.lstatSync>>
      )(...args)
      const requested = args[0]
      if (typeof requested === 'string' && fsProbe.symlinkPaths.has(requested)) {
        return new Proxy(result, {
          get(target, property, receiver) {
            if (property === 'isSymbolicLink') return () => true
            if (property === 'isFile') return () => false
            return Reflect.get(target, property, receiver)
          },
        }) as typeof result
      }
      return result
    }) as typeof actual.lstatSync,
  }
})

const MODEL = 'tm-a'
const CONTEXT = { id: 'snapshot-paper', title: 'Snapshot paper' }
const CONTENT_KEY = 'parse-test-v1:snapshot-content'

let root: string
let vault: string

function cacheFile(): string {
  const idTag = createHash('sha256').update(CONTEXT.id).digest('hex').slice(0, 32)
  const modelTag = createHash('sha256').update(MODEL).digest('hex').slice(0, 12)
  const docTag = createHash('sha256').update(`brief\0${CONTENT_KEY}`).digest('hex').slice(0, 16)
  return path.join(
    vault,
    'Research',
    '.research-desk',
    'translations',
    'paper-quality-v1',
    'briefs',
    `${idTag}-${modelTag}-${docTag}-brief.json`,
  )
}

function writeCache(file: string, content = '{"version":1,"brief":{"domain":"科研"}}\n'): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'rd-brief-snapshot-'))
  vault = path.join(root, 'vault')
  fsProbe.failRead = false
  fsProbe.symlinkPaths.clear()
})

afterEach(() => {
  fsProbe.failRead = false
  fsProbe.symlinkPaths.clear()
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('paper brief disk snapshot helpers', () => {
  it('reports not-backed-by-disk when the content-addressed cache file does not exist', () => {
    expect(snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)).toEqual({
      status: 'not-backed-by-disk',
    })
  })

  it('captures a small regular file, validates unchanged bytes, and rejects deletion', () => {
    const file = cacheFile()
    writeCache(file)
    const captured = snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)
    expect(captured.status).toBe('ok')
    if (captured.status !== 'ok') return
    expect(captured.snapshot).toMatchObject({ file: path.resolve(file), size: expect.any(Number) })
    expect(captured.snapshot.size).toBe(
      Buffer.byteLength('{"version":1,"brief":{"domain":"科研"}}\n'),
    )
    expect(isPaperBriefCacheSnapshotCurrent(captured.snapshot)).toBe(true)
    rmSync(file)
    expect(isPaperBriefCacheSnapshotCurrent(captured.snapshot)).toBe(false)
    expect(snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)).toEqual({
      status: 'not-backed-by-disk',
    })
  })

  it('rejects a symbolic link at the cache path as capture-failed', () => {
    const file = cacheFile()
    writeCache(file)
    const captured = snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)
    expect(captured.status).toBe('ok')
    if (captured.status !== 'ok') return
    const target = path.join(root, 'target.json')
    writeFileSync(target, 'outside content\n', 'utf8')
    rmSync(file)
    try {
      symlinkSync(target, file, 'file')
    } catch {
      // Windows without developer mode cannot create symlinks; simulate the
      // lstat result deterministically for the rejection branch.
      writeFileSync(file, 'synthetic symlink placeholder\n', 'utf8')
      fsProbe.symlinkPaths.add(path.resolve(file))
    }
    expect(snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)).toEqual({
      status: 'capture-failed',
    })
    expect(isPaperBriefCacheSnapshotCurrent(captured.snapshot)).toBe(false)
  })

  it('rejects an oversized cache file as capture-failed and invalidates an older snapshot', () => {
    const file = cacheFile()
    writeCache(file)
    const captured = snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)
    expect(captured.status).toBe('ok')
    if (captured.status !== 'ok') return
    writeFileSync(file, 'x'.repeat(MAX_PAPER_BRIEF_CACHE_BYTES + 1), 'utf8')
    expect(snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)).toEqual({
      status: 'capture-failed',
    })
    expect(isPaperBriefCacheSnapshotCurrent(captured.snapshot)).toBe(false)
  })

  it('returns capture-failed and false on read failures without throwing', () => {
    const file = cacheFile()
    writeCache(file)
    const captured = snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)
    expect(captured.status).toBe('ok')
    if (captured.status !== 'ok') return
    fsProbe.failRead = true
    try {
      expect(snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)).toEqual({
        status: 'capture-failed',
      })
      expect(isPaperBriefCacheSnapshotCurrent(captured.snapshot)).toBe(false)
    } finally {
      fsProbe.failRead = false
    }
  })

  it('rejects a non-regular path such as a directory as capture-failed', () => {
    const file = cacheFile()
    writeCache(file)
    const captured = snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)
    expect(captured.status).toBe('ok')
    if (captured.status !== 'ok') return
    rmSync(file)
    mkdirSync(file)
    expect(snapshotPaperBriefCache(vault, CONTEXT, MODEL, CONTENT_KEY)).toEqual({
      status: 'capture-failed',
    })
    expect(isPaperBriefCacheSnapshotCurrent(captured.snapshot)).toBe(false)
  })
})
