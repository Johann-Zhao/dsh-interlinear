/**
 * Full-text search over the preheated paper context (FR-READ-04).
 *
 * Search runs on the cached per-page text, so it is instant and covers every
 * page without re-parsing the PDF. The client jumps to a result page and paints
 * the query with the existing highlight machinery.
 */
import type { PaperContext, SearchHit } from '../../shared/vault.js'

/** Cap the number of results returned to the UI. */
export const MAX_SEARCH_HITS = 100

export function searchContext(context: PaperContext, query: string): SearchHit[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return []
  const hits: SearchHit[] = []
  for (const page of context.pages) {
    const text = page.text
    const lower = text.toLowerCase()
    let index = lower.indexOf(needle)
    if (index < 0) continue
    let count = 0
    const firstIndex = index
    while (index >= 0) {
      count += 1
      index = lower.indexOf(needle, index + needle.length)
    }
    const start = Math.max(0, firstIndex - 60)
    const end = Math.min(text.length, firstIndex + query.trim().length + 60)
    hits.push({
      page: page.page,
      count,
      snippet: text.slice(start, end).replace(/\s+/g, ' ').trim(),
    })
    if (hits.length >= MAX_SEARCH_HITS) break
  }
  return hits
}
