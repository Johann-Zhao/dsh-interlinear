import type { HighlightEntry } from '../shared/vault.js'

/** Selection as seen by the reader when the floating toolbar opens. */
export interface HighlightSelection {
  page: number
  text: string
  start?: number
  end?: number
}

/** Chinese selection inside one rendered translation block. */
export interface ZhHighlightSelection {
  page: number
  blockId: string
  quote: string
  start?: number
  end?: number
}

/**
 * Minimum score for treating a selection as the SAME highlight and offering
 * "取消高亮".
 *
 * The score is deliberately NOT a similarity: it answers one safety question —
 * "is this selection the same range (or an equivalent quote), so deleting the
 * whole existing entry is what the user means?". The UI must show the cancel
 * action only when `findMatchingHighlight` returns an entry. A word, phrase,
 * proper subset or partial overlap inside an existing highlight is a NEW
 * highlight; the host keeps it as a separate entry by start/end.
 */
export const HIGHLIGHT_TOGGLE_THRESHOLD = 0.9

interface Span {
  start: number
  end: number
}

/** A usable text-layer span: finite, non-negative and non-empty. */
function asSpan(start: number | undefined, end: number | undefined): Span | undefined {
  if (start === undefined || end === undefined) return undefined
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined
  if (start < 0 || end <= start) return undefined
  return { start, end }
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

/**
 * Canonical form for exact equivalence (case, full-width forms, punctuation
 * and spacing variants only):
 *
 * - Latin words stay separated: "ab c" is not "a bc".
 * - Hyphen/comma/slash inside Latin text become spaces, so
 *   "cloud-edge test-time adaptation" equals "cloud edge test time adaptation".
 * - Punctuation and spacing touching CJK text are dropped, so a Chinese
 *   sentence survives a different comma or line-break style.
 * - Symbols such as "+" and "#" are kept because they change the meaning of
 *   technical tokens ("C++" is not "C").
 */
function canonicalText(value: string): string {
  return normalize(value)
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim()
    .replace(/\s+(?=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])/gu, '')
    .replace(/(?<=[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff])\s+/gu, '')
}

/**
 * Lowercased word/CJK-run occurrences. Separators are whitespace, punctuation
 * and most symbols; "+" and "#" stay inside tokens. Single-character words are
 * kept ("a new method" has three tokens, not two), so dropping an article can
 * never masquerade as an equal token set. CJK text without separators is one
 * token, therefore a Chinese substring is not a token subset of its sentence.
 */
