import type { PlacementBounds } from './popover-placement.js'

export interface ReaderMenuSize {
  width: number
  height: number
}

export interface ReaderMenuPlacement {
  left: number
  top: number
}

const MENU_MARGIN = 8
const MENU_GAP = 4

/**
 * R06: keep the reader notes/summary dropdown fully inside the viewport.
 * The menu prefers right-aligning to its trigger (the historical look) but
 * clamps to the left/right edges. At narrow widths (e.g. 840 px) the topbar
 * wraps and right-aligning to a left-row trigger would push the menu 40 px
 * off-screen; clamping makes it open just inside the left edge instead.
 */
export function placeReaderMenu(
  trigger: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  size: ReaderMenuSize,
  viewport: { width: number; height: number },
  options?: { belowTop?: number },
): ReaderMenuPlacement {
  const maxLeft = Math.max(MENU_MARGIN, viewport.width - MENU_MARGIN - size.width)
  const left = Math.min(Math.max(trigger.right - size.width, MENU_MARGIN), maxLeft)
  // Open below the whole sticky bar (not across its bottom edge) when a bar
  // floor is supplied; still prefer the trigger when no bar is measured yet.
  const below = Math.max(trigger.bottom + MENU_GAP, options?.belowTop ?? 0)
  const above = trigger.top - MENU_GAP - size.height
  const maxTop = Math.max(MENU_MARGIN, viewport.height - MENU_MARGIN - size.height)
  const top =
    below + size.height <= viewport.height - MENU_MARGIN
      ? below
      : Math.min(Math.max(above, MENU_MARGIN), maxTop)
  return { left, top: Math.min(Math.max(top, MENU_MARGIN), maxTop) }
}

/**
 * R06: a fixed selection toolbar/translation card may only stay open while its
 * anchoring selection is actually inside the visible reading region (below the
 * sticky bar, above the viewport bottom, not behind overlay docks).
 */
export function selectionAnchorVisible(
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> | undefined,
  bounds: PlacementBounds,
): rect is Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'> {
  if (rect === undefined) return false
  if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return false
  return (
    rect.bottom > bounds.top + 2 &&
    rect.top < bounds.bottom - 2 &&
    rect.right > bounds.left + 2 &&
    rect.left < bounds.right - 2
  )
}

/** Clamp a fixed toolbar placement fully into the live bounds. */
export function clampToolbarWithinBounds(
  place: { left: number; top: number },
  size: ReaderMenuSize,
  bounds: PlacementBounds,
): { left: number; top: number } {
  const maxLeft = Math.max(bounds.left, bounds.right - size.width)
  const maxTop = Math.max(bounds.top, bounds.bottom - size.height)
  return {
    left: Math.min(Math.max(place.left, bounds.left), maxLeft),
    top: Math.min(Math.max(place.top, bounds.top), maxTop),
  }
}
