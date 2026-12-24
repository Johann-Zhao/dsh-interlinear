/**
 * Pure helpers for silently revalidating the cached library list when the
 * workspace remounts (returning from the reader). The visible state stays as
 * cached until a difference is proven; this module never performs I/O.
 */
import type {
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../shared/workspace.js'
import {
  applyFocusOutcome,
  type LibraryFocus,
  type LibraryFocusNotice,
  type LibrarySelection,
  pruneSelectionToMatching,
} from './selection.js'

type JsonLike = unknown

/** Structural equality that ignores object key order and undefined-valued keys. */
export function sameJsonValue(left: JsonLike, right: JsonLike): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => sameJsonValue(item, right[index]))
  }
  if (left !== null && right !== null && typeof left === 'object' && typeof right === 'object') {
    const leftRecord = left as Record<string, unknown>
    const rightRecord = right as Record<string, unknown>
    const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined)
    const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined)
    if (leftKeys.length !== rightKeys.length) return false
    return leftKeys.every(
      (key) => Object.hasOwn(rightRecord, key) && sameJsonValue(leftRecord[key], rightRecord[key]),
    )
  }
  return false
}

/** Visible content and paging shape of a first page, ignoring fresh snapshot/cursor ids. */
export function sameCachedFirstPage(
  cached: WorkspacePageResult,
  fresh: WorkspacePageResult,
): boolean {
  return (
    sameJsonValue(cached.items, fresh.items) &&
    cached.totalMatched === fresh.totalMatched &&
    cached.totalAll === fresh.totalAll &&
    sameJsonValue(cached.facets, fresh.facets) &&
    sameJsonValue(cached.projects, fresh.projects) &&
    sameJsonValue(cached.issues, fresh.issues) &&
    (cached.nextCursor === null) === (fresh.nextCursor === null)
  )
}

export function sameWorkspaceDetail(left: WorkspaceDetail, right: WorkspaceDetail): boolean {
  return sameJsonValue(left, right)
}

export interface CachedListSnapshot {
  /** First page response captured when the list was first loaded (undefined when unknown). */
  firstPage: WorkspacePageResult | null | undefined
  /** All accumulated pages, starting with `firstPage.items`. */
  items: readonly WorkspacePaper[]
  /** Cursor for the page after the last accumulated page. */
  nextCursor: string | undefined
}

export type CachedRevalidationPlan =
  | { kind: 'unchanged'; hasExtraPages: boolean }
  | {
      kind: 'refresh'
      /** Unique items to gather before swapping the list, never fewer than already loaded. */
      targetItems: number
      hasExtraPages: boolean
    }

/**
 * Compare a fresh first page with the cached one. When identical, the cached
 * multi-page list, scroll offset, selection and drafts stay untouched. When it
 * differs, the caller must refetch enough pages to cover everything already
 * loaded instead of truncating the visible list to one page.
 */
export function planCachedRevalidation(
  cached: CachedListSnapshot,
  fresh: WorkspacePageResult,
): CachedRevalidationPlan {
  const firstPage = cached.firstPage ?? null
  const hasExtraPages = firstPage !== null && cached.items.length > firstPage.items.length
  if (firstPage !== null && sameCachedFirstPage(firstPage, fresh)) {
    return { kind: 'unchanged', hasExtraPages }
  }
  return {
    kind: 'refresh',
    targetItems: Math.max(cached.items.length, fresh.items.length),
    hasExtraPages,
  }
}

export interface RevalidatedSelection {
  selection: LibrarySelection
  notice?: LibraryFocusNotice
  selectionChanged: boolean
  focusedChanged: boolean
}

/**
 * Reconcile the existing selection with a refreshed list using the same rules
 * as a normal reload: keep matching/present entries, move focus only on the
 * server's focus verdict, and prune only when the refreshed snapshot is
 * complete (no next cursor).
 */
export function reconcileRevalidatedSelection(
  previous: LibrarySelection,
  focus: LibraryFocus | undefined,
  items: readonly WorkspacePaper[],
  complete: boolean,
): RevalidatedSelection {
  let selection = previous
  let notice: LibraryFocusNotice | null = null
  if (previous.focusedId !== undefined) {
    const outcome = applyFocusOutcome(previous, focus, items)
    selection = outcome.selection
    notice = outcome.notice ?? null
  }
  if (complete) {
    const pruned = pruneSelectionToMatching(
      selection,
      items.map((paper) => paper.id),
      true,
    )
    if (pruned.notice !== undefined) {
      selection = pruned.selection
      notice =
        notice === null
          ? pruned.notice
          : { ...notice, message: `${notice.message}${pruned.notice.message}` }
    }
  }
  return {
    selection,
    ...(notice === null ? {} : { notice }),
    selectionChanged:
      selection.focusedId !== previous.focusedId ||
      selection.selectedIds.length !== previous.selectedIds.length ||
      selection.selectedIds.some((id, index) => id !== previous.selectedIds[index]),
    focusedChanged: selection.focusedId !== previous.focusedId,
  }
}
