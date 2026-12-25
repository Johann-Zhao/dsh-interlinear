/**
 * Whole-paper context preheat (FR-CHAT-01, ADR-0008, D04).
 *
 * The parsed PDF is flattened into one cached JSON file per paper so the first
 * question on a paper is fast and repeatable: `<cache>/context/<id>.json`.
 *
 * D04: the cache record is bound to the unified DocumentRef (parserVersion,
 * content SHA-256, real PDF path and full stat identity). Context is built
 * only from one fixed reader snapshot; before a cache hit is returned or a
 * new record is written, the resolved current PDF identity must still equal
 * that snapshot's identity. Legacy records without `pdfContentSha256` are
 * never trusted by mtime alone — they are rebuilt from the PDF.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { ContextSummary, PaperContext } from '../../shared/vault.js'
import { diag, diagnosticsEnabled } from '../diagnostics.js'
import { PARSER_VERSION } from '../ingest/parse.js'
import { buildContextSelection } from './chat.js'
import { vaultPaths } from './config.js'
import {
  type DocumentRef,
  locatePaperNote,
  readCurrentDocument,
  samePdfIdentity,
  type VaultPdfIdentity,
} from './document-identity.js'
import { inspectVaultPdf, type VaultReader } from './reader.js'

const STOPWORDS = new Set([
  'about',
  'after',
  'also',
  'among',
  'analysis',
  'because',
  'been',
  'between',
  'both',
  'can',
  'could',
  'data',
  'different',
  'during',
  'each',
  'from',
  'further',
  'have',
  'however',
  'into',
  'more',
  'most',
  'other',
  'over',
  'paper',
  'results',
  'show',
  'shown',
  'such',
  'than',
  'that',
  'their',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'thus',
  'under',
  'using',
  'used',
  'very',
  'were',
  'which',
  'while',
  'with',
  'within',
  'would',
])

/** Top-frequency words longer than 4 chars (cheap, dependency-free). */
export function extractKeywords(text: string, limit = 10): string[] {
  const counts = new Map<string, number>()
  for (const raw of text.toLowerCase().match(/[a-z][a-z-]{4,}/g) ?? []) {
    const word = raw.replace(/^-+|-+$/g, '')
    if (word.length < 5 || STOPWORDS.has(word)) continue
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word]) => word)
}

export function buildPaperContext(input: {
  id: string
  title: string
  authors: string[]
  /** Full parsed pages or just `{ page, text }` entries (both are accepted). */
  pages: ReadonlyArray<Pick<ParsedPaper['pages'][number], 'page' | 'text'>>
  pageCount: number
  pdfMtimeMs: number
}): PaperContext {
  const pages = input.pages
    .slice()
    .sort((a, b) => a.page - b.page)
    .map((page) => ({ page: page.page, text: page.text.trim() }))
  const chars = pages.reduce((sum, page) => sum + page.text.length, 0)
  return {
    id: input.id,
    title: input.title,
    authors: input.authors,
    pageCount: input.pageCount,
    chars,
    pages,
    keywords: extractKeywords(pages.map((page) => page.text).join('\n')),
    preparedAt: new Date().toISOString(),
    pdfMtimeMs: input.pdfMtimeMs,
    parserVersion: PARSER_VERSION,
  }
}

function contextFile(vaultRoot: string, id: string): string {
  return path.join(vaultPaths(vaultRoot).cacheDir, 'context', `${id}.json`)
}

function noteInfo(vaultRoot: string, id: string): { title: string; authors: string[] } {
  // Same unified resolver as the reader: unique note by frontmatter id.
  const note = locatePaperNote(vaultRoot, id)
  const fm = note.frontmatter
  return {
    title: typeof fm['title'] === 'string' ? fm['title'] : id,
    authors: Array.isArray(fm['authors'])
      ? fm['authors'].filter((item): item is string => typeof item === 'string')
      : [],
  }
}

export interface PrepareResult {
  context: PaperContext
  cached: boolean
  /** Content identity the context was built from / verified against. */
  document?: DocumentRef
}

function emitContextPrepare(startedAt: number | undefined, result: PrepareResult): void {
  if (startedAt === undefined) return
  diag('context-prepare', {
    source: 'prepareContext',
    status: result.cached ? 'hit' : 'miss',
    cacheHit: result.cached,
    durationMs: Math.max(0, performance.now() - startedAt),
    pageCount: result.context.pageCount,
    chars: result.context.chars,
    version: result.context.parserVersion,
  })
}

