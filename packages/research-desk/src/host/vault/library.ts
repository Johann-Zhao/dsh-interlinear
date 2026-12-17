/**
 * Library view data layer (M7): reads the vault once and produces table rows
 * (title/authors/year/status/tags + derived highlight count, summary state,
 * reading progress). Filtering/sorting/counts are pure and unit tested.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import type {
  LibraryCollection,
  LibraryCounts,
  LibraryItem,
  LibraryPageResult,
  LibraryQuery,
  LibrarySort,
} from '../../shared/vault.js'
import { effectiveReadingStatus } from '../../shared/vault.js'
import { ensureVaultLayout, isSafePaperId, pdfFilePath, vaultPaths } from './config.js'
import { parseHighlights } from './highlight.js'
import { parseNote } from './note.js'

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Clean a title for display only (the note and its id stay untouched):
 * drop private-use glyphs (PDF-extraction residue such as U+F020), invisible
 * format characters, lone surrogates and control characters, then collapse
 * all whitespace. Legitimate punctuation and CJK text are preserved.
 */
export function sanitizeDisplayTitle(raw: string): string {
  return raw
    .replace(/[\p{Co}\p{Cf}\p{Cs}]/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function readCachedPageCount(vaultRoot: string, id: string): number | undefined {
  const file = path.join(vaultPaths(vaultRoot).cacheDir, 'parse', `${id}.json`)
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
      parsed?: { pageCount?: number }
    }
    return asNumber(parsed.parsed?.pageCount)
  } catch {
    return undefined
  }
}

/** Read every `<id>.md` and derive one library row per paper. */
export function collectLibraryItems(vaultRoot: string): LibraryItem[] {
  const paths = ensureVaultLayout(vaultRoot)
  let dirs: string[]
  try {
    dirs = readdirSync(paths.papersDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const items: LibraryItem[] = []
  for (const dir of dirs) {
    const noteFile = path.join(paths.papersDir, dir, `${dir}.md`)
    let content: string
    try {
      content = readFileSync(noteFile, 'utf8')
    } catch {
      continue
    }
    const parsed = parseNote(content)
    if (parsed.missingFrontmatter) continue
    const fm = parsed.frontmatter
    const id = asString(fm['id'])
    const rawTitle = asString(fm['title'])
    if (id === undefined || rawTitle === undefined || !isSafePaperId(id)) continue
    const cleanTitle = sanitizeDisplayTitle(rawTitle)
    const pdf = pdfFilePath(vaultRoot, id)
    let fileSize: number | undefined
    try {
      fileSize = statSync(pdf).size
    } catch {
      fileSize = undefined
    }
    const summaryState =
      fm['summary'] === 'ai' || fm['summary'] === 'edited' ? fm['summary'] : 'none'
    const pageCount = readCachedPageCount(vaultRoot, id)
    const added = asString(fm['added'])
    const lastPage = asNumber(fm['last_page'])
    items.push({
      id,
      // Display-only cleanup; never written back to the note.
      title: cleanTitle.length > 0 ? cleanTitle : id,
      authors: asStringArray(fm['authors']),
      ...(asNumber(fm['year']) === undefined ? {} : { year: asNumber(fm['year']) }),
      tags: asStringArray(fm['tags']),
      status: effectiveReadingStatus(fm['status'], lastPage),
      summary: summaryState,
      file: noteFile,
      ...(added === undefined ? {} : { added }),
      ...(lastPage === undefined ? {} : { lastPage }),
      ...(pageCount === undefined ? {} : { pageCount }),
      ...(fileSize === undefined ? {} : { fileSize }),
      highlightCount: parseHighlights(content).length,
      hasSummary: summaryState !== 'none',
    })
  }
  return items
}

function matchesCollection(item: LibraryItem, collection: LibraryCollection): boolean {
  switch (collection) {
    case 'all':
    case 'recent':
      return true
    case 'pending':
      return item.status === '待读'
    case 'reading':
      return item.status === '在读'
    case 'read':
      return item.status === '已读'
    case 'with-summary':
      return item.hasSummary
    case 'with-highlights':
      return item.highlightCount > 0
  }
}

function matchesQuery(item: LibraryItem, query: LibraryQuery): boolean {
  if (query.tag !== undefined && !item.tags.includes(query.tag)) return false
  const q = query.q?.trim().toLowerCase()
  if (q === undefined || q.length === 0) return true
  return (
    item.title.toLowerCase().includes(q) ||
    item.authors.some((author) => author.toLowerCase().includes(q)) ||
    item.tags.some((tag) => tag.toLowerCase().includes(q)) ||
    (item.year !== undefined && String(item.year).includes(q))
  )
}

const STATUS_ORDER: Record<string, number> = { 待读: 0, 在读: 1, 已读: 2 }

function compareItems(a: LibraryItem, b: LibraryItem, sort: LibrarySort): number {
  switch (sort) {
    case 'title':
      return a.title.localeCompare(b.title)
    case 'year':
      return (a.year ?? 0) - (b.year ?? 0)
    case 'status':
      return (STATUS_ORDER[a.status] ?? 0) - (STATUS_ORDER[b.status] ?? 0)
    case 'highlights':
      return a.highlightCount - b.highlightCount
    case 'added':
    default:
      return (a.added ?? '').localeCompare(b.added ?? '')
  }
}

export function buildCounts(items: readonly LibraryItem[]): LibraryCounts {
  return {
    all: items.length,
    pending: items.filter((item) => item.status === '待读').length,
    reading: items.filter((item) => item.status === '在读').length,
    read: items.filter((item) => item.status === '已读').length,
    withSummary: items.filter((item) => item.hasSummary).length,
    withHighlights: items.filter((item) => item.highlightCount > 0).length,
  }
}

/** Pure filter + sort + paginate over the scanned items. */
export function queryLibrary(
  items: readonly LibraryItem[],
  query: LibraryQuery = {},
): LibraryPageResult {
  const collection = query.collection ?? 'all'
  const sort = query.sort ?? 'added'
  const order = query.order ?? 'desc'
  let rows = items.filter(
    (item) => matchesCollection(item, collection) && matchesQuery(item, query),
  )
  rows = rows
    .slice()
    .sort((a, b) => (order === 'asc' ? compareItems(a, b, sort) : compareItems(b, a, sort)))
  const total = rows.length
  const offset = Math.max(0, query.offset ?? 0)
  const limit = Math.max(1, Math.min(200, query.limit ?? 100))
  return { items: rows.slice(offset, offset + limit), total, counts: buildCounts(items) }
}
