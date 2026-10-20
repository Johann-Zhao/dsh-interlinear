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