/**
 * File/content binding fields stored in `context/<id>.json`. Older caches
 * without `pdfContentSha256` are rebuilt once from one reader snapshot instead
 * of being trusted by mtime; existing cache files are never deleted.
 */
interface StoredPaperContext extends PaperContext {
  pdfPath?: string
  pdfSize?: number
  pdfMtimeNs?: string
  pdfCtimeNs?: string
  pdfIno?: string
  pdfDev?: string
  pdfContentSha256?: string
  pdfContentKey?: string
  pdfNotePath?: string
}

function cachedMatchesDocument(cached: StoredPaperContext, document: DocumentRef): boolean {
  return (
    cached.parserVersion === PARSER_VERSION &&
    typeof cached.pdfContentSha256 === 'string' &&
    cached.pdfContentSha256 === document.contentSha256 &&
    typeof cached.pdfContentKey === 'string' &&
    cached.pdfContentKey === document.contentKey &&
    cached.pdfPath === document.pdfPath &&
    cached.pdfSize === document.pdfSize &&
    cached.pdfMtimeMs === document.mtimeMs &&
    cached.pdfMtimeNs === document.mtimeNs &&
    cached.pdfCtimeNs === document.ctimeNs &&
    cached.pdfIno === document.ino &&
    cached.pdfDev === document.dev
  )
}

function pdfIdentityKey(document: VaultPdfIdentity | undefined): string {
  if (document === undefined) return 'missing'
  return JSON.stringify([
    document.pdfPath,
    document.pdfSize,
    document.mtimeNs,
    document.ctimeNs,
    document.ino,
    document.dev,
  ])
}

/** In-flight parse/cache jobs so opening a paper and preheating it do not parse twice. */
const prepareTasks = new Map<string, Promise<PrepareResult>>()

async function readCachedContext(
  file: string,
  info: { title: string; authors: string[] },
  document: DocumentRef,
): Promise<StoredPaperContext | undefined> {
  try {
    const cached = JSON.parse(await fs.readFile(file, 'utf8')) as StoredPaperContext
    if (
      Array.isArray(cached.pages) &&
      cached.pages.length > 0 &&
      cached.title === info.title &&
      Array.isArray(cached.authors) &&
      cached.authors.join('\u0000') === info.authors.join('\u0000') &&
      cachedMatchesDocument(cached, document)
    ) {
      return cached
    }
  } catch {
    // cache miss is normal
  }
  return undefined
}

async function readLegacyReaderPages(
  reader: VaultReader,
  id: string,
): Promise<Array<{ page: number; text: string }>> {
  if (typeof reader.fullText === 'function') {
    return await reader.fullText(id)
  }
  // Compatibility for custom/legacy VaultReader implementations.
  const opened = await reader.open(id)
  const fallbackPages: Array<{ page: number; text: string }> = [
    { page: opened.page.page, text: opened.page.text },
  ]
  for (let page = 2; page <= opened.pageCount; page += 1) {
    const result = await reader.page(id, page)
    fallbackPages.push({ page: result.page.page, text: result.page.text })
  }
  return fallbackPages
}

async function writeContextAtomic(file: string, stored: StoredPaperContext): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await fs.writeFile(tmp, JSON.stringify(stored), 'utf8')
    await fs.rename(tmp, file)
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * Load the cached context, or read one fixed text snapshot and cache it. The
 * cache is bound to the resolved PDF content SHA-256 / parser generation /
 * actual path + stat identity, plus title and authors, so replacing or
 * rebinding the PDF or upgrading the parser refreshes the context.
 */
export async function prepareContext(
  vaultRoot: string,
  id: string,
  reader: VaultReader,
): Promise<PrepareResult> {
  // E02 opt-in timing covers the whole request; disabled adds one boolean check.
  const startedAt = diagnosticsEnabled() ? performance.now() : undefined
  // Do not join an in-flight job that started for different current bytes.
  const identityKey = pdfIdentityKey(inspectVaultPdf(vaultRoot, id))
  const key = `${path.resolve(vaultRoot)}\u0000${id}\u0000${identityKey}\u0000${PARSER_VERSION}`
  const running = prepareTasks.get(key)
  if (running !== undefined) {
    const result = await running
    emitContextPrepare(startedAt, result)
    return result
  }
  const task = prepareContextNow(vaultRoot, id, reader)
  prepareTasks.set(key, task)
  try {
    const result = await task
    emitContextPrepare(startedAt, result)
    return result
  } finally {
    prepareTasks.delete(key)
  }
}

