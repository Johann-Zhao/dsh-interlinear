/**
 * Lightweight text snapshot of a parsed vault paper (E02).
 *
 * The snapshot deliberately drops page geometry (`lines`, `blocks`), outline
 * and document-level metadata: long-lived caches only retain page text, page
 * dimensions and the page count needed for whole-paper context and fullText.
 */
import type { ParsedPaper } from '../../shared/documents.js'
import type { DocumentRef } from './document-identity.js'

export interface PaperTextPage {
  readonly page: number
  readonly width: number
  readonly height: number
  readonly text: string
}

export interface PaperTextSnapshot {
  /** Canonical vault root + paper id. */
  readonly docKey: string
  /** Resolved PDF path + stat identity, independent of parser generation. */
  readonly fileKey: string
  /** `docKey` + `fileKey` + parserVersion: exact invalidation key. */
  readonly requestKey: string
  readonly pdfPath: string
  readonly pdfSize: number
  readonly mtimeMs: number
  readonly parserVersion: string
  readonly pageCount: number
  readonly pages: readonly PaperTextPage[]
  readonly totalChars: number
  /** Content identity of the exact PDF bytes this snapshot was built from (D04). */
  readonly contentSha256: string
  readonly document: DocumentRef
}

/**
 * Explicit memory bounds:
 * - at most 4 text snapshots (~8M text chars) live in the LRU;
 * - at most 32 whole-document loads may be in flight (overflow loads still work
 *   but are not deduplicated);
 * - at most one parsed geometry is retained, only for 15s after its last use,
 *   and is dropped on any file/parser/paper change or when another paper's
 *   geometry is requested. Geometry is never part of the long-lived snapshot.
 */
export const TEXT_SNAPSHOT_LIMITS = {
  maxCachedPapers: 4,
  maxCachedChars: 8_000_000,
  maxInflightPapers: 32,
  maxGeometryPapers: 1,
  geometryIdleTtlMs: 15_000,
} as const

export function createPaperTextSnapshot(input: {
  docKey: string
  fileKey: string
  document: DocumentRef
  parsed: ParsedPaper
}): PaperTextSnapshot {
  const pages = input.parsed.pages.map((page) =>
    Object.freeze({
      page: page.page,
      width: Number.isFinite(page.width) ? page.width : 0,
      height: Number.isFinite(page.height) ? page.height : 0,
      text: typeof page.text === 'string' ? page.text : '',
    }),
  )
  const pageCount =
    Number.isFinite(input.parsed.pageCount) && input.parsed.pageCount > 0
      ? input.parsed.pageCount
      : pages.length
  const totalChars = pages.reduce((sum, page) => sum + page.text.length, 0)
  const requestKey = `${input.docKey}\u0000${input.fileKey}\u0000${input.document.parserVersion}`
  return Object.freeze({
    docKey: input.docKey,
    fileKey: input.fileKey,
    requestKey,
    pdfPath: input.document.pdfPath,
    pdfSize: input.document.pdfSize,
    mtimeMs: input.document.mtimeMs,
    parserVersion: input.document.parserVersion,
    pageCount,
    pages: Object.freeze(pages),
    totalChars,
    contentSha256: input.document.contentSha256,
    document: input.document,
  })
}
