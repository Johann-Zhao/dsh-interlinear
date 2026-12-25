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
import { appendUniquePapers } from './query.js'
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

/** Server-side maximum for one `library.query` page. */
export const WORKSPACE_QUERY_MAX_LIMIT = 200

export interface LoadedRangeFetchPlan {
  /** Number of already visible rows the fresh snapshot must cover. */
  targetItems: number
  /** Limit for the first request: one request covers up to one server page. */
  firstLimit: number
}

/**
 * Plan a fresh snapshot that covers the currently loaded rows. The first
 * request asks for exactly the loaded count when the server allows it, so a
 * revalidation of a 100-row list (two normal pages) still needs one request.
 */
export function planLoadedRangeFetch(loadedCount: number): LoadedRangeFetchPlan {
  const targetItems = Math.max(1, Math.trunc(loadedCount))
  return {
    targetItems,
    firstLimit: Math.min(WORKSPACE_QUERY_MAX_LIMIT, targetItems),
  }
}

/** Limit for the next cursor page while collecting `targetItems` rows. */
export function nextLoadedRangeLimit(targetItems: number, fetchedItems: number): number {
  return Math.min(WORKSPACE_QUERY_MAX_LIMIT, Math.max(1, targetItems - fetchedItems))
}

export interface LoadedRangePageRequest {
  limit: number
  cursor?: string
}

export interface LoadedRangeSnapshot {
  items: WorkspacePaper[]
  firstPage: WorkspacePageResult
  lastResult: WorkspacePageResult
  /** Cursor after `items` in this fresh snapshot (undefined at the end). */
  cursor: string | undefined
}

/**
 * Collect a fresh snapshot covering at least `loadedCount` rows. `loadPage`
 * owns transport, focus hints and cancellation; returning undefined aborts
 * the whole collection so callers keep their cached range, selection, draft
 * and cursor instead of applying a partial mix of old and new snapshots.
 */
export async function collectLoadedRangeSnapshot(
  loadedCount: number,
  loadPage: (request: LoadedRangePageRequest) => Promise<WorkspacePageResult | undefined>,
): Promise<LoadedRangeSnapshot | undefined> {
  const plan = planLoadedRangeFetch(loadedCount)
  const firstPage = await loadPage({ limit: plan.firstLimit })
  if (firstPage === undefined) return undefined
  let items: WorkspacePaper[] = [...firstPage.items]
  let lastResult = firstPage
  let cursor = firstPage.nextCursor ?? undefined
  let guard = 0
  while (cursor !== undefined && items.length < plan.targetItems && guard < 100) {
    guard += 1
    const page = await loadPage({
      cursor,
      limit: nextLoadedRangeLimit(plan.targetItems, items.length),
    })
    if (page === undefined) return undefined
    items = appendUniquePapers(items, page.items)
    lastResult = page
    cursor = page.nextCursor ?? undefined
  }
  return { items, firstPage, lastResult, cursor }
}

type WorkspacePageEnvelope = Pick<
  WorkspacePageResult,
  'totalMatched' | 'totalAll' | 'facets' | 'projects' | 'issues'
>

export function sameWorkspacePageEnvelope(
  left: WorkspacePageEnvelope,
  right: WorkspacePageEnvelope,
): boolean {
  return (
    left.totalMatched === right.totalMatched &&
    left.totalAll === right.totalAll &&
    sameJsonValue(left.facets, right.facets) &&
    sameJsonValue(left.projects, right.projects) &&
    sameJsonValue(left.issues, right.issues)
  )
}

/**
 * True only when the fresh snapshot has the exact loaded rows in the same
 * order plus the same counts, facets, projects and issues. Cursor tokens,
 * snapshot ids and `vault.checkedAt` are intentionally ignored.
 */
export function sameLoadedRange(
  cachedItems: readonly WorkspacePaper[],
  cachedResult: WorkspacePageEnvelope | null | undefined,
  freshItems: readonly WorkspacePaper[],
  fresh: WorkspacePageResult,
): boolean {
  if (cachedResult === null || cachedResult === undefined) return false
  if (cachedItems.length !== freshItems.length) return false
  return sameJsonValue(cachedItems, freshItems) && sameWorkspacePageEnvelope(cachedResult, fresh)
}

export interface LoadedRangeApplication {
  items: WorkspacePaper[]
  firstPage: WorkspacePageResult
  result: WorkspacePageResult
  cursor: string | undefined
  selection: LibrarySelection
  notice?: LibraryFocusNotice
  selectionChanged: boolean
  focusedChanged: boolean
}

/**
 * Apply a collected fresh range to the visible session model. The returned
 * cursor/items always belong to the same fresh snapshot, so paging can
 * continue without the old cursor. Selection is reconciled with the same
 * rules as a normal refresh; callers keep drafts/detail (unless focus left).
 */
export function applyLoadedRangeResult(
  current: { selection: LibrarySelection },
  snapshot: LoadedRangeSnapshot,
): LoadedRangeApplication {
  const reconciled = reconcileRevalidatedSelection(
    current.selection,
    snapshot.firstPage.focus,
    snapshot.items,
    snapshot.cursor === undefined,
  )
  return {
    items: snapshot.items,
    firstPage: snapshot.firstPage,
    result: snapshot.lastResult,
    cursor: snapshot.cursor,
    selection: reconciled.selection,
    ...(reconciled.notice === undefined ? {} : { notice: reconciled.notice }),
    selectionChanged: reconciled.selectionChanged,
    focusedChanged: reconciled.focusedChanged,
  }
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
