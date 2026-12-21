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
  reason: 'filtered-out' | 'missing'
  message: string
  previousId?: string
  neighborId?: string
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
