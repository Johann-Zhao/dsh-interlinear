/**
 * Pure selection reducer for the paper list.
 *
 * One paper is focused (it owns the detail pane); Ctrl/Shift clicks may add
 * more papers to `selectedIds` for the batch bar. Server focus outcomes are
 * applied here too so a selection that no longer matches never lingers.
 */

export interface LibrarySelection {
  focusedId?: string
  selectedIds: string[]
  anchorId?: string
}

export interface SelectionModifiers {
  /** Ctrl or Cmd: add/remove one paper from the multi-selection. */
  toggle?: boolean
  /** Shift: select the visible range from the anchor. */
  range?: boolean
}

export interface LibraryFocus {
  matched: boolean
  neighborId?: string
  reason?: 'filtered-out' | 'missing'
}

export interface LibraryFocusNotice {
  reason: 'filtered-out' | 'missing' | 'not-matching'
  message: string
  previousId?: string
  neighborId?: string
  /** Ids removed from the multi-selection because a complete result no longer contains them. */
  removedIds?: string[]
}

export interface FocusOutcome {
  selection: LibrarySelection
  notice?: LibraryFocusNotice
}

export function emptySelection(): LibrarySelection {
  return { selectedIds: [] }
}

export function singleSelection(id: string): LibrarySelection {
  return { focusedId: id, selectedIds: [id], anchorId: id }
}

export function createSelection(focusedId?: string): LibrarySelection {
  return focusedId === undefined ? emptySelection() : singleSelection(focusedId)
}

export function isMultiSelected(selection: Pick<LibrarySelection, 'selectedIds'>): boolean {
  return selection.selectedIds.length > 1
}

export interface SelectionScopeResult {
  selection: LibrarySelection
  /** Ids that were part of the multi-selection and are no longer selected. */
  clearedIds: string[]
  /** Quiet notice for the existing transient banner; absent when nothing changed. */
  notice?: string
}

/**
 * Reconcile a selection with a newly committed query scope.
 *
 * Keys must come from `selectionScopeKey` / `queryScopeKey`, which describe
 * membership only. An unchanged key (same criteria, or only draft/sort/order/
 * paging changed) returns the selection untouched, including selected papers
 * on pages that are not loaded. A changed key invalidates every multi-select
 * target: only the explicitly focused paper survives as a single selection,
 * and the caller is told to show a quiet notice. The focused paper is still
 * checked against the server's focus verdict afterwards, so a hidden focus is
 * moved or cleared with its own explanation.
 */
export function reconcileSelectionScope(
  selection: LibrarySelection,
  previousScopeKey: string,
  nextScopeKey: string,
): SelectionScopeResult {
  if (previousScopeKey === nextScopeKey) return { selection, clearedIds: [] }
  if (selection.selectedIds.length <= 1) return { selection, clearedIds: [] }
  const focusedId = selection.focusedId
  const clearedIds = selection.selectedIds.filter((id) => id !== focusedId)
  return {
    selection: focusedId === undefined ? emptySelection() : singleSelection(focusedId),
    clearedIds,
    notice:
      focusedId === undefined
        ? '筛选条件已更改，已清空之前的多选。'
        : '筛选条件已更改，已取消多选，仅保留当前论文。',
  }
}

/**
 * The exact papers a batch action may touch: a copy of the current explicit
 * selection. Never derive batch targets from the loaded items or a query page.
 */
export function batchSelectionIds(selection: Pick<LibrarySelection, 'selectedIds'>): string[] {
  return [...selection.selectedIds]
}

export interface SelectedPaperView {
  id: string
  title: string
  loaded: boolean
}

function readSelectionLabel(
  labels: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  id: string,
): string | undefined {
  if (labels instanceof Map) return labels.get(id)
  if (!Object.prototype.hasOwnProperty.call(labels, id)) return undefined
  return (labels as Readonly<Record<string, string>>)[id]
}

/**
 * D02: describe every explicitly selected paper in selection order, including
 * items from pages that are not currently loaded. Never reads the server or
 * treats an unloaded id as missing.
 */
