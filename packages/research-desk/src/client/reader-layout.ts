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

/** Browsers can allocate big canvases, but multi-megapixel pages at high zoom slow every paint. */
export const MAX_CANVAS_PIXELS = 8_000_000

/**
 * Pixel density for a page canvas: honour the display DPR up to 3x, but never
 * allocate more than `maxPixels` backing-store pixels for one page. Extreme
 * zoom/DPR combinations are downscaled instead of freezing the main thread.
 */
export function canvasRenderRatio(
  viewportWidth: number,
  viewportHeight: number,
  devicePixelRatio: number,
  maxPixels = MAX_CANVAS_PIXELS,
): number {
  const base = Math.max(1, Math.min(3, Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1))
  const area = Math.max(1, viewportWidth * viewportHeight)
  return Math.max(0.5, Math.min(base, Math.sqrt(Math.max(1, maxPixels) / area)))
}

export interface PdfFaceLayout {
  /** Local CSS width of the generated PDF face (canvas + text layer). */
  width: number
  /** Local CSS height of the generated PDF face. */
  height: number
  /** Transform that places the generated face into the target page slot. */
  scaleX: number
  scaleY: number
  transformed: boolean
}

/**
 * The continuous reader lays pages out at the target zoom immediately, while
 * the raster bitmap and native text layer may still be from an earlier scale
 * (smooth zoom preview). Keep that whole selectable face in its own materialized
 * coordinate space and CSS-scale the face as one box into the target slot.
 */
export function pdfFaceLayout(input: {
  pageWidth: number
  pageHeight: number
  faceScale: number
  targetWidth: number
  targetHeight: number
}): PdfFaceLayout {
  const pageWidth = Number.isFinite(input.pageWidth) ? Math.max(1, input.pageWidth) : 600
  const pageHeight = Number.isFinite(input.pageHeight) ? Math.max(1, input.pageHeight) : 800
  const faceScale = Number.isFinite(input.faceScale) && input.faceScale > 0 ? input.faceScale : 1
  const targetWidth =
    Number.isFinite(input.targetWidth) && input.targetWidth > 0 ? input.targetWidth : 80
  const targetHeight =
    Number.isFinite(input.targetHeight) && input.targetHeight > 0 ? input.targetHeight : 100
  const width = Math.max(80, Math.round(pageWidth * faceScale))
  const height = Math.max(100, Math.round(pageHeight * faceScale))
  const scaleX = targetWidth / width
  const scaleY = targetHeight / height
  return {
    width,
    height,
    scaleX,
    scaleY,
    transformed: Math.abs(scaleX - 1) >= 0.0001 || Math.abs(scaleY - 1) >= 0.0001,
  }
}

export interface ClientRectLike {
  left: number
  top: number
  width: number
  height: number
}

export interface LocalRectLike {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Scroll offset that brings the captured reading anchor (a fraction `offset`
 * down the page) back to `paneTop`. `pageTop` is the wrapper's current
 * viewport top and `scrollTop` the pane's current offset.
 */
export function restoreAnchorScrollTop(input: {
  scrollTop: number
  pageTop: number
  paneTop: number
  offset: number
  pageHeight: number
}): number {
  return Math.max(
    0,
    input.scrollTop + input.pageTop - input.paneTop + input.offset * Math.max(1, input.pageHeight),
  )
}

/**
 * Convert a viewport `Range` rectangle into coordinates local to an overlay
 * that will itself be CSS-scaled with its parent face. Both the range and the
 * overlay base are expressed in viewport pixels, so their difference contains
 * the face transform and must be divided out before positioning an inner div.
 */
export function visualRectToLocal(
  rect: ClientRectLike,
  base: ClientRectLike,
  localWidth: number,
  localHeight: number,
): LocalRectLike {
  const scaleX = base.width > 0 && localWidth > 0 ? base.width / localWidth : 1
  const scaleY = base.height > 0 && localHeight > 0 ? base.height / localHeight : 1
  return {
    x: (rect.left - base.left) / scaleX,
    y: (rect.top - base.top) / scaleY,
    width: rect.width / scaleX,
    height: rect.height / scaleY,
  }
}
