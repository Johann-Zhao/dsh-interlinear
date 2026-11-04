/**
 * Chunked PDF upload (M7 import): the renderer cannot get local file paths on
 * Electron ≥32, so drag/drop and the file picker send bytes over RPC in 4MB
 * chunks; the Host assembles them in a temp file, then runs the normal ingest.
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, mkdirSync, openSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { appError } from '../../shared/errors.js'

export const UPLOAD_CHUNK_SIZE = 4 * 1024 * 1024
/** Refuse absurd uploads early (200MB is already far beyond a paper PDF). */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024

export interface UploadSession {
  id: string
  file: string
  name: string
  size: number
  received: number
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

export class UploadStore {
  private readonly sessions = new Map<string, UploadSession>()

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true })
  }

  start(name: string, size: number): UploadStartResult {
    if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD_BYTES) {
      throw appError('ERR_VALIDATION', '文件大小不合法（需 1B–200MB）')
    }
    const uploadId = randomUUID()
    const file = path.join(this.dir, `${uploadId}-${safeName(name)}`)
    // Create/truncate up front so a missing chunk cannot leave stale bytes.
    closeSync(openSync(file, 'w'))
    this.sessions.set(uploadId, { id: uploadId, file, name: safeName(name), size, received: 0 })
    return { uploadId, chunkSize: UPLOAD_CHUNK_SIZE }
  }

  append(uploadId: string, offset: number, base64: string): UploadChunkResult {
    const session = this.sessions.get(uploadId)
    if (session === undefined) throw appError('ERR_NOT_FOUND', '上传会话不存在或已结束')
    if (!Number.isInteger(offset) || offset !== session.received) {
      throw appError('ERR_VALIDATION', `分块顺序错误：期望 offset=${session.received}`)
    }
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length === 0) throw appError('ERR_VALIDATION', '空分块')
    if (session.received + buffer.length > session.size) {
      throw appError('ERR_VALIDATION', '分块超出声明的文件大小')
    }
    appendFileSync(session.file, buffer)
    session.received += buffer.length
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

  abort(uploadId: string): void {
    const session = this.sessions.get(uploadId)
    this.sessions.delete(uploadId)
    if (session !== undefined) {
      try {
        rmSync(session.file, { force: true })
      } catch {
        // best effort
      }
    }
  }

  get activeCount(): number {
    return this.sessions.size
  }
}
