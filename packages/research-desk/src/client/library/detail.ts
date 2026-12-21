/** Pure helpers for detail-pane content and list empty-state classification. */
import type { HighlightEntry } from '../../shared/vault.js'
import type { WorkspacePageResult } from '../../shared/workspace.js'

export type ListViewState =
  | 'no-connection'
  | 'loading'
  | 'error'
  | 'empty-library'
  | 'filter-empty'
  | 'no-results'
  | 'ready'

export interface ListViewInput {
  hasConnection: boolean
  result: WorkspacePageResult | null
  loading: boolean
  error: string | null
  hasFilters: boolean
}

/**
 * Distinct causes for "nothing to show": no service yet, loading, a failed
 * first request, a genuinely empty library, or filters that matched nothing.
 * Keeping them separate stops an outage from looking like an empty vault.
 */
export function classifyListView(input: ListViewInput): ListViewState {
  if (!input.hasConnection) return 'no-connection'
  if (input.result === null) {
    if (input.loading) return 'loading'
    return 'error'
  }
  if (input.result.items.length > 0) return 'ready'
  if (input.result.totalAll === 0) return 'empty-library'
  if (input.hasFilters) return 'filter-empty'
  return 'no-results'
}

/** Highlights in ascending page order; equal pages keep their stored order. */
export function sortHighlightsByPage(highlights: readonly HighlightEntry[]): HighlightEntry[] {
  return highlights
    .map((highlight, index) => ({ highlight, index }))
    .sort((left, right) => {
      const a = Number.isFinite(left.highlight.page)
        ? Math.trunc(left.highlight.page)
        : Number.MAX_SAFE_INTEGER
      const b = Number.isFinite(right.highlight.page)
        ? Math.trunc(right.highlight.page)
        : Number.MAX_SAFE_INTEGER
      return a === b ? left.index - right.index : a - b
    })
    .map((entry) => entry.highlight)
}

/** The most recently appended highlight is stored last in the note's section. */
export function latestHighlight(highlights: readonly HighlightEntry[]): HighlightEntry | undefined {
  return highlights.length > 0 ? highlights[highlights.length - 1] : undefined
}
