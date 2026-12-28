/** Pure geometry/selection helpers shared by the reader UI and its tests. */
import type { ParsedPage, Rect, TextLine } from './documents.js'

/**
 * Fraction of the font size above the baseline used for the text box. The host
 * parser records the PDF text baseline (`transform[5]`) and the font size, so the
 * overlay box must be shifted up by roughly the font ascent instead of treating
 * the baseline as the box bottom (that made selections sit too high).
 */
export const BASELINE_ASCENT_RATIO = 0.8

/**
 * Convert a PDF-space line box (origin bottom-left, y = text **baseline**) into a
 * CSS-space box (origin top-left) at the given viewport scale.
 */
export function toScreenRect(rect: Rect, pageHeight: number, scale: number): Rect {
  const height = rect.height * scale
  const top = (pageHeight - rect.y) * scale - rect.height * BASELINE_ASCENT_RATIO * scale
  return { x: rect.x * scale, y: top, width: rect.width * scale, height }
}

/** Find the line containing a page character offset (binary search over lines). */
export function findLineAtOffset(page: ParsedPage, offset: number): TextLine | undefined {
  let low = 0
  let high = page.lines.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const line = page.lines[mid]
    if (line === undefined) return undefined
    if (offset < line.start) high = mid - 1
    else if (offset >= line.end) low = mid + 1
    else return line
  }
  return undefined
}

export interface CharRange {
  page: number
  start: number
  end: number
  text: string
}

/** Validate and normalize a character range against a parsed page. */
export function normalizeCharRange(
  page: ParsedPage,
  start: number,
  end: number,
): CharRange | undefined {
  const lo = Math.max(0, Math.min(start, end))
  const hi = Math.min(page.text.length, Math.max(start, end))
  if (hi <= lo) return undefined
  return { page: page.page, start: lo, end: hi, text: page.text.slice(lo, hi) }
}

/**
 * True when the selection looks like a word/short phrase rather than a sentence.
 * Used to answer single words from the offline dictionary instead of the model.
 */
export function isWordLikeSelection(text: string): boolean {
  const trimmed = text.trim().replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '')
  if (trimmed.length === 0 || trimmed.length > 40) return false
  if (/[。！？.!?;；:]/.test(trimmed)) return false
  return trimmed.split(/\s+/).length <= 3
}

/** A blank strip of the rendered page that can host a translation panel. */
export interface MarginRegion {
  key: 'left' | 'right' | 'top' | 'bottom'
  /** CSS-space rect relative to the page container. */
  x: number
  y: number
  width: number
  height: number
}

/**
 * Compute the four blank margins of a rendered page from the parsed text lines.
 * The result is in CSS space (scale applied), so callers can position an overlay
 * panel in the page margin instead of covering the text.
 */
export function pageMarginRegions(page: ParsedPage, scale: number): MarginRegion[] {
  if (page.lines.length === 0) return []
  let left = Number.POSITIVE_INFINITY
  let right = 0
  let topPdf = Number.NEGATIVE_INFINITY
  let bottomPdf = Number.POSITIVE_INFINITY
  for (const line of page.lines) {
    const { x, y, width, height } = line.rect
    left = Math.min(left, x)
    right = Math.max(right, x + width)
    topPdf = Math.max(topPdf, y + height * 0.8)
    bottomPdf = Math.min(bottomPdf, y - height * 0.2)
  }
  if (!Number.isFinite(left) || !Number.isFinite(topPdf) || !Number.isFinite(bottomPdf)) return []

  const pageWidth = page.width * scale
  const pageHeight = page.height * scale
  const textLeft = Math.max(0, left * scale)
  const textRight = Math.min(pageWidth, right * scale)
  const textTop = Math.max(0, (page.height - topPdf) * scale)
  const textBottom = Math.min(pageHeight, (page.height - bottomPdf) * scale)

  const regions: MarginRegion[] = [
    { key: 'left', x: 0, y: 0, width: textLeft, height: pageHeight },
    { key: 'right', x: textRight, y: 0, width: pageWidth - textRight, height: pageHeight },
    { key: 'top', x: 0, y: 0, width: pageWidth, height: textTop },
    { key: 'bottom', x: 0, y: textBottom, width: pageWidth, height: pageHeight - textBottom },
  ]
  return regions.filter((region) => region.width > 4 && region.height > 4)
}

export interface RegionPlacement {
  region: MarginRegion
  /** Panel rect in CSS space relative to the page container. */
  x: number
  y: number
  width: number
  maxHeight: number
}

const SIDE_MIN_WIDTH = 120
const HORIZONTAL_MIN_HEIGHT = 60

/**
 * Choose the blank region closest to a selection point and compute where the
 * compact translation panel should sit inside it.
 * Returns undefined when every margin is too narrow/short for readable text.
 */
export function placePanelInMargin(
  regions: readonly MarginRegion[],
  point: { x: number; y: number },
  panel: { width: number; maxHeight: number },
): RegionPlacement | undefined {
  let best: { region: MarginRegion; distance: number } | undefined
  for (const region of regions) {
    const isSide = region.key === 'left' || region.key === 'right'
    if (isSide && region.width < SIDE_MIN_WIDTH) continue
    if (!isSide && region.height < HORIZONTAL_MIN_HEIGHT) continue
    const dx = Math.max(region.x - point.x, 0, point.x - (region.x + region.width))
    const dy = Math.max(region.y - point.y, 0, point.y - (region.y + region.height))
    const distance = Math.hypot(dx, dy)
    if (best === undefined || distance < best.distance) best = { region, distance }
  }
  if (best === undefined) return undefined

  const { region } = best
  const isSide = region.key === 'left' || region.key === 'right'
  const width = Math.max(120, Math.min(panel.width, isSide ? region.width - 8 : region.width - 16))
  const maxHeight = Math.max(48, Math.min(panel.maxHeight, region.height - 8))
  const clamp = (value: number, low: number, high: number): number =>
    Math.max(low, Math.min(value, Math.max(low, high)))
  const x = isSide
    ? region.x + (region.width - width) / 2
    : clamp(point.x - width / 2, region.x + 8, region.x + region.width - width - 8)
  const y = isSide
    ? clamp(point.y - 36, region.y + 4, region.y + region.height - maxHeight - 4)
    : region.key === 'top'
      ? region.y + 4
      : clamp(point.y + 14, region.y + 4, region.y + region.height - maxHeight - 4)
  return { region, x, y, width, maxHeight }
}
