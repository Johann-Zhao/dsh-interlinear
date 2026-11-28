import type { ParsedPage } from '../shared/documents.js'
import type { LocalBoxes, TranslationGeometry } from './translation-layout.js'

/**
 * Fallback geometry from the parsed PDF lines. Used only when exact TextLayer
 * text matching fails because the Host translator filtered a few glyphs out of
 * a paragraph; the caller still validates the result against page graphics.
 */
export function sourceBlockGeometry(
  page: ParsedPage,
  sourceIds: readonly string[],
  overlayWidth: number,
  overlayHeight: number,
): TranslationGeometry | undefined {
  if (sourceIds.length === 0 || overlayWidth <= 0 || overlayHeight <= 0) return undefined
  const ids = new Set(sourceIds)
  const blocks = page.blocks.filter((block) => ids.has(block.id))
  if (blocks.length === 0) return undefined
  const rects: LocalBoxes[] = []
  for (const line of page.lines) {
    if (line.text.trim() === '') continue
    const intersects = blocks.some((block) => line.start < block.end && line.end > block.start)
    if (!intersects) continue
    const rect = line.rect
    const left = (rect.x / page.width) * overlayWidth
    const top = (1 - (rect.y + rect.height) / page.height) * overlayHeight
    const width = (rect.width / page.width) * overlayWidth
    const height = (rect.height / page.height) * overlayHeight
    if (width <= 0 || height <= 0) continue
    rects.push({ left, top, width, height })
  }
  if (rects.length === 0) return undefined
  rects.sort((a, b) => a.top - b.top)
  const left = Math.min(...rects.map((rect) => rect.left))
  const top = Math.min(...rects.map((rect) => rect.top))
  const right = Math.max(...rects.map((rect) => rect.left + rect.width))
  const bottom = Math.max(...rects.map((rect) => rect.top + rect.height))
  const heights = rects.map((rect) => rect.height).sort((a, b) => a - b)
  return {
    bounds: { left, top, width: right - left, height: bottom - top },
    eraseRects: rects,
    lineHeight: heights[Math.floor(heights.length / 2)] ?? bottom - top,
  }
}