export function describeSelectedPapers(
  selection: Pick<LibrarySelection, 'selectedIds'>,
  loadedItems: readonly { id: string; title: string }[],
  labels: ReadonlyMap<string, string> | Readonly<Record<string, string>> = {},
): SelectedPaperView[] {
  const loadedById = new Map(loadedItems.map((item) => [item.id, item]))
  return selection.selectedIds.map((id) => {
    const loaded = loadedById.get(id)
    if (loaded !== undefined) return { id, title: loaded.title, loaded: true }
    const cached = readSelectionLabel(labels, id)
    if (typeof cached === 'string' && cached.length > 0) {
      return { id, title: cached, loaded: false }
    }
    return { id, title: `未加载论文（${id}）`, loaded: false }
  })
}

function unique(values: readonly string[]): string[] {
  const out: string[] = []
  for (const value of values) {
    if (!out.includes(value)) out.push(value)
  }
  return out
}

/**
 * Apply a row click.
 * - plain click: focus + select only that row
 * - Ctrl/Cmd: toggle one row, keeping the existing anchor
 * - Shift: select a contiguous range from the anchor (Ctrl+Shift adds it)
 */
export function clickSelection(
  selection: LibrarySelection,
  id: string,
  orderedIds: readonly string[],
  modifiers: SelectionModifiers = {},
): LibrarySelection {
  const toggle = modifiers.toggle === true
  const range = modifiers.range === true
  const targetIndex = orderedIds.indexOf(id)
  if (targetIndex < 0) {
    if (toggle) return selection
    return singleSelection(id)
  }

  if (range) {
    const anchor =
      selection.anchorId !== undefined && orderedIds.includes(selection.anchorId)
        ? selection.anchorId
        : selection.focusedId !== undefined && orderedIds.includes(selection.focusedId)
          ? selection.focusedId
          : id
    const anchorIndex = orderedIds.indexOf(anchor)
    if (anchorIndex < 0) return singleSelection(id)
    const low = Math.min(anchorIndex, targetIndex)
    const high = Math.max(anchorIndex, targetIndex)
    const rangeIds = orderedIds.slice(low, high + 1)
    const base = toggle ? selection.selectedIds : []
    const selectedIds = unique([...base, ...rangeIds]).sort(
      (left, right) => orderedIds.indexOf(left) - orderedIds.indexOf(right),
    )
    return {
      focusedId: id,
      selectedIds,
      anchorId: anchor,
    }
  }

  if (toggle) {
    if (selection.selectedIds.includes(id)) {
      const remaining = selection.selectedIds.filter((item) => item !== id)
      if (remaining.length === 0) return emptySelection()
      const focusedId =
        selection.focusedId !== undefined &&
        selection.focusedId !== id &&
        remaining.includes(selection.focusedId)
          ? selection.focusedId
          : remaining[remaining.length - 1]
      if (focusedId === undefined) return emptySelection()
      const anchorId =
        selection.anchorId === undefined || selection.anchorId === id
          ? focusedId
          : selection.anchorId
      return { focusedId, selectedIds: remaining, anchorId }
    }
    return {
      focusedId: id,
      selectedIds: [...selection.selectedIds, id],
      anchorId: selection.anchorId ?? id,
    }
  }

  return singleSelection(id)
}

/**
 * Move the focused row with ArrowUp/ArrowDown. With `extend` (Shift) the range
 * from the anchor to the new row is added to the multi-selection.
 */
export function moveSelection(
  selection: LibrarySelection,
  orderedIds: readonly string[],
  direction: -1 | 1,
  extend = false,
): LibrarySelection {
  if (orderedIds.length === 0) return emptySelection()
  const currentIndex =
    selection.focusedId === undefined ? -1 : orderedIds.indexOf(selection.focusedId)
  let nextIndex: number
  if (currentIndex < 0) {
    nextIndex = direction < 0 ? orderedIds.length - 1 : 0
  } else {
    nextIndex = Math.min(orderedIds.length - 1, Math.max(0, currentIndex + direction))
  }
  const nextId = orderedIds[nextIndex]
  if (nextId === undefined) return emptySelection()
  if (!extend) return singleSelection(nextId)

  const anchorId =
    selection.anchorId !== undefined && orderedIds.includes(selection.anchorId)
      ? selection.anchorId
      : currentIndex >= 0
        ? (orderedIds[currentIndex] ?? nextId)
        : nextId
  const anchorIndex = orderedIds.indexOf(anchorId)
  if (anchorIndex < 0) return singleSelection(nextId)
  const low = Math.min(anchorIndex, nextIndex)
  const high = Math.max(anchorIndex, nextIndex)
  return {
    focusedId: nextId,
    selectedIds: unique([...selection.selectedIds, ...orderedIds.slice(low, high + 1)]),
    anchorId,
  }
}

