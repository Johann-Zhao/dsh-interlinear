/**
 * Chunked PDF upload (M7 import): the renderer cannot get local file paths on
 * Electron ≥32, so drag/drop and the file picker send bytes over RPC in 4MB
 * chunks; the Host assembles them in a temp file, then runs the normal ingest.
 */

import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { appError } from '../../shared/errors.js'

export const UPLOAD_CHUNK_SIZE = 4 * 1024 * 1024
/** Refuse absurd uploads early (200MB is already far beyond a paper PDF). */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024
/** Abandoned upload temp files and idle sessions older than this are swept. */
export const DEFAULT_UPLOAD_STALE_MS = 24 * 60 * 60 * 1000

export interface UploadStoreOptions {
  /** Injectable clock returning epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number
  /** Maximum age of an inactive upload temp file. Defaults to 24 hours. */
  staleAfterMs?: number
  /**
   * Observation seam for incremental write counters/tests. Invoked only after
   * one decoded chunk has been appended to the temp file.
   */
  onChunkWritten?: (info: { bytes: number; received: number; size: number }) => void
}

export interface UploadSession {
  id: string
  file: string
  name: string
  size: number
  received: number
  /** Last `start`/`append` activity; guards active uploads from stale sweeps. */
  touchedAt: number
}

export interface UploadStartResult {
  uploadId: string
  chunkSize: number
}

export interface UploadChunkResult {
  received: number
  size: number
}

export interface UploadFinished {
  path: string
  name: string
}

function safeName(name: string): string {
  const base = path.basename(name).replace(/[^\w.\u4e00-\u9fff-]+/g, '_')
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`
}

/**
 * Only files produced by `start` (`<uuid>-<safeName>.pdf`) are sweep
 * candidates. The suffix excludes path separators and the UUID prefix keeps
 * unrelated files (and directories/symlinks, which callers filter first) safe.
 */
const UPLOAD_TEMP_NAME =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[\w.\u4e00-\u9fff-]*\.pdf$/i

/** Iterative strict base64 check; avoids regex stack overflow on 4MiB chunks. */
function isValidBase64Chunk(value: string): boolean {
  if (value.length === 0 || value.length % 4 !== 0) return false
  let padding = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    const isData =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47
    if (isData) {
      if (padding > 0) return false
      continue
    }
    if (code !== 61) return false
    padding += 1
    if (padding > 2 || index < value.length - 2) return false
  }
  return true
}

function uploadIdFromTempName(name: string): string | undefined {
  const match = UPLOAD_TEMP_NAME.exec(name)
  return match?.[1]?.toLowerCase()
}

export class UploadStore {
  private readonly sessions = new Map<string, UploadSession>()
  private readonly now: () => number
  private readonly staleAfterMs: number
  private readonly onChunkWritten: UploadStoreOptions['onChunkWritten']

  constructor(
    private readonly dir: string,
    options: UploadStoreOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.onChunkWritten = options.onChunkWritten
    this.staleAfterMs =
      options.staleAfterMs !== undefined && Number.isFinite(options.staleAfterMs)
        ? Math.max(0, options.staleAfterMs)
        : DEFAULT_UPLOAD_STALE_MS
    mkdirSync(dir, { recursive: true })
    this.cleanupStale()
  }

  /**
   * Best-effort sweep of abandoned upload temp files. Only regular files
   * matching the generated temp name are considered; symlinks/directories and
   * all other names are untouched. A session whose last `start`/`append`
   * activity is within the threshold is active and protects its file even if
   * the temp file's mtime was backdated. Returns the number of removed files.
   */
  cleanupStale(nowMs: number = this.now()): number {
    let names: string[]
    try {
      names = readdirSync(this.dir)
    } catch {
      return 0
    }
    let removed = 0
    for (const name of names) {
      const uploadId = uploadIdFromTempName(name)
      if (uploadId === undefined) continue
      const file = path.join(this.dir, name)
      let stat: ReturnType<typeof lstatSync>
      try {
        stat = lstatSync(file)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      if (nowMs - stat.mtimeMs <= this.staleAfterMs) continue
      const session = this.sessions.get(uploadId)
      const ownsFile = session !== undefined && session.file === file
      if (ownsFile && nowMs - session.touchedAt <= this.staleAfterMs) continue
      try {
        rmSync(file, { force: true })
      } catch {
        // Cleanup is best effort and must never break startup or a new upload.
        continue
      }
      removed += 1
      if (ownsFile) this.sessions.delete(uploadId)
    }
    return removed
  }

  start(name: string, size: number): UploadStartResult {
    if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
      throw appError('ERR_VALIDATION', '文件大小不合法（需 1B–200MB）')
    }
    mkdirSync(this.dir, { recursive: true })
    this.cleanupStale()
    const uploadId = randomUUID()
    const file = path.join(this.dir, `${uploadId}-${safeName(name)}`)
    // Create/truncate up front so a missing chunk cannot leave stale bytes.
    closeSync(openSync(file, 'w'))
    this.sessions.set(uploadId, {
      id: uploadId,
      file,
      name: safeName(name),
      size,
      received: 0,
      touchedAt: this.now(),
    })
    return { uploadId, chunkSize: UPLOAD_CHUNK_SIZE }
  }

  append(uploadId: string, offset: number, base64: string): UploadChunkResult {
    const session = this.sessions.get(uploadId)
    if (session === undefined) throw appError('ERR_NOT_FOUND', '上传会话不存在或已结束')
    if (!Number.isInteger(offset) || offset !== session.received) {
      throw appError('ERR_VALIDATION', `分块顺序错误：期望 offset=${session.received}`)
    }
    if (base64.length === 0) throw appError('ERR_VALIDATION', '空分块')
    if (!isValidBase64Chunk(base64)) {
      throw appError('ERR_VALIDATION', 'base64 数据不合法')
    }
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length === 0) throw appError('ERR_VALIDATION', '空分块')
    if (session.received + buffer.length > session.size) {
      throw appError('ERR_VALIDATION', '分块超出声明的文件大小')
    }
    appendFileSync(session.file, buffer)
    session.received += buffer.length
    session.touchedAt = this.now()
    this.onChunkWritten?.({
      bytes: buffer.length,
      received: session.received,
      size: session.size,
    })
    return { received: session.received, size: session.size }
  }

  finish(uploadId: string): UploadFinished {
    const session = this.sessions.get(uploadId)
    if (session === undefined) throw appError('ERR_NOT_FOUND', '上传会话不存在或已结束')
    if (session.received !== session.size) {
      throw appError(
        'ERR_VALIDATION',
        `文件不完整：已收到 ${session.received}/${session.size} 字节`,
      )
    }
    const actual = statSync(session.file).size
    if (actual !== session.size) {
      throw appError('ERR_VALIDATION', `落盘大小不一致：${actual}/${session.size}`)
    }
    this.sessions.delete(uploadId)
    return { path: session.file, name: session.name }
  }

  /** Remove a session and its temp file; false when the id is already unknown/ended. */
  abort(uploadId: string): boolean {
    const session = this.sessions.get(uploadId)
    this.sessions.delete(uploadId)
    if (session !== undefined) {
      try {
        rmSync(session.file, { force: true })
      } catch {
        // best effort
      }
      return true
    }
    return false
  }

  get activeCount(): number {
    return this.sessions.size
  }
}
