/**
 * Whole-paper context preheat (FR-CHAT-01, ADR-0008).
 *
 * The parsed PDF is flattened into one cached JSON file per paper so the first
 * question on a paper is fast and repeatable: `<cache>/context/<id>.json`.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ParsedPaper } from '../../shared/documents.js'
import { appError } from '../../shared/errors.js'
import type { ContextSummary, PaperContext } from '../../shared/vault.js'
import { noteFilePath, pdfFilePath, vaultPaths } from './config.js'
import { parseNote } from './note.js'
import type { VaultReader } from './reader.js'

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
  pages: ParsedPaper['pages']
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
 * Load the cached context, or parse the PDF and cache it. The cache is keyed by
 * PDF mtime, so replacing the PDF refreshes the context automatically.
 */
export async function prepareContext(
  vaultRoot: string,
  id: string,
  reader: VaultReader,
): Promise<PrepareResult> {
  const info = noteInfo(vaultRoot, id)
  const pdf = pdfFilePath(vaultRoot, id)
  const pdfMtimeMs = existsSync(pdf) ? statSync(pdf).mtimeMs : 0
  const file = contextFile(vaultRoot, id)
  try {
    const cached = JSON.parse(await fs.readFile(file, 'utf8')) as PaperContext
    if (cached.pages?.length > 0 && cached.pdfMtimeMs === pdfMtimeMs) {
      return { context: cached, cached: true }
    }
  } catch {
    // cache miss is normal
  }
  const opened = await reader.open(id)
  const pages = [opened.page]
  for (let page = 2; page <= opened.pageCount; page += 1) {
    const result = await reader.page(id, page)
    pages.push(result.page)
  }
  const context = buildPaperContext({
    id,
    title: info.title,
    authors: info.authors,
    pages,
    pageCount: opened.pageCount,
    pdfMtimeMs,
  })
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(context), 'utf8')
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
  }
}
