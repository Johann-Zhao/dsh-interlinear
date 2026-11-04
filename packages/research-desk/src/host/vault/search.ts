/**
 * Full-text search over the preheated paper context (FR-READ-04).
 *
 * Search runs on the cached per-page text, so it is instant and covers every
 * page without re-parsing the PDF. Each page reports its occurrences (ordinal +
 * snippet) so the client can step through them one by one and paint only the
 * current match.
 */
import type { PaperContext, SearchHit, SearchOccurrence } from '../../shared/vault.js'

/** Cap the number of pages returned to the UI. */
export const MAX_SEARCH_HITS = 100
/** Cap occurrences reported per page (a page rarely needs more). */
export const MAX_OCCURRENCES_PER_PAGE = 50

function snippetAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 60)
  const end = Math.min(text.length, index + length + 60)
  return text.slice(start, end).replace(/\s+/g, ' ').trim()
}

export function searchContext(context: PaperContext, query: string): SearchHit[] {
  const trimmed = query.trim()
  const needle = trimmed.toLowerCase()
  if (needle.length === 0) return []
  const hits: SearchHit[] = []
  for (const page of context.pages) {
    const text = page.text
    const lower = text.toLowerCase()
    let index = lower.indexOf(needle)
    if (index < 0) continue
    const occurrences: SearchOccurrence[] = []
    while (index >= 0 && occurrences.length < MAX_OCCURRENCES_PER_PAGE) {
      occurrences.push({
        ordinal: occurrences.length,
        snippet: snippetAround(text, index, needle.length),
      })
      index = lower.indexOf(needle, index + needle.length)
    }
    hits.push({
      page: page.page,
      count: occurrences.length,
      snippet: occurrences[0]?.snippet ?? '',
      occurrences,
    })
    if (hits.length >= MAX_SEARCH_HITS) break
  }
  return hits
}
