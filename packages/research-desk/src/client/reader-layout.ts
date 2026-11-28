/** Pure layout math for the continuous reader (no DOM / React dependencies). */

export interface PageViewportBox {
  page: number
  top: number
  bottom: number
}

/**
 * Width of one page column: fit all pages into the available reader width,
 * dividing by the number of pages per row (1 = single column, 2 = bilingual).
 */
export function fitPageWidth(input: {
  availableWidth: number
  maxPageWidth: number
  pagesPerRow: number
  zoom: number
  gap?: number
  minWidth?: number
}): number {
  const gap = input.gap ?? 12
  const minWidth = input.minWidth ?? 200
  const perRow = Math.max(1, input.pagesPerRow)
  const usable = Math.max(minWidth, input.availableWidth - gap * (perRow - 1) - 8)
  const base = Math.min(input.maxPageWidth * 2.4, usable / perRow)
  return Math.max(minWidth, base * input.zoom)
}

/** The page whose box contains `y`; fall back to the last box above `y`. */
export function pageAtViewportY(boxes: readonly PageViewportBox[], y: number): number | undefined {
  if (boxes.length === 0) return undefined
  let best: PageViewportBox | undefined
  for (const box of boxes) {
    if (box.top <= y && y <= box.bottom) return box.page
    if (box.bottom < y && (best === undefined || box.bottom > best.bottom)) best = box
  }
  return best?.page ?? boxes[0]?.page
}

/** Pages intersecting [top, bottom], plus `extra` pages on each side. */
export function visiblePageNumbers(
  boxes: readonly PageViewportBox[],
  top: number,
  bottom: number,
  extra = 1,
): number[] {
  if (boxes.length === 0) return []
  const hits = new Set<number>()
  for (const box of boxes) {
    if (box.bottom >= top && box.top <= bottom) hits.add(box.page)
  }
  if (hits.size === 0) {
    const nearest = pageAtViewportY(boxes, top)
    if (nearest !== undefined) hits.add(nearest)
  }
  const index = new Map(boxes.map((box, i) => [box.page, i]))
  const ordered = [...hits]
    .map((page) => index.get(page) ?? 0)
    .flatMap((i) => {
      const result: number[] = []
      for (let step = -extra; step <= extra; step += 1) {
        const box = boxes[i + step]
        if (box !== undefined) result.push(box.page)
      }
      return result
    })
  return [...new Set(ordered)].sort((a, b) => a - b)
}
