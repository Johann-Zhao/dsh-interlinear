/**
 * Publish a freshly imported paper into the Obsidian vault (vault as data
 * layer, ADR-0007): atomically copies the PDF into
 * `Research/Papers/<id>/<id>.pdf` and writes the note contract atomically.
 *
 * Safety contract:
 *   - a real existing absolute source PDF is required; a missing source throws
 *     ERR_FILE_MISSING and NOTHING is written (no note-only half publish);
 *   - an existing note is never overwritten, but a missing/stale vault PDF is
 *     still repaired on retry;
 *   - PDF copies go through a temp file in the target directory + rename, so a
 *     failed copy never leaves a truncated `<id>.pdf` behind;
 *   - successful return guarantees both the note and the PDF exist.
 */
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { appError, isAppError } from '../../shared/errors.js'
import type { PaperRecord } from '../../shared/library.js'
import { ensureVaultLayout, noteFilePath, pdfFilePath } from './config.js'
import { renderNote, writeNoteAtomic } from './note.js'

export interface PublishResult {
  created: boolean
  noteFile: string
  pdfFile?: string
  message?: string
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Keep structured AppErrors (ERR_FILE_MISSING / ERR_VALIDATION); wrap raw I/O errors. */
function publishFailure(error: unknown, action: string, id: string): unknown {
  if (isAppError(error)) return error
  return appError('ERR_VAULT_PUBLISH', `${action}失败（${id}）：${errorMessage(error)}`)
}

/**
 * Only an absolute path that currently exists as a regular file is accepted.
 * Relative candidates are never resolved against the process cwd.
 */
function existingAbsoluteFile(candidate: unknown): string | undefined {
  if (typeof candidate !== 'string' || candidate.length === 0) return undefined
  if (!path.isAbsolute(candidate)) return undefined
  try {
    return statSync(candidate).isFile() ? candidate : undefined
  } catch {
    return undefined
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Rename onto the target, retrying briefly on transient Windows locks. */
function renameReplacing(tmp: string, target: string): void {
  const attempts = 5
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(tmp, target)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      const transient = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
      if (!transient || attempt >= attempts - 1) throw error
      sleepSync(10 * (attempt + 1))
    }
  }
}

/**
 * Copy `source` to `target` atomically: write a uniquely named temp file in the
 * target directory, then rename it over the target (replaces an existing file
 * on POSIX and on Node/Windows). The temp file is always removed on failure.
 */
function atomicCopyFile(source: string, target: string): void {
  const dir = path.dirname(target)
  mkdirSync(dir, { recursive: true })
  const tmp = path.join(
    dir,
    `.${path.basename(target)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`,
  )
  let renamed = false
  try {
    copyFileSync(source, tmp)
    renameReplacing(tmp, target)
    renamed = true
  } finally {
    if (!renamed) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // Nothing more we can clean up; the original target was never touched.
      }
    }
  }
}

/**
 * Make sure `<vault>/Research/Papers/<id>/<id>.pdf` holds the source PDF.
 * Returns true when a copy/replacement happened, false when it was current.
 * A same-size target is considered current; a different-size target is
 * replaced atomically. A non-file occupant (directory) is reported as failure.
 */
function syncVaultPdf(source: string, target: string): boolean {
  let targetSize: number | undefined
  try {
    const stat = statSync(target)
    if (!stat.isFile()) {
      throw appError('ERR_VAULT_PUBLISH', `PDF 目标路径被非文件占用，无法写入：${target}`)
    }
    targetSize = stat.size
  } catch (error) {
    if (isAppError(error)) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (targetSize !== undefined && targetSize === statSync(source).size) return false
  atomicCopyFile(source, target)
  return true
}

/**
 * Publish one imported paper. Throws (and writes no note) when no real
 * absolute source PDF is available.
 */
export function publishImportedPaper(
  vaultRoot: string,
  record: PaperRecord,
  sourcePdfPath: string,
): PublishResult {
  ensureVaultLayout(vaultRoot)
  const noteFile = noteFilePath(vaultRoot, record.id)
  const target = pdfFilePath(vaultRoot, record.id)

  // `record.pdfPath` is normally relative to the legacy store; it is only a
  // fallback when it is itself an absolute path to an existing file.
  const source =
    existingAbsoluteFile(sourcePdfPath) ?? existingAbsoluteFile(record.pdfPath as unknown)
  if (source === undefined) {
    throw appError(
      'ERR_FILE_MISSING',
      `找不到可发布的 PDF 源文件（需要真实存在的绝对路径）：${sourcePdfPath || '未提供'}`,
      'PDF 源文件不在了，本次未写入任何笔记；请重新定位或重新导入该 PDF。',
    )
  }

  let noteExists = false
  try {
    const noteStat = statSync(noteFile)
    if (!noteStat.isFile()) {
      throw appError('ERR_VAULT_PUBLISH', `笔记目标路径被非文件占用，无法写入：${noteFile}`)
    }
    noteExists = true
  } catch (error) {
    if (isAppError(error)) throw error
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw publishFailure(error, '检查 vault 笔记', record.id)
    }
  }

  let pdfCopied: boolean
  try {
    pdfCopied = syncVaultPdf(source, target)
  } catch (error) {
    throw publishFailure(error, '复制 PDF 到 vault', record.id)
  }

  if (noteExists) {
    return {
      created: false,
      noteFile,
      pdfFile: target,
      message: pdfCopied ? '笔记已存在，已补齐 PDF' : '笔记已存在，跳过',
    }
  }

  const relativePdf = path.relative(vaultRoot, target).split(path.sep).join('/')
  const content = renderNote({
    id: record.id,
    title: record.title,
    authors: record.authors,
    ...(record.year === undefined ? {} : { year: record.year }),
    ...(record.venue === undefined ? {} : { venue: record.venue }),
    ...(record.doi === undefined ? {} : { doi: record.doi }),
    tags: record.labels,
    ...(record.parseQuality === undefined ? {} : { parseQuality: record.parseQuality }),
    pdfPath: relativePdf,
  })
  try {
    writeNoteAtomic(noteFile, content)
  } catch (error) {
    // The PDF may already be in place; a retry with the same PDF will find it,
    // skip the copy (same size) and only write the missing note.
    throw publishFailure(error, '写入 vault 笔记', record.id)
  }
  return { created: true, noteFile, pdfFile: target }
}

/**
 * Self-heal a vault paper whose frontmatter points at a PDF that was never
 * copied (older imports used the store-relative `pdfPath`). Copies the first
 * existing ABSOLUTE candidate atomically into `<vault>/Research/Papers/<id>/<id>.pdf`.
 * Idempotent: if the target already exists it is returned untouched.
 */
export function ensureVaultPdf(
  vaultRoot: string,
  id: string,
  candidates: ReadonlyArray<string | undefined>,
): string | undefined {
  // Validates the id and guarantees the target is inside `<vault>/Research/Papers/`.
  const target = pdfFilePath(vaultRoot, id)
  if (existsSync(target)) return target
  const source = candidates.find(
    (candidate): candidate is string => existingAbsoluteFile(candidate) !== undefined,
  )
  if (source === undefined) return undefined
  try {
    atomicCopyFile(source, target)
  } catch (error) {
    throw publishFailure(error, '补齐 vault PDF', id)
  }
  return target
}