async function prepareContextNow(
  vaultRoot: string,
  id: string,
  reader: VaultReader,
): Promise<PrepareResult> {
  const info = noteInfo(vaultRoot, id)
  const file = contextFile(vaultRoot, id)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = inspectVaultPdf(vaultRoot, id)
    let pages: ReadonlyArray<{ page: number; text: string }>
    let document: DocumentRef
    if (typeof reader.identify === 'function' && typeof reader.fullText === 'function') {
      // Identity + one whole-paper snapshot read; never a per-page loop. The
      // identity is re-checked against the live PDF below.
      document = await reader.identify(id)
      pages = await reader.fullText(id)
      if (pages.length === 0) {
        throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      }
    } else if (typeof reader.readText === 'function') {
      // Reader exposing only a combined content-bound read.
      const read = await reader.readText(id)
      if (read.pages.length === 0) {
        throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      }
      pages = read.pages
      document = read.document
    } else {
      // Custom reader without identity methods: hash the resolved real PDF as
      // the content anchor. A valid cache can be answered without touching the
      // custom reader at all; pages are only collected on a cache miss.
      document = await readCurrentDocument(vaultRoot, id, PARSER_VERSION)
      const anchor = inspectVaultPdf(vaultRoot, id)
      if (
        anchor === undefined ||
        !samePdfIdentity(anchor, document) ||
        (before !== undefined && !samePdfIdentity(before, document))
      ) {
        continue
      }
      const cachedBeforeRead = await readCachedContext(file, info, document)
      if (cachedBeforeRead !== undefined) {
        const settled = inspectVaultPdf(vaultRoot, id)
        if (settled !== undefined && samePdfIdentity(settled, document)) {
          return { context: cachedBeforeRead, cached: true, document }
        }
        continue
      }
      pages = await readLegacyReaderPages(reader, id)
      if (pages.length === 0) {
        throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      }
    }
    const after = inspectVaultPdf(vaultRoot, id)
    if (
      after === undefined ||
      !samePdfIdentity(after, document) ||
      (before !== undefined && !samePdfIdentity(before, document))
    ) {
      // The PDF/note changed while this snapshot was taken: never validate a
      // cache or write a record against the wrong identity.
      continue
    }
    const cached = await readCachedContext(file, info, document)
    if (cached !== undefined) {
      const settled = inspectVaultPdf(vaultRoot, id)
      if (settled !== undefined && samePdfIdentity(settled, document)) {
        return { context: cached, cached: true, document }
      }
      continue
    }
    const context = buildPaperContext({
      id,
      title: info.title,
      authors: info.authors,
      pages: pages.map((page) => ({ page: page.page, text: page.text })),
      pageCount: pages.length,
      pdfMtimeMs: document.mtimeMs,
    })
    const stored: StoredPaperContext = {
      ...context,
      pdfPath: document.pdfPath,
      pdfSize: document.pdfSize,
      pdfMtimeNs: document.mtimeNs,
      pdfCtimeNs: document.ctimeNs,
      pdfIno: document.ino,
      pdfDev: document.dev,
      pdfContentSha256: document.contentSha256,
      pdfContentKey: document.contentKey,
      pdfNotePath: document.notePath,
    }
    const settled = inspectVaultPdf(vaultRoot, id)
    if (settled === undefined || !samePdfIdentity(settled, document)) continue
    await writeContextAtomic(file, stored)
    return { context, cached: false, document }
  }
  throw appError('ERR_INTERNAL', 'PDF 在生成全文上下文期间持续变化，请重试')
}

export function summarizeContext(context: PaperContext, cached: boolean): ContextSummary {
  return {
    id: context.id,
    title: context.title,
    pageCount: context.pageCount,
    chars: context.chars,
    keywords: context.keywords,
    cached,
    coverage: buildContextSelection(context).coverage,
  }
}
