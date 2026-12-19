/**
 * Pure presentation model for AI chat evidence and context coverage.
 *
 * Kept free of React and DOM APIs so every rule (whether a citation's quote
 * was located in the real page text, counts, citation search matching,
 * coverage wording) is unit-testable in the node test environment.
 *
 * `verified` is kept as the internal data flag: it means only that the
 * model's verbatim quote was located in the PDF page text, not that the
 * claim is semantically supported by it. User-facing wording therefore says
 * 已定位/未定位.
 */
import type {
  ChatAnswer,
  ContextCoverage,
  ContextSummary,
  EvidenceCitation,
  SearchHit,
  StoredSummary,
} from '../shared/vault.js'

/** `paper.search` rejects queries longer than 120 characters. */
export const CITATION_QUERY_MAX_CHARS = 120
/** Longest quote preview rendered inside a citation chip. */
export const CITATION_PREVIEW_CHARS = 100
const REASON_PREVIEW_CHARS = 80

export function isPositivePageNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

/** Collapse whitespace runs so a quote reads as one short line in the card. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Truncate by code points (never splitting a surrogate pair) with an ellipsis. */
export function truncatePreview(text: string, maxChars = CITATION_PREVIEW_CHARS): string {
  const collapsed = collapseWhitespace(text)
  if (maxChars <= 0) return ''
  const chars = Array.from(collapsed)
  if (chars.length <= maxChars) return collapsed
  if (maxChars === 1) return '…'
  return `${chars
    .slice(0, maxChars - 1)
    .join('')
    .trimEnd()}…`
}

/** A citation whose verbatim quote was located in the real page text. */
export interface VerifiedCitationView {
  kind: 'verified'
  citation: EvidenceCitation
  /** Located page: where the quote was actually found. */
  page: number
  claimedPage?: number
  /** e.g. "✓ 原文已定位 · 第 3 页". */
  badgeText: string
  /** Short original sentence (`matchedText`, falling back to `quote`), ≤ 100 chars. */
  evidenceText: string
  /** "原文实际在第 N 页" when the model labelled a different page. */
  relocatedNote?: string
  /** Whether a searchable quote fragment exists for highlighting. */
  highlightable: boolean
}

/** A citation whose quote could not be located verbatim (includes legacy data without `verified`). */
export interface UnverifiedCitationView {
  kind: 'unverified'
  citation: EvidenceCitation
  badgeText: string
  reasonText: string
  /** The model's claimed quote, truncated for display. */
  quoteText?: string
  /** Valid positive page the model claimed; never a located page. */
  page?: number
  pageLabel?: string
}

export type CitationView = VerifiedCitationView | UnverifiedCitationView

/**
 * Build the display model for one citation.
 *
 * Only `verified === true` with a valid positive page counts as located.
 * Everything else — including old citations that have no `verified` field —
 * is rendered as not located (`未在原文定位`).
 */
export function buildCitationView(citation: EvidenceCitation): CitationView {
  const claimed = citation.claimedPage
  if (citation.verified === true && isPositivePageNumber(citation.page)) {
    const page = citation.page
    const rawText =
      citation.matchedText !== undefined && citation.matchedText.trim().length > 0
        ? citation.matchedText
        : (citation.quote ?? '')
    const relocatedNote =
      isPositivePageNumber(claimed) && claimed !== page ? `原文实际在第 ${page} 页` : undefined
    return {
      kind: 'verified',
      citation,
      page,
      ...(isPositivePageNumber(claimed) ? { claimedPage: claimed } : {}),
      badgeText: `✓ 原文已定位 · 第 ${page} 页`,
      evidenceText: truncatePreview(rawText),
      ...(relocatedNote === undefined ? {} : { relocatedNote }),
      highlightable: citationSearchQueries(citation).length > 0,
    }
  }
  const rawReason = citation.reason === undefined ? '' : collapseWhitespace(citation.reason)
  const reasonText =
    rawReason.length > 0
      ? truncatePreview(rawReason, REASON_PREVIEW_CHARS)
      : citation.verified === true
        ? '页码无效，无法定位原文'
        : '未提供原文引文'
  const rawQuote = citation.quote === undefined ? '' : collapseWhitespace(citation.quote)
  const quoteText = rawQuote.length > 0 ? truncatePreview(rawQuote) : undefined
  const page = isPositivePageNumber(citation.page) ? citation.page : undefined
  return {
    kind: 'unverified',
    citation,
    badgeText: '⚠ 未在原文定位',
    reasonText,
    ...(quoteText === undefined ? {} : { quoteText }),
    ...(page === undefined ? {} : { page, pageLabel: `查看所标第 ${page} 页` }),
  }
}

