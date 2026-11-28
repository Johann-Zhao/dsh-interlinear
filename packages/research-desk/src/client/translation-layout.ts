/** Pure helpers for the bilingual page overlay (no DOM / React dependencies). */

/**
 * Largest font size (px) that roughly fits `text` into a box.
 * Chinese characters are close to square; 1.35 line-height and 0.98 width factor
 * are conservative estimates, refined visually on the real pages.
 */
export function fitFontSize(text: string, width: number, height: number, maxSize = 13): number {
  if (width <= 0 || height <= 0 || text.length === 0) return 8.5
  let size = Math.max(10, Math.min(18, maxSize))
  while (size > 10) {
    const charsPerLine = Math.max(4, width / (size * 0.98))
    const lines = Math.ceil(text.length / charsPerLine)
    if (lines * size * 1.35 <= height + 2) return Math.round(size * 2) / 2
    size -= 0.5
  }
  return 10
}

/** Rough UI-only estimate: English chars → input + Chinese output tokens. */
export function estimatePageTokens(chars: number): number {
  return Math.max(100, Math.round(chars * 0.55))
}

export interface LocalBoxes {
  left: number
  top: number
  width: number
  height: number
}

/** Union of line rectangles returned by pdf.js Range.getClientRects(). */
export function unionRects(
  rects: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
): LocalBoxes | undefined {
  if (rects.length === 0) return undefined
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  if (!Number.isFinite(left) || right <= left || bottom <= top) return undefined
  return { left, top, width: right - left, height: bottom - top }
}