function tokenCounts(value: string): Map<string, number> {
  const counts = new Map<string, number>()
  const tokens = normalize(value)
    .replace(/[^a-z0-9+#\u4e00-\u9fff]+/g, ' ')
    .split(/\s+/)
    .filter((word) => /[a-z0-9\u4e00-\u9fff]/.test(word))
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
  return counts
}

function totalCount(counts: ReadonlyMap<string, number>): number {
  let total = 0
  for (const count of counts.values()) total += count
  return total
}

/**
 * Text fallback, used only when at least one side has no comparable offsets
 * (legacy quote-only highlight, or a translation/Chinese selection).
 *
 * 1. Canonical exact equivalence scores 1.
 * 2. Otherwise the score is the multiset Jaccard index
 *    `shared token occurrences / union token occurrences`; a toggle needs
 *    >= 0.9.
 * 3. A proper sub-multiset or super-multiset scores 0 even if raw Jaccard
 *    reaches 0.9 on a long sentence (e.g. 9 of 10 words): that is a subset /
 *    superset selection, not the same selection.
 */
function scoreText(highlightQuote: string, selectionText: string): number {
  const highlightCanonical = canonicalText(highlightQuote)
  const selectionCanonical = canonicalText(selectionText)
  if (highlightCanonical === '' || selectionCanonical === '') return 0
  // Text made only of preserved symbols ("++", "##") has no highlightable
  // content; identical punctuation is not an equivalent selection.
  if (!/[\p{L}\p{N}]/u.test(highlightCanonical) || !/[\p{L}\p{N}]/u.test(selectionCanonical)) {
    return 0
  }
  if (highlightCanonical === selectionCanonical) return 1

  const highlightTokens = tokenCounts(highlightQuote)
  const selectionTokens = tokenCounts(selectionText)
  let shared = 0
  for (const [token, count] of selectionTokens) {
    shared += Math.min(count, highlightTokens.get(token) ?? 0)
  }
  const highlightTotal = totalCount(highlightTokens)
  const selectionTotal = totalCount(selectionTokens)
  if (highlightTotal === 0 || selectionTotal === 0) return 0

  const highlightsAreSubset = shared === highlightTotal && highlightTotal < selectionTotal
  const selectionIsSubset = shared === selectionTotal && selectionTotal < highlightTotal
  if (highlightsAreSubset || selectionIsSubset) return 0

  const union = highlightTotal + selectionTotal - shared
  return shared / union
}

/**
 * Score 0..1 for "this selection is the same highlight as `highlight` and may
 * safely toggle it off". It is a safety decision, not a similarity score.
 *
 * - Different page → 0.
 * - Both sides carry numeric offsets → offsets are authoritative. The score is
 *   the bidirectional coverage `min(overlap / |highlight|, overlap / |selection|)`;
 *   the toggle threshold 0.9 therefore requires BOTH ranges to be at least
 *   90 % covered by their intersection. A contained word, contained phrase,
 *   shorter/longer subset or edge-only overlap leaves one direction far below
 *   0.9. If the spans barely overlap the score is low even when the quote text
 *   is identical: tokens are never consulted, so selecting the second
 *   occurrence of a repeated sentence cannot delete a highlight on the first.
 * - At least one side lacks a complete numeric offset pair → text fallback
 *   (canonical equivalence / multiset token Jaccard). Missing offsets are never
 *   invented from character ratios here.
 * - Offsets that are present but malformed (NaN, negative, empty or reversed)
 *   score 0; they never fall through to text matching.
 */
export function scoreHighlightMatch(
  highlight: Pick<HighlightEntry, 'page' | 'quote' | 'start' | 'end'>,
  selection: HighlightSelection,
): number {
  if (highlight.page !== selection.page) return 0

  const highlightHasOffsets = highlight.start !== undefined && highlight.end !== undefined
  const selectionHasOffsets = selection.start !== undefined && selection.end !== undefined
  const highlightSpan = asSpan(highlight.start, highlight.end)
  const selectionSpan = asSpan(selection.start, selection.end)
  if (
    (highlightHasOffsets && highlightSpan === undefined) ||
    (selectionHasOffsets && selectionSpan === undefined)
  ) {
    return 0
  }

  if (highlightSpan !== undefined && selectionSpan !== undefined) {
    const overlap =
      Math.min(highlightSpan.end, selectionSpan.end) -
      Math.max(highlightSpan.start, selectionSpan.start)
    if (overlap <= 0) return 0
    const highlightLength = highlightSpan.end - highlightSpan.start
    const selectionLength = selectionSpan.end - selectionSpan.start
    return Math.min(overlap / highlightLength, overlap / selectionLength)
  }

  return scoreText(highlight.quote, selection.text)
}

/**
 * The existing highlight this selection may safely toggle off, if any.
 *
 * Only the highest score at or above {@link HIGHLIGHT_TOGGLE_THRESHOLD} wins;
 * ties keep the earlier entry in the list. `undefined` means the toolbar must
 * offer the ordinary "高亮" action: a word or phrase inside an existing
 * highlight becomes a new nested/overlapping entry (distinct start/end), never
 * a deletion of the whole sentence. Only a returned entry may show
 * "取消高亮".
 */
export function findMatchingHighlight(
  highlights: readonly HighlightEntry[],
  selection: HighlightSelection,
): HighlightEntry | undefined {
  let best: { highlight: HighlightEntry; score: number } | undefined
  for (const highlight of highlights) {
    const score = scoreHighlightMatch(highlight, selection)
    if (score < HIGHLIGHT_TOGGLE_THRESHOLD) continue
    if (best === undefined || score > best.score) best = { highlight, score }
  }
  return best?.highlight
}

/**
 * Safety score for toggling an existing Chinese selection. Unlike the PDF
 * layer, offsets live in the rendered translation block and only make sense
 * together with its block id. A different sentence in the same block is a new
 * highlight; repeated identical phrases are disambiguated by stored offsets.
 * Legacy entries without offsets fall back to exact canonical Chinese text.
 */
export function scoreZhHighlightMatch(
  highlight: Pick<HighlightEntry, 'page' | 'zhQuote' | 'zhBlockId' | 'zhStart' | 'zhEnd'>,
  selection: ZhHighlightSelection,
): number {
  if (highlight.page !== selection.page || highlight.zhBlockId !== selection.blockId) return 0
  const highlightQuote = highlight.zhQuote ?? ''
  if (highlightQuote.trim() === '' || selection.quote.trim() === '') return 0
  const highlightHasOffsets = highlight.zhStart !== undefined && highlight.zhEnd !== undefined
  const selectionHasOffsets = selection.start !== undefined && selection.end !== undefined
  const highlightSpan = asSpan(highlight.zhStart, highlight.zhEnd)
  const selectionSpan = asSpan(selection.start, selection.end)
  if (
    (highlightHasOffsets && highlightSpan === undefined) ||
    (selectionHasOffsets && selectionSpan === undefined)
  ) {
    return 0
  }
  if (highlightSpan !== undefined && selectionSpan !== undefined) {
    const overlap =
      Math.min(highlightSpan.end, selectionSpan.end) -
      Math.max(highlightSpan.start, selectionSpan.start)
    if (overlap <= 0) return 0
    const highlightLength = highlightSpan.end - highlightSpan.start
    const selectionLength = selectionSpan.end - selectionSpan.start
    return Math.min(overlap / highlightLength, overlap / selectionLength)
  }
  return scoreText(highlightQuote, selection.quote)
}

/** Existing Chinese highlight whose selection may be toggled off. */
export function findMatchingZhHighlight(
  highlights: readonly HighlightEntry[],
  selection: ZhHighlightSelection,
): HighlightEntry | undefined {
  let best: { highlight: HighlightEntry; score: number } | undefined
  for (const highlight of highlights) {
    const score = scoreZhHighlightMatch(highlight, selection)
    if (score < HIGHLIGHT_TOGGLE_THRESHOLD) continue
    if (best === undefined || score > best.score) best = { highlight, score }
  }
  return best?.highlight
}
