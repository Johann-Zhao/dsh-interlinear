import type { TextBlock, TextLine } from '../../shared/documents.js'

/** One page of plain text plus its layout, used by the binder. */
export interface PageSource {
  page: number
  text: string
  blocks?: TextBlock[]
  lines?: TextLine[]
}

export interface RawClaim {
  id?: string
  text: string
  quote: string
  /** Page reported by the model; verified against the found page. */
  page?: number
}

export type BindTier = 'exact' | 'normalized' | 'substring'

export interface VerifiedClaim {
  id: string
  text: string
  quote: string
  page: number
  verified: boolean
  tier?: BindTier
  spanId?: string
  /** Original-document text that matched, for highlighting. */
  matchedText?: string
  pageMismatch?: boolean
  reason?: string
}

export interface BinderStats {
  total: number
  verified: number
  dropped: number
  exact: number
  normalized: number
  substring: number
  pageMismatch: number
}

export interface BindResult {
  claims: VerifiedClaim[]
  stats: BinderStats
  dropped: Array<{ claim: RawClaim; reason: string }>
}

interface Normalized {
  value: string
  /** normalized index -> original index */
  map: number[]
}

const LIGATURES: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\u2018': "'",
  '\u2019': "'",
  '\u201C': '"',
  '\u201D': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u00A0': ' ',
}

/**
 * Normalize a text fragment while remembering where every normalized character
 * came from. Handles hyphen line breaks (`diagnos-\ntics` -> `diagnostics`),
 * ligatures, smart quotes and whitespace runs.
 */
export function normalizeWithMap(text: string): Normalized {
  const out: string[] = []
  const map: number[] = []
  let lastWasSpace = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === undefined) continue

    // Hyphen at end of line: join the two halves of a word.
    if (ch === '-' && (text[i + 1] === '\n' || text[i + 1] === '\r')) {
      i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 2 : 1
      continue
    }

    const mapped = LIGATURES[ch] ?? ch
    if (mapped === ' ') {
      if (lastWasSpace) continue
      out.push(' ')
      map.push(i)
      lastWasSpace = true
      continue
    }
    if (mapped === '\n' || mapped === '\r' || mapped === '\t') {
      if (lastWasSpace) continue
      out.push(' ')
      map.push(i)
      lastWasSpace = true
      continue
    }
    for (let k = 0; k < mapped.length; k += 1) {
      out.push(mapped[k] as string)
      map.push(i)
    }
    lastWasSpace = false
  }
  // Drop trailing space.
  while (out.length > 0 && out[out.length - 1] === ' ') {
    out.pop()
    map.pop()
  }
  return { value: out.join(''), map }
}

export function normalizeText(text: string): string {
  return normalizeWithMap(text).value
}

/** Find the longest word-window of `quote` (>= minChars) that occurs on the page. */
function longestWindowMatch(
  pageNorm: string,
  quoteNorm: string,
  minChars: number,
): { index: number; length: number } | null {
  const words = quoteNorm.split(' ').filter(Boolean)
  if (words.length < 2) return null
  for (let size = words.length; size >= 1; size -= 1) {
    for (let start = 0; start + size <= words.length; start += 1) {
      const candidate = words.slice(start, start + size).join(' ')
      if (candidate.length < minChars) continue
      const index = pageNorm.indexOf(candidate)
      if (index >= 0) return { index, length: candidate.length }
    }
  }
  return null
}

function originalRange(
  norm: Normalized,
  index: number,
  length: number,
  original: string,
): [number, number] {
  const start = norm.map[index] ?? 0
  const lastMapped = norm.map[index + length - 1]
  const end = lastMapped === undefined ? original.length : lastMapped + 1
  return [start, Math.max(start, end)]
}

function findBlock(
  blocks: TextBlock[] | undefined,
  page: number,
  start: number,
  end: number,
): string | undefined {
  if (blocks === undefined) return undefined
  const hit = blocks.find((b) => b.page === page && b.start <= start && b.end >= end)
  return hit?.id
}

export class QuoteBinder {
  private readonly pages: PageSource[]
  private readonly normalized: Map<number, Normalized>

