/**
 * R04/A03 reader navigation generations.
 *
 * Search navigation (`paper.search` → render → orange paint) and temporary
 * citation jumps both await asynchronous work. Each user action gets a fresh
 * generation; work whose generation is no longer current must not paint,
 * change status, or replace the other mode's highlight. Kept pure so the
 * precedence rules can be unit tested without a DOM.
 */
export interface SearchNavigationState {
  /** Latest user search action (new search, next/previous, clear) or invalidation. */
  search: number
  /** Latest citation jump / return / invalidation. */
  citation: number
}

export function createSearchNavigationState(): SearchNavigationState {
  return { search: 0, citation: 0 }
}

/** A new paper session (open/back/close/rotate) invalidates every pending jump. */
export function resetSearchNavigation(state: SearchNavigationState): void {
  state.search += 1
  state.citation += 1
}

/**
 * Begin a user-intent search action: a new query, previous/next match, or
 * clear. It cancels pending citation jumps and older search navigations and
 * returns the only search generation allowed to paint/settle.
 */
export function beginUserSearch(state: SearchNavigationState): number {
  state.search += 1
  state.citation += 1
  return state.search
}

/**
 * Begin (or retarget) a citation jump. It cancels any pending search
 * navigation and any previous citation jump, returning the citation
 * generation that may still scroll/paint/status-update.
 */
export function beginCitation(state: SearchNavigationState): number {
  state.search += 1
  state.citation += 1
  return state.citation
}

/** Leave citation mode without starting search; cancels pending citation work only. */
export function beginCitationReturn(state: SearchNavigationState): number {
  state.citation += 1
  return state.citation
}

export function searchGenerationCurrent(state: SearchNavigationState, generation: number): boolean {
  return generation === state.search
}

export function citationGenerationCurrent(
  state: SearchNavigationState,
  generation: number,
): boolean {
  return generation === state.citation
}

/**
 * Which orange mark a rendered page should show right now. A citation mark is
 * temporary and only applies to its own page; everywhere else the selected
 * user search match wins. (Both are absent on unrelated pages.)
 */
export interface PaintHighlightSelection {
  citationMark?: { page: number; query: string; ordinal: number }
  searchQuery: string
  searchMatches: ReadonlyArray<{ page: number; ordinal: number }>
  searchIndex: number
}

export type PageHighlight =
  | { kind: 'citation'; query: string; ordinal: number }
  | { kind: 'search'; query: string; ordinal: number }
  | { kind: 'none' }

export function highlightForPage(
  state: PaintHighlightSelection,
  pageNumber: number,
): PageHighlight {
  const citation = state.citationMark
  if (citation !== undefined && citation.page === pageNumber) {
    return { kind: 'citation', query: citation.query, ordinal: citation.ordinal }
  }
  const query = state.searchQuery.trim()
  const match = state.searchMatches[state.searchIndex]
  if (query.length > 0 && match !== undefined && match.page === pageNumber) {
    return { kind: 'search', query, ordinal: match.ordinal }
  }
  return { kind: 'none' }
}
