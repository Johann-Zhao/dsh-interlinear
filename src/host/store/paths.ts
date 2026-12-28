/** Filename / paper id rules (FR-LIB-04). */
import { createHash } from 'node:crypto'
import type { PaperMeta } from '../../shared/library.js'

const MAX_KEYWORD = 28

/** Strip diacritics and non-alphanumerics; ASCII slug for file-system safety. */
export function slugify(value: string, maxLength = 40): string {
  const ascii = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
  return ascii.slice(0, maxLength).replace(/-+$/g, '')
}

function firstAuthorSurname(authors: string[]): string {
  const first = authors[0]?.trim() ?? ''
  if (first === '') return 'anon'
  // CJK names cannot be slugified; a stable marker beats "anon".
  if (/[\u4e00-\u9fff]/.test(first)) return 'cn'
  // "Randall, S." -> Randall
  if (first.includes(',')) return slugify(first.split(',')[0] ?? 'anon', 24) || 'anon'
  const parts = first.split(/\s+/).filter((part) => part.length > 0)
  const last = parts[parts.length - 1] ?? 'anon'
  // Chinese-order names in English papers: "Tong J" -> Tong, not the initial.
  if (parts.length >= 2 && /^[A-Za-z]\.?$/.test(last)) {
    return slugify(parts[0] ?? 'anon', 24) || 'anon'
  }
  return slugify(last, 24) || 'anon'
}

function titleKeyword(title: string): string {
  const stop = new Set([
    'a',
    'an',
    'the',
    'of',
    'on',
    'in',
    'for',
    'and',
    'to',
    'with',
    'from',
    'by',
  ])
  const words = title
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 2 && !stop.has(w.toLowerCase()))
    .slice(0, 2)
    .join('-')
  const keyword = slugify(words, MAX_KEYWORD)
  if (keyword.length > 0) return keyword
  // CJK titles have no ASCII words; keep ids stable with a short content hash.
  const hash = createHash('sha1').update(title).digest('hex').slice(0, 6)
  return `p${hash}`
}

/** `YYYY_firstAuthor_keywords`, e.g. `2011-randall-rolling-bearing-diag`. */
export function paperId(meta: PaperMeta): string {
  const year = meta.year === undefined ? 'nd' : String(meta.year)
  return `${year}-${firstAuthorSurname(meta.authors)}-${titleKeyword(meta.title)}`
}

/** Ensure uniqueness by appending `-2`, `-3`, ... */
export function uniqueId(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  let index = 2
  while (taken.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

export function paperDir(paperIdValue: string): string {
  return `Papers/${paperIdValue}`
}

export function paperMarkdownPath(paperIdValue: string): string {
  return `${paperDir(paperIdValue)}/paper.md`
}

export function paperClaimsPath(paperIdValue: string): string {
  return `${paperDir(paperIdValue)}/claims.json`
}

export function paperPdfPath(paperIdValue: string): string {
  return `${paperDir(paperIdValue)}/paper.pdf`
}

export function cacheDir(sha1: string): string {
  return `.cache/${sha1}`
}
