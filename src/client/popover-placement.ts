export interface PlacementBounds {
  left: number
  right: number
  top: number
  bottom: number
}

export interface ToolbarPlacement {
  left: number
  top: number
}

export interface PopoverPlacement {
  x: number
  y: number
  width: number
  maxHeight: number
}

/** Keep the selection toolbar inside the real reader viewport, flipping above when needed. */
export function placeSelectionToolbar(
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  bounds: PlacementBounds,
  width = 224,
  height = 44,
): ToolbarPlacement {
  const left = Math.max(bounds.left, Math.min(rect.left, bounds.right - width))
  let top = rect.bottom + 8
  if (top + height > bounds.bottom) top = Math.max(bounds.top, rect.top - height - 8)
  return { left, top }
}

/**
 * Long translations open beside the selection when there is room, otherwise
 * below/above it. Height is measured against the remaining viewport so the
 * popover scrolls internally instead of disappearing past the bottom edge.
 */
export function placeTranslationPopover(
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>,
  bounds: PlacementBounds,
  width = 300,
): PopoverPlacement {
  const gap = 10
  let x = rect.right + gap
  if (x + width > bounds.right) x = Math.max(bounds.left, rect.left - width - gap)
  let y = Math.max(bounds.top, rect.top - 8)
  const available = Math.max(120, bounds.bottom - y)
  const preferred = Math.round(
    Math.max(160, Math.min(available, Math.max(240, (bounds.bottom - bounds.top) * 0.4))),
  )
  if (y + preferred > bounds.bottom) y = Math.max(bounds.top, bounds.bottom - preferred)
  return { x, y, width, maxHeight: preferred }
}
