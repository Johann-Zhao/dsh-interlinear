/**
 * Whole-paper context preheat (FR-CHAT-01, ADR-0008).
 *
 * The parsed PDF is flattened into one cached JSON file per paper so the first
 * question on a paper is fast and repeatable: `<cache>/context/<id>.json`.
 */
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { ContextSummary, PaperContext } from '../../shared/vault.js'
import { PARSER_VERSION } from '../ingest/parse.js'
import { buildContextSelection } from './chat.js'
import { noteFilePath, vaultPaths } from './config.js'
import { parseNote } from './note.js'
import { inspectVaultPdf, type VaultPdfIdentity, type VaultReader } from './reader.js'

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
  const file = noteFilePath(vaultRoot, id)
  if (!existsSync(file)) throw appError('ERR_NOT_FOUND', `vault 中没有这篇论文：${id}`)
  const fm = parseNote(readFileSync(file, 'utf8')).frontmatter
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
}

/**
 * Optional file-binding fields added to `context/<id>.json`. Older caches
 * without them are rebuilt once from the text snapshot instead of trusted.
 */
interface StoredPaperContext extends PaperContext {
  pdfPath?: string
  pdfSize?: number
  pdfMtimeNs?: string
  pdfCtimeNs?: string
  pdfIno?: string
  pdfDev?: string
}

function samePdfIdentity(first: VaultPdfIdentity, second: VaultPdfIdentity): boolean {
  return (
    first.pdfPath === second.pdfPath &&
    first.pdfSize === second.pdfSize &&
    first.mtimeMs === second.mtimeMs &&
    first.mtimeNs === second.mtimeNs &&
    first.ctimeNs === second.ctimeNs &&
    first.ino === second.ino &&
    first.dev === second.dev
  )
}

function cachedMatchesPdf(cached: StoredPaperContext, identity: VaultPdfIdentity): boolean {
  return (
    cached.pdfMtimeMs === identity.mtimeMs &&
    cached.pdfPath === identity.pdfPath &&
    cached.pdfSize === identity.pdfSize &&
    cached.pdfMtimeNs === identity.mtimeNs &&
    cached.pdfCtimeNs === identity.ctimeNs &&
    cached.pdfIno === identity.ino &&
    cached.pdfDev === identity.dev
  )
}

function pdfIdentityKey(identity: VaultPdfIdentity | undefined): string {
  if (identity === undefined) return 'missing'
  return JSON.stringify([
    identity.pdfPath,
    identity.pdfSize,
    identity.mtimeNs,
    identity.ctimeNs,
    identity.ino,
    identity.dev,
  ])
}

/** In-flight parse/cache jobs so opening a paper and preheating it do not parse twice. */
const prepareTasks = new Map<string, Promise<PrepareResult>>()

/**
 * Load the cached context, or read the text snapshot once and cache it. The
 * cache is bound to the resolved PDF path/size/stat identity, parser
 * generation, title and authors, so replacing or rebinding the PDF or
 * upgrading the parser refreshes the context automatically.
 */
export async function prepareContext(
  vaultRoot: string,
  id: string,
  reader: VaultReader,
): Promise<PrepareResult> {
  // Do not join an in-flight job that started for different bytes.
  const identityKey = pdfIdentityKey(inspectVaultPdf(vaultRoot, id))
  const key = `${path.resolve(vaultRoot)}\u0000${id}\u0000${identityKey}\u0000${PARSER_VERSION}`
  const running = prepareTasks.get(key)
  if (running !== undefined) return running
  const task = prepareContextNow(vaultRoot, id, reader)
  prepareTasks.set(key, task)
  try {
    return await task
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
  const currentIdentity = inspectVaultPdf(vaultRoot, id)
  if (currentIdentity !== undefined) {
    try {
      const cached = JSON.parse(await fs.readFile(file, 'utf8')) as StoredPaperContext
      if (
        cached.pages?.length > 0 &&
        cached.parserVersion === PARSER_VERSION &&
        cached.title === info.title &&
        cached.authors.join('\u0000') === info.authors.join('\u0000') &&
        cachedMatchesPdf(cached, currentIdentity)
      ) {
        const afterRead = inspectVaultPdf(vaultRoot, id)
        if (afterRead !== undefined && samePdfIdentity(afterRead, currentIdentity)) {
          return { context: cached, cached: true }
        }
      }
    } catch {
      // cache miss is normal
    }
  }

  let pages: ReadonlyArray<Pick<ParsedPaper['pages'][number], 'page' | 'text'>> = []
  let pageCount = 0
  let identity: VaultPdfIdentity | undefined
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = inspectVaultPdf(vaultRoot, id)
    if (typeof reader.fullText === 'function') {
      // One snapshot read constructs every page; no open/page loop.
      const textPages = await reader.fullText(id)
      if (textPages.length === 0) {
        throw appError('ERR_PARSE_FAILED', '这篇 PDF 没有可读页面')
      }
      pages = textPages
      pageCount = textPages.length
    } else {
      // Compatibility for custom/legacy VaultReader implementations.
      const opened = await reader.open(id)
      const fallbackPages = [opened.page]
      for (let page = 2; page <= opened.pageCount; page += 1) {
        const result = await reader.page(id, page)
        fallbackPages.push(result.page)
      }
      pages = fallbackPages
      pageCount = opened.pageCount
    }
    const after = inspectVaultPdf(vaultRoot, id)
    const unchanged =
      before === undefined || after === undefined
        ? before === after
        : samePdfIdentity(before, after)
    if (unchanged) {
      identity = after
      break
    }
    if (attempt === 2) {
      throw appError('ERR_INTERNAL', 'PDF 在生成全文上下文期间持续变化，请重试')
    }
  }
  const context = buildPaperContext({
    id,
    title: info.title,
    authors: info.authors,
    pages: pages.map((page) => ({ page: page.page, text: page.text })),
    pageCount,
    pdfMtimeMs: identity?.mtimeMs ?? 0,
  })
  const stored: StoredPaperContext =
    identity === undefined
      ? context
      : {
          ...context,
          pdfPath: identity.pdfPath,
          pdfSize: identity.pdfSize,
          pdfMtimeNs: identity.mtimeNs,
          pdfCtimeNs: identity.ctimeNs,
          pdfIno: identity.ino,
          pdfDev: identity.dev,
        }
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    await fs.writeFile(tmp, JSON.stringify(stored), 'utf8')
    await fs.rename(tmp, file)
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined)
    throw error
  }
  return { context, cached: false }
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