  constructor(pages: PageSource[]) {
    this.pages = pages
    this.normalized = new Map(pages.map((p) => [p.page, normalizeWithMap(p.text)]))
  }

  bindClaim(
    claim: RawClaim,
    minChars = 24,
  ): {
    verified: boolean
    tier?: BindTier
    page?: number
    spanId?: string
    matchedText?: string
    pageMismatch?: boolean
    reason?: string
  } {
    const rawQuote = claim.quote.trim()
    const quoteNorm = normalizeText(claim.quote)
    if (quoteNorm.length < 4) {
      return { verified: false, reason: 'quote too short' }
    }
    const candidates = this.candidates(claim.page)

    // Pass 1: verbatim (after trimming) on any candidate page.
    for (const page of candidates) {
      const index = page.text.indexOf(rawQuote)
      if (index >= 0) {
        return this.hit(claim, page, index, index + rawQuote.length, 'exact', quoteNorm)
      }
    }

    // Pass 2: normalized match (hyphen line breaks, ligatures, quotes, whitespace).
    for (const page of candidates) {
      const norm = this.normalized.get(page.page)
      if (norm === undefined) continue
      const index = norm.value.indexOf(quoteNorm)
      if (index < 0) continue
      const [start, end] = originalRange(norm, index, quoteNorm.length, page.text)
      return this.hit(claim, page, start, end, 'normalized', quoteNorm)
    }

    // Pass 3: longest word-window (model merged/omitted words at the edges).
    for (const page of candidates) {
      const norm = this.normalized.get(page.page)
      if (norm === undefined) continue
      const window = longestWindowMatch(norm.value, quoteNorm, minChars)
      if (window === null) continue
      const [start, end] = originalRange(norm, window.index, window.length, page.text)
      return this.hit(claim, page, start, end, 'substring', quoteNorm)
    }

    return { verified: false, reason: 'quote not found on candidate pages' }
  }

  private hit(
    claim: RawClaim,
    page: PageSource,
    start: number,
    end: number,
    tier: BindTier,
    _quoteNorm: string,
  ): {
    verified: true
    tier: BindTier
    page: number
    spanId: string
    matchedText: string
    pageMismatch: boolean
  } {
    return {
      verified: true,
      tier,
      page: page.page,
      spanId: findBlock(page.blocks, page.page, start, end) ?? `p${page.page}:${start}-${end}`,
      matchedText: page.text.slice(start, end),
      pageMismatch: claim.page !== undefined && claim.page !== page.page,
    }
  }

  private candidates(page: number | undefined): PageSource[] {
    if (page === undefined) return this.pages
    const hit = this.pages.find((p) => p.page === page)
    if (hit !== undefined) return [hit, ...this.pages.filter((p) => p.page !== page)]
    return this.pages
  }
}

/** Verify a batch of model claims; unbound claims are dropped, never displayed. */
export function bindClaims(pages: PageSource[], claims: RawClaim[], minChars = 24): BindResult {
  const binder = new QuoteBinder(pages)
  const accepted: VerifiedClaim[] = []
  const dropped: Array<{ claim: RawClaim; reason: string }> = []
  const stats: BinderStats = {
    total: claims.length,
    verified: 0,
    dropped: 0,
    exact: 0,
    normalized: 0,
    substring: 0,
    pageMismatch: 0,
  }

  claims.forEach((claim, index) => {
    const result = binder.bindClaim(claim, minChars)
    if (!result.verified || result.page === undefined) {
      stats.dropped += 1
      dropped.push({ claim, reason: result.reason ?? 'unbound' })
      return
    }
    if (result.tier === 'exact') stats.exact += 1
    else if (result.tier === 'normalized') stats.normalized += 1
    else stats.substring += 1
    if (result.pageMismatch === true) stats.pageMismatch += 1
    stats.verified += 1
    accepted.push({
      id: claim.id ?? `c-${index + 1}`,
      text: claim.text,
      quote: claim.quote,
      page: result.page,
      verified: true,
      tier: result.tier,
      spanId: result.spanId,
      matchedText: result.matchedText,
      pageMismatch: result.pageMismatch,
    })
  })

  return { claims: accepted, stats, dropped }
}