export interface CitationCounts {
  total: number
  verified: number
  unverified: number
}

/** Count citations exactly as they are rendered (located only when the quote was found). */
export function countCitations(citations: readonly EvidenceCitation[]): CitationCounts {
  let verified = 0
  for (const citation of citations) {
    if (buildCitationView(citation).kind === 'verified') verified += 1
  }
  return { total: citations.length, verified, unverified: citations.length - verified }
}

export function formatCitationCounts(citations: readonly EvidenceCitation[]): string {
  const counts = countCitations(citations)
  return `已定位引文 ${counts.verified} 条 · 未定位 ${counts.unverified} 条`
}

export interface FlattenedSearchMatch {
  page: number
  ordinal: number
  snippet: string
}

export interface CitationSearchMatch extends FlattenedSearchMatch {
  /** Index of this occurrence in the flattened `searchMatches` list. */
  index: number
}

/** Same flattening as `runSearch`: one entry per occurrence, in host order. */
export function flattenSearchHits(hits: readonly SearchHit[]): FlattenedSearchMatch[] {
  return hits.flatMap((hit) =>
    hit.occurrences.map((occurrence) => ({
      page: hit.page,
      ordinal: occurrence.ordinal,
      snippet: occurrence.snippet,
    })),
  )
}

/**
 * Pick the occurrence to paint for a citation: the first hit on the located
 * page. Hits on other pages are ignored; `index` addresses the flattened list
 * that `searchMatches` state receives.
 */
export function pickCitationMatch(
  hits: readonly SearchHit[] | undefined,
  page: number,
): CitationSearchMatch | undefined {
  if (hits === undefined || !isPositivePageNumber(page)) return undefined
  let index = 0
  for (const hit of hits) {
    for (const occurrence of hit.occurrences) {
      if (hit.page === page) {
        return { page, ordinal: occurrence.ordinal, snippet: occurrence.snippet, index }
      }
      index += 1
    }
  }
  return undefined
}

/**
 * Candidate `paper.search` queries for a located citation, in preference order.
 *
 * `matchedText` is an original slice of the real page text, so it is tried
 * verbatim first (the host search is literal, keeping newlines is fine);
 * `quote` is only a fallback. Each candidate is also tried with whitespace
 * collapsed, and clipped to the host's 120-character limit.
 */
export function citationSearchQueries(
  citation: Pick<EvidenceCitation, 'matchedText' | 'quote'>,
): string[] {
  const queries: string[] = []
  const add = (raw: string | undefined): void => {
    if (raw === undefined) return
    let query = raw.trim()
    if (query.length > CITATION_QUERY_MAX_CHARS) {
      query = query.slice(0, CITATION_QUERY_MAX_CHARS).trimEnd()
    }
    if (query.length === 0 || queries.includes(query)) return
    queries.push(query)
  }
  for (const raw of [citation.matchedText, citation.quote]) {
    if (raw === undefined) continue
    add(raw)
    const singleLine = collapseWhitespace(raw)
    if (singleLine.length > 0 && singleLine !== raw.trim()) add(singleLine)
  }
  return queries
}

/** Preferred query for highlighting a located citation, if any text exists. */
export function citationSearchQuery(
  citation: Pick<EvidenceCitation, 'matchedText' | 'quote'>,
): string | undefined {
  return citationSearchQueries(citation)[0]
}

export interface CoverageStats {
  totalPages: number
  /** Sorted, de-duplicated, valid page numbers within 1..totalPages. */
  includedPages: number[]
  includedCount: number
  omittedCount: number
  estimatedTokens: number
  truncated: boolean
  /** True only when not truncated AND every page 1..totalPages is included. */
  full: boolean
}

