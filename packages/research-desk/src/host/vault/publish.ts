/**
 * Publish a freshly imported paper into the Obsidian vault (vault as data
 * layer, ADR-0007): copies the PDF into `Research/Papers/<id>/<id>.pdf` and
 * writes the note contract. Idempotent: an existing note is never overwritten.
 */
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { PaperRecord } from '../../shared/library.js'
import { ensureVaultLayout, noteFilePath, pdfFilePath } from './config.js'
import { renderNote } from './note.js'

export interface PublishResult {
  created: boolean
  noteFile: string
  pdfFile?: string
  message?: string
}

export function publishImportedPaper(
  vaultRoot: string,
  record: PaperRecord,
  sourcePdfPath: string,
): PublishResult {
  ensureVaultLayout(vaultRoot)
  const noteFile = noteFilePath(vaultRoot, record.id)
  if (existsSync(noteFile)) {
    return { created: false, noteFile, message: '笔记已存在，跳过' }
  }
  // `record.pdfPath` is relative to the legacy store, so it is NOT usable as a
  // filesystem path here; prefer the absolute source path handed in by ingest.
  const source = [sourcePdfPath, record.pdfPath].find(
    (candidate): candidate is string =>
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      (path.isAbsolute(candidate) || candidate === sourcePdfPath) &&
      existsSync(candidate),
  )
  const target = pdfFilePath(vaultRoot, record.id)
  let pdfFile: string | undefined
  if (source !== undefined) {
    mkdirSync(path.dirname(target), { recursive: true })
    if (!existsSync(target) || statSync(source).size !== statSync(target).size) {
      copyFileSync(source, target)
    }
    pdfFile = target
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
  mkdirSync(path.dirname(noteFile), { recursive: true })
  writeFileSync(noteFile, content, 'utf8')
  return {
    created: true,
    noteFile,
    ...(pdfFile === undefined ? {} : { pdfFile }),
  }
}

/**
 * Self-heal a vault paper whose frontmatter points at a PDF that was never
 * copied (older imports used the store-relative `pdfPath`). Copies the first
 * existing candidate into `<vault>/Research/Papers/<id>/<id>.pdf`.
 */
export function ensureVaultPdf(
  vaultRoot: string,
  id: string,
  candidates: ReadonlyArray<string | undefined>,
): string | undefined {
  const target = pdfFilePath(vaultRoot, id)
  if (existsSync(target)) return target
  const source = candidates.find(
    (candidate): candidate is string =>
      typeof candidate === 'string' && candidate.length > 0 && existsSync(candidate),
  )
  if (source === undefined) return undefined
  mkdirSync(path.dirname(target), { recursive: true })
  copyFileSync(source, target)
  return target
}