/**
 * Apply the server's `focus` verdict for the previously focused paper.
 * `matched: false` always moves to `neighborId` when one was offered, even if
 * that paper is on a page that is not loaded yet; its detail can still load.
 */
export function applyFocusOutcome(
  selection: LibrarySelection,
  focus: LibraryFocus | undefined,
  _items?: readonly { id: string }[],
): FocusOutcome {
  if (focus === undefined || focus.matched) return { selection }
  const reason = focus.reason ?? 'filtered-out'
  const previousId = selection.focusedId
  const neighborId =
    typeof focus.neighborId === 'string' && focus.neighborId.length > 0
      ? focus.neighborId
      : undefined
  if (neighborId !== undefined) {
    return {
      selection: singleSelection(neighborId),
      notice: {
        reason,
        message:
          reason === 'missing'
            ? '选中的论文已不在当前论文库中，已改选相邻论文。'
            : '选中的论文已移出当前筛选，已改选相邻论文。',
        ...(previousId === undefined ? {} : { previousId }),
        neighborId,
      },
    }
  }
  return {
    selection: emptySelection(),
    notice: {
      reason,
      message:
        reason === 'missing'
          ? '选中的论文已不在当前论文库中，当前没有可改选的论文。'
          : '选中的论文已移出当前筛选，当前没有可改选的论文。',
      ...(previousId === undefined ? {} : { previousId }),
    },
  }
}

export interface SelectionPruneResult {
  selection: LibrarySelection
  notice?: LibraryFocusNotice
}

/**
 * Drop selected ids that the server has proven no longer belong to the
 * current result set. `complete` may be true only when `matchedIds` enumerates
 * every match (for example the first page has no next cursor). A partially
 * loaded page is never proof of absence, so it never removes a cross-page
 * selection. A missing focused paper is handled by {@link applyFocusOutcome}
 * before this runs; if it still disappears here, focus falls back to a
 * remaining selected paper and the removal is explained.
 */
export function pruneSelectionToMatching(
  selection: LibrarySelection,
  matchedIds: readonly string[],
  complete: boolean,
): SelectionPruneResult {
  if (!complete || selection.selectedIds.length === 0) return { selection }
  const matched = new Set(matchedIds)
  const removedIds = selection.selectedIds.filter((id) => !matched.has(id))
  if (removedIds.length === 0) return { selection }
  const remaining = selection.selectedIds.filter((id) => matched.has(id))
  const notice: LibraryFocusNotice = {
    reason: 'not-matching',
    message: `已将 ${removedIds.length} 篇不再属于当前筛选结果的论文移出选择。`,
    removedIds,
  }
  if (remaining.length === 0) return { selection: emptySelection(), notice }
  const lastRemaining = remaining[remaining.length - 1]
  if (lastRemaining === undefined) return { selection: emptySelection(), notice }
  const focusedId =
    selection.focusedId !== undefined && remaining.includes(selection.focusedId)
      ? selection.focusedId
      : lastRemaining
  const anchorId =
    selection.anchorId !== undefined && remaining.includes(selection.anchorId)
      ? selection.anchorId
      : focusedId
  return { selection: { focusedId, selectedIds: remaining, anchorId }, notice }
}

/**
 * Default focus for a fresh query with no explicit selection: remember the
 * last viewed paper when the server confirms it still matches, else the first
 * returned row.
 */
export function resolveInitialFocus(
  lastViewedId: string | undefined,
  items: readonly { id: string }[],
  focus?: LibraryFocus,
): string | undefined {
  if (lastViewedId !== undefined && lastViewedId.length > 0) {
    if (focus !== undefined) {
      if (focus.matched) return lastViewedId
    } else if (items.some((item) => item.id === lastViewedId)) {
      return lastViewedId
    }
  }
  return items[0]?.id
}

/** Focus a paper picked from "同课题论文" without requiring it to be on this page. */
export function focusPaperFromDetail(selection: LibrarySelection, id: string): LibrarySelection {
  if (id.length === 0) return selection
  return singleSelection(id)
}