export function coverageStats(coverage: ContextCoverage): CoverageStats {
  const totalPages =
    Number.isFinite(coverage.totalPages) && coverage.totalPages > 0
      ? Math.floor(coverage.totalPages)
      : 0
  const includedPages = [
    ...new Set(
      coverage.includedPages.filter((page) => isPositivePageNumber(page) && page <= totalPages),
    ),
  ].sort((a, b) => a - b)
  const omittedCount = Math.max(0, totalPages - includedPages.length)
  const estimatedTokens =
    Number.isFinite(coverage.estimatedTokens) && coverage.estimatedTokens >= 0
      ? Math.round(coverage.estimatedTokens)
      : 0
  const truncated = coverage.truncated === true
  return {
    totalPages,
    includedPages,
    includedCount: includedPages.length,
    omittedCount,
    estimatedTokens,
    truncated,
    full: !truncated && totalPages > 0 && includedPages.length === totalPages,
  }
}

/**
 * "第 1–60 页" for a contiguous prefix, "第 1–10、12–20、25 页" for gaps,
 * or "0 页" for an empty selection.
 */
export function formatPageSelection(pages: readonly number[]): string {
  const sorted = [...new Set(pages.filter((page) => isPositivePageNumber(page)))].sort(
    (a, b) => a - b,
  )
  const first = sorted[0]
  if (first === undefined) return '0 页'
  const parts: string[] = []
  let start = first
  let previous = first
  const flush = (): void => {
    parts.push(start === previous ? `${start}` : `${start}–${previous}`)
  }
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index]
    if (current === undefined) continue
    if (current === previous + 1) {
      previous = current
      continue
    }
    flush()
    start = current
    previous = current
  }
  flush()
  return `第 ${parts.join('、')} 页`
}

/**
 * Status line after `context.prepare`.
 *
 * Without `coverage` (old host data) the original wording is kept. With
 * coverage, "全文" is only claimed when not truncated and every page is present.
 */
export function formatContextSummaryStatus(summary: ContextSummary): string {
  const cacheLabel = `缓存${summary.cached ? '命中' : '新建'}`
  const charsLabel = `${Math.round(summary.chars / 1000)}k 字符`
  const coverage = summary.coverage
  if (coverage === undefined) {
    return `已读入全文 ${summary.pageCount} 页 · ${charsLabel} · ${cacheLabel}`
  }
  const stats = coverageStats(coverage)
  if (stats.full) {
    return `已读入全文 ${stats.totalPages} 页 · ${charsLabel} · ${cacheLabel}`
  }
  const attached =
    stats.includedCount === 0
      ? '可随问题附上 0 页'
      : `可随问题附上${formatPageSelection(stats.includedPages)}`
  const suffix = stats.truncated
    ? '超出单次上下文预算；长论文的定位可能不完整'
    : '上下文覆盖不完整，部分页面未附上'
  return `${attached} / 共 ${stats.totalPages} 页（省略 ${stats.omittedCount} 页）· 约 ${stats.estimatedTokens} tokens · ${suffix}`
}

/** "附上 79/79 页" or "附上 60/79 页（受限）". */
export function formatContextUsage(coverage: ContextCoverage): string {
  const stats = coverageStats(coverage)
  const restricted = stats.truncated || stats.includedCount < stats.totalPages
  return `附上 ${stats.includedCount}/${stats.totalPages} 页${restricted ? '（受限）' : ''}`
}

/** Final chat status: actual attached pages (when reported) + citation location counts. */
export function formatAnswerStatus(
  answer: Pick<ChatAnswer, 'citations' | 'context' | 'contextChars' | 'mode'>,
): string {
  const contextText =
    answer.context === undefined
      ? `上下文 ${answer.contextChars} 字符`
      : formatContextUsage(answer.context)
  if (answer.mode === 'explain') return `讲解完成 · ${contextText}`
  return `回答完成 · ${contextText} · ${formatCitationCounts(answer.citations)}`
}

/** Status after `summary.generate`, appending the host notice when present. */
export function formatGeneratedSummaryStatus(
  stored: Pick<StoredSummary, 'markdown' | 'notice'>,
): string {
  const base = `摘要已生成并写入笔记（${stored.markdown.length} 字符）`
  const notice = stored.notice === undefined ? '' : collapseWhitespace(stored.notice)
  return notice.length > 0 ? `${base} · ${notice}` : base
}
