/** Metadata enrichment: Crossref first, PDF info fallback (FR-LIB-02). */
import { appError } from '../../shared/errors.js'
import type { PaperMeta } from '../../shared/library.js'

export interface HttpClient {
  fetchJson(url: string, init?: { headers?: Record<string, string> }): Promise<unknown>
}

export interface MetadataOptions {
  mailto?: string
}

const DOI_PATTERN = /10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+/

/** Extract and normalize a DOI from user text or a paper's first page. */
export function extractDoi(text: string): string | undefined {
  const match = DOI_PATTERN.exec(text)
  if (match === null) return undefined
  return normalizeDoi(match[0])
}

export function normalizeDoi(input: string): string | undefined {
  const trimmed = input
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '')
  return DOI_PATTERN.test(trimmed) ? trimmed.toLowerCase() : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function crossrefAuthor(author: unknown): string | undefined {
  const record = asRecord(author)
  if (record === undefined) return undefined
  const family = asString(record.family)
  const given = asString(record.given)
  if (family !== undefined && given !== undefined) return `${family}, ${given}`
  return family ?? asString(record.name)
}

/** Parse a Crossref `/works/{doi}` payload. */
export function parseCrossrefWork(payload: unknown): PaperMeta | undefined {
  const root = asRecord(payload)
  const message = asRecord(root?.message)
  if (message === undefined) return undefined
  const title = Array.isArray(message.title) ? asString(message.title[0]) : asString(message.title)
  if (title === undefined) return undefined
  const authors = Array.isArray(message.author)
    ? message.author.map(crossrefAuthor).filter((author): author is string => author !== undefined)
    : []
  const issued = asRecord(message.issued)
  const dateParts = issued?.['date-parts']
  const year =
    Array.isArray(dateParts) && Array.isArray(dateParts[0]) && typeof dateParts[0][0] === 'number'
      ? dateParts[0][0]
      : undefined
  const container = Array.isArray(message['container-title'])
    ? asString(message['container-title'][0])
    : asString(message['container-title'])
  return {
    title,
    authors,
    ...(container === undefined ? {} : { venue: container }),
    ...(year === undefined ? {} : { year }),
    ...(asString(message.DOI) === undefined ? {} : { doi: asString(message.DOI)?.toLowerCase() }),
    ...(asString(message.abstract) === undefined
      ? {}
      : { abstract: stripJats(asString(message.abstract) ?? '') }),
    source: 'crossref',
  }
}

function stripJats(value: string): string {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Look a paper up by DOI on Crossref (free, no key; polite pool via mailto). */
export async function fetchCrossrefByDoi(
  doi: string,
  http: HttpClient,
  options: MetadataOptions = {},
): Promise<PaperMeta | undefined> {
  const normalized = normalizeDoi(doi)
  if (normalized === undefined) {
    throw appError('ERR_VALIDATION', `不是合法 DOI：${doi}`)
  }
  try {
    const payload = await http.fetchJson(
      `https://api.crossref.org/works/${encodeURIComponent(normalized)}`,
      {
        headers: {
          'user-agent': `research-desk/0.1${options.mailto === undefined ? '' : ` (mailto:${options.mailto})`}`,
        },
      },
    )
    return parseCrossrefWork(payload)
  } catch {
    return undefined
  }
}

/** Parse a Crossref `/works?query.bibliographic=` search payload (title search). */
export function parseCrossrefSearch(payload: unknown): PaperMeta[] {
  const root = asRecord(payload)
  const message = asRecord(root?.message)
  const items = message?.items
  if (!Array.isArray(items)) return []
  return items
    .slice(0, 5)
    .map((item) => parseCrossrefWork({ message: item }))
    .filter((meta): meta is PaperMeta => meta !== undefined)
}

const TITLE_MATCH_THRESHOLD = 0.85

function titleTokens(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 1),
  )
}

/** Jaccard similarity of title tokens; guards against same-topic wrong papers. */
export function titleSimilarity(left: string, right: string): number {
  const a = titleTokens(left)
  const b = titleTokens(right)
  if (a.size === 0 || b.size === 0) return 0
  let intersection = 0
  for (const token of a) if (b.has(token)) intersection += 1
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * A title-only match is accepted only when every token of the shorter title is
 * present in the longer one AND the titles are nearly identical. Without this,
 * Crossref happily returns a same-topic article ("How to read a scientific
 * paper") for "How to Read a Paper" — and metadata lies are worse than no metadata.
 */
export function titlesMatch(left: string, right: string): boolean {
  const a = titleTokens(left)
  const b = titleTokens(right)
  if (a.size === 0 || b.size === 0) return false
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  for (const token of small) if (!large.has(token)) return false
  return titleSimilarity(left, right) >= TITLE_MATCH_THRESHOLD || small.size === large.size
}

export async function fetchCrossrefByTitle(
  title: string,
  http: HttpClient,
  options: MetadataOptions = {},
): Promise<PaperMeta | undefined> {
  if (title.trim().length < 6) return undefined
  try {
    const payload = await http.fetchJson(
      `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(title)}&rows=5`,
      {
        headers: {
          'user-agent': `research-desk/0.1${options.mailto === undefined ? '' : ` (mailto:${options.mailto})`}`,
        },
      },
    )
    // Never trust a title-only search blindly: a same-topic paper is not this paper.
    return parseCrossrefSearch(payload).find((candidate) => titlesMatch(candidate.title, title))
  } catch {
    return undefined
  }
}

export interface ResolveMetadataInput {
  doi?: string
  title?: string
  authors?: string[]
  year?: number
}

/** Merge remote metadata with what the PDF itself declares. */
export async function resolveMetadata(
  input: ResolveMetadataInput,
  http: HttpClient,
  options: MetadataOptions = {},
): Promise<PaperMeta | undefined> {
  if (input.doi !== undefined) {
    const byDoi = await fetchCrossrefByDoi(input.doi, http, options)
    if (byDoi !== undefined) return byDoi
  }
  if (input.title !== undefined) {
    const byTitle = await fetchCrossrefByTitle(input.title, http, options)
    if (byTitle !== undefined) return byTitle
  }
  if (input.title !== undefined && input.title.trim().length > 0) {
    return {
      title: input.title.trim(),
      authors: input.authors ?? [],
      ...(input.year === undefined ? {} : { year: input.year }),
      ...(input.doi === undefined ? {} : { doi: normalizeDoi(input.doi) }),
      source: 'pdf',
    }
  }
  return undefined
}
