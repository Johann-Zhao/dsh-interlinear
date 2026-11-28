import type { HighlightEntry } from '../shared/vault.js'

/** Selection as seen by the reader when the floating toolbar opens. */
export interface HighlightSelection {
  page: number
  text: string
  start?: number
  end?: number
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function tokenSet(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length >= 2),
  )
}

/**
 * Confidence that a selection refers to an existing highlight, 0..1.
 *
 * - Offset overlap (the saved `span` anchor) is authoritative.
 * - Token overlap is the fallback for quote-only highlights and for range
 *   drift, so re-selecting a sentence with slightly different boundaries still
 *   toggles the highlight instead of creating a duplicate.
 */
export function scoreHighlightMatch(
  highlight: Pick<HighlightEntry, 'page' | 'quote' | 'start' | 'end'>,
  selection: HighlightSelection,
): number {
  if (highlight.page !== selection.page) return 0
  let offsetScore = 0
  if (
    highlight.start !== undefined &&
    highlight.end !== undefined &&
    selection.start !== undefined &&
    selection.end !== undefined &&
    highlight.end > highlight.start
  ) {
    const overlap =
      Math.min(selection.end, highlight.end) - Math.max(selection.start, highlight.start)
    if (overlap > 0) {
      const highlightLength = Math.max(1, highlight.end - highlight.start)
      const selectionLength = Math.max(1, selection.end - selection.start)
      offsetScore = Math.max(overlap / highlightLength, overlap / selectionLength)
    }
  }
  const highlightTokens = tokenSet(highlight.quote)
  const selectionTokens = tokenSet(selection.text)
  let shared = 0
  for (const token of selectionTokens) if (highlightTokens.has(token)) shared += 1
  const smaller = Math.min(selectionTokens.size, highlightTokens.size)
  const tokenScore = smaller === 0 ? 0 : shared / smaller
  const exact = normalize(highlight.quote) === normalize(selection.text) ? 1 : 0
  return Math.max(offsetScore, tokenScore, exact)
}

/** The highlight this selection should toggle off, if any. */
export function findMatchingHighlight(
  highlights: readonly HighlightEntry[],
  selection: HighlightSelection,
): HighlightEntry | undefined {
  let best: { highlight: HighlightEntry; score: number } | undefined
  for (const highlight of highlights) {
    const score = scoreHighlightMatch(highlight, selection)
    if (score < 0.6) continue
    if (best === undefined || score > best.score) best = { highlight, score }
  }
  return best?.highlight
}
