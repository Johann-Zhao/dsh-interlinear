/** Pure helpers for the bilingual page overlay (no DOM / React dependencies). */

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

export interface TranslationGeometry {
  bounds: LocalBoxes
  /**
   * Glyph strips. When `eraseRectsAreFinal` is true these are the exact white
   * rectangles painted by TranslationInk (padding already included). Raw
   * geometry from translationGeometry() keeps glyph line boxes here; legacy
   * callers treat them as pre-padding rectangles.
   */
  eraseRects: LocalBoxes[]
  /** True only after finalizeGeometry() computed the painted strips adaptively. */
  eraseRectsAreFinal?: boolean
  lineHeight: number
  /** Median glyph font size of the matched source runs (overlay CSS px). */
  sourceFontSize?: number
}

export const TRANSLATION_LINE_HEIGHT = 1.15
/**
 * Legacy paint padding. Final geometries (eraseRectsAreFinal=true) already
 * include this margin; TranslationInk only applies it to old/pre-final rects.
 */
export const TRANSLATION_PAINT_PADDING = 0.35

/** Legacy expansion for pre-final erase strips (never applied to final strips). */
export function paintedEraseRects(rects: readonly LocalBoxes[]): LocalBoxes[] {
  return rects.map((rect) => ({
    left: rect.left - TRANSLATION_PAINT_PADDING,
    top: rect.top - TRANSLATION_PAINT_PADDING,
    width: rect.width + TRANSLATION_PAINT_PADDING * 2,
    height: rect.height + TRANSLATION_PAINT_PADDING * 2,
  }))
}

/** The exact rectangle TranslationInk paints for one stored erase strip. */
export function inkEraseRect(rect: LocalBoxes, areFinal: boolean): LocalBoxes {
  return areFinal
    ? rect
    : {
        left: rect.left - TRANSLATION_PAINT_PADDING,
        top: rect.top - TRANSLATION_PAINT_PADDING,
        width: rect.width + TRANSLATION_PAINT_PADDING * 2,
        height: rect.height + TRANSLATION_PAINT_PADDING * 2,
      }
}

const ERASE_HORIZONTAL_PADDING = 0.45 + TRANSLATION_PAINT_PADDING
const ERASE_DESIRED_VERTICAL_PADDING = 0.6 + TRANSLATION_PAINT_PADDING
/** Never let an adaptive margin end exactly on a neighbour's edge. */
const ERASE_GAP_EPSILON = 0.02

/**
 * Compute FINAL painted erase strips from raw glyph line boxes. Each strip's
 * top/bottom margin is limited by the actually available gap to horizontally
 * intersecting non-owned runs and graphics (up to the historical generous
 * 0.6 + 0.35 margin). The returned rectangles already include paint padding;
 * TranslationInk paints them verbatim. Raw inputs are never mutated.
 */
export function finalPaintedEraseRects(input: {
  rawStrips: readonly LocalBoxes[]
  ownedRuns: readonly LocalBoxes[]
  runs: readonly LocalBoxes[]
  graphics: readonly LocalBoxes[]
  pageWidth: number
  pageHeight: number
}): LocalBoxes[] {
  const owned = new Set(input.ownedRuns)
  return input.rawStrips.map((rect) => {
    const bottom = rect.top + rect.height
    const wider: LocalBoxes = {
      left: rect.left - ERASE_HORIZONTAL_PADDING,
      top: rect.top,
      width: rect.width + ERASE_HORIZONTAL_PADDING * 2,
      height: rect.height,
    }
    let availableUp = rect.top
    let availableDown = input.pageHeight - bottom
    const consider = (other: LocalBoxes): void => {
      if (overlap(wider, other).width <= 0) return
      const otherBottom = other.top + other.height
      if (otherBottom <= rect.top) {
        availableUp = Math.min(availableUp, rect.top - otherBottom)
        return
      }
      if (other.top >= bottom) {
        availableDown = Math.min(availableDown, other.top - bottom)
      }
      // A non-owned run/graphic overlapping the line's own vertical span can
      // never be erased safely; the safety check rejects it later.
    }
    for (const run of input.runs) {
      if (owned.has(run)) continue
      consider(run)
    }
    for (const graphic of input.graphics) consider(graphic)
    const marginTop = Math.max(
      0,
      Math.min(ERASE_DESIRED_VERTICAL_PADDING, availableUp - ERASE_GAP_EPSILON),
    )
    const marginBottom = Math.max(
      0,
      Math.min(ERASE_DESIRED_VERTICAL_PADDING, availableDown - ERASE_GAP_EPSILON),
    )
    return {
      ...wider,
      top: rect.top - marginTop,
      height: rect.height + marginTop + marginBottom,
    }
  })
}

/** Opening brackets must not end a line. */
const openingPunctuation = /^[（「『【《〈([{]$/u
/** Closing punctuation must not start a line. */
const closingPunctuation = /^[，。、；：！？）」』】》〉…·,.;:!?%)\]}]$/u
const latinOrDigit = /[A-Za-z0-9\u00c0-\u024f\u0370-\u03ff]/u

interface InkAtom {
  text: string
  /** Keep the source whitespace before this atom. */
  space: boolean
}

/** Split into CJK graphemes and whole Latin words so Chinese never breaks mid-word. */
function inkAtoms(text: string): InkAtom[] {
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  const atoms: InkAtom[] = []
  let pendingSpace = false
  for (const { segment } of graphemes.segment(text)) {
    // U+3000 is the Chinese first-line indent, not collapsible whitespace.
    if (segment !== '\u3000' && !segment.trim()) {
      pendingSpace = true
      continue
    }
    const previous = atoms.at(-1)
    const attachesToWord =
      previous !== undefined &&
      !pendingSpace &&
      latinOrDigit.test(previous.text.at(-1) ?? '') &&
      (latinOrDigit.test(segment) || segment === '-' || segment === "'" || segment === '’')
    if (attachesToWord) {
      previous.text += segment
      continue
    }
    atoms.push({ text: segment, space: pendingSpace && previous !== undefined })
    pendingSpace = false
  }
  return atoms
}

/**
 * Titles break at Chinese word boundaries ("变异性 / 自动化"), while body text
 * still breaks at any grapheme and only obeys the punctuation rules.
 */
function titleAtoms(text: string): InkAtom[] {
  const segments = new Intl.Segmenter('zh', { granularity: 'word' })
  const atoms: InkAtom[] = []
  let pendingSpace = false
  for (const { segment } of segments.segment(text)) {
    if (segment !== '\u3000' && !segment.trim()) {
      pendingSpace = true
      continue
    }
    const previous = atoms.at(-1)
    if (
      previous !== undefined &&
      !pendingSpace &&
      latinOrDigit.test(previous.text.at(-1) ?? '') &&
      latinOrDigit.test(segment[0] ?? '')
    ) {
      previous.text += segment
    } else {
      atoms.push({ text: segment, space: pendingSpace && previous !== undefined })
    }
    pendingSpace = false
  }
  return atoms
}

function renderAtoms(atoms: readonly InkAtom[]): string {
  let text = ''
  for (const atom of atoms) text += atom.space ? ` ${atom.text}` : atom.text
  return text
}

function splitLongAtom(
  atom: InkAtom,
  width: number,
  size: number,
  measureText: (text: string, size: number) => number,
): string[] | undefined {
  const pieces: string[] = []
  let line = ''
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
    atom.text,
  )) {
    const candidate = line + segment
    if (measureText(candidate, size) <= width || line === '') {
      if (measureText(candidate, size) <= width) {
        line = candidate
        continue
      }
      if (line === '') return undefined
    }
    pieces.push(line)
    line = segment
  }
  if (line !== '') pieces.push(line)
  return pieces.length > 0 ? pieces : undefined
}

function wrapAtoms(
  atoms: readonly InkAtom[],
  width: number,
  size: number,
  measureText: (text: string, size: number) => number,
): string[] | undefined {
  const lines: string[] = []
  let line: InkAtom[] = []
  const widthOf = (items: readonly InkAtom[]) => measureText(renderAtoms(items), size)
  for (const atom of atoms) {
    const candidate = [...line, atom]
    if (widthOf(candidate) <= width + 0.01) {
      line.push(atom)
      continue
    }
    if (line.length === 0) {
      const pieces = splitLongAtom(atom, width, size, measureText)
      if (pieces === undefined) return undefined
      lines.push(...pieces.slice(0, -1))
      line = [{ text: pieces.at(-1) ?? atom.text, space: false }]
      continue
    }
    // A closing punctuation mark may not start a line: move the preceding
    // character down with it instead of letting it hang. When the moved pair is
    // still too wide, keep the mark on the current line as a hanging mark.
    if (closingPunctuation.test(atom.text)) {
      const moved = line.pop()
      if (moved !== undefined && widthOf([moved, atom]) <= width + size * 0.6) {
        lines.push(renderAtoms(line))
        line = [{ ...moved, space: false }, atom]
      } else {
        if (moved !== undefined) line.push(moved)
        line.push(atom)
      }
      continue
    }
    // An opening bracket may not end a line: move it to the next line too.
    while (line.length > 1 && openingPunctuation.test(line.at(-1)?.text ?? '')) {
      const moved = line.pop()
      if (moved !== undefined) lines.push(renderAtoms(line))
      line = moved === undefined ? [] : [{ ...moved, space: false }]
    }
    lines.push(renderAtoms(line))
    line = [{ ...atom, space: false }]
  }
  if (line.length > 0) lines.push(renderAtoms(line))
  // A hanging punctuation mark may exceed the box by less than one em; any
  // other overflow means the wrap is unsafe.
  for (const value of lines) {
    const overflow = measureText(value, size) - width
    if (overflow <= 0.5) continue
    if (overflow <= size * 1.05 && closingPunctuation.test(value.at(-1) ?? '')) continue
    return undefined
  }
  return lines
}

/** Wrap using the same measured font for fit and paint. */
export function layoutTranslationText(
  text: string,
  bounds: Pick<LocalBoxes, 'width' | 'height'>,
  preferredSize: number,
  measureText: (text: string, size: number) => number,
  title = false,
  minSize?: number,
): { fontSize: number; lines: string[] } | undefined {
  if (bounds.width <= 0 || bounds.height <= 0 || preferredSize <= 0 || !text.trim()) {
    return undefined
  }
  const atomsOf = title ? titleAtoms : inkAtoms
  const paragraphs = text
    .split(/\r?\n/)
    .map((line) => atomsOf(line.trim()))
    .filter((atoms) => atoms.length > 0)
  if (paragraphs.length === 0) return undefined
  const layout = (size: number): string[] | undefined => {
    const lines: string[] = []
    const maxLines = Math.floor(bounds.height / (size * TRANSLATION_LINE_HEIGHT))
    if (maxLines <= 0) return undefined
    for (const atoms of paragraphs) {
      const wrapped = wrapAtoms(atoms, bounds.width, size, measureText)
      if (wrapped === undefined) return undefined
      lines.push(...wrapped)
      if (lines.length > maxLines) return undefined
    }
    return lines
  }
  // A relative lower limit preserves the page's typography at every zoom. The
  // caption/body boxes can be tight; allow a smaller fallback before dropping
  // the block to the side-reading list.
  let low = Math.max(preferredSize * 0.55, minSize ?? 0)
  let high = Math.min(preferredSize, bounds.height / TRANSLATION_LINE_HEIGHT)
  if (low > high) return undefined
  let lines = layout(high)
  if (lines !== undefined) return { fontSize: high, lines }
  lines = layout(low)
  if (lines === undefined) return undefined
  for (let step = 0; step < 8; step += 1) {
    const mid = (low + high) / 2
    const candidate = layout(mid)
    if (candidate === undefined) {
      high = mid
    } else {
      low = mid
      lines = candidate
    }
  }
  return { fontSize: low, lines }
}

export function overlap(first: LocalBoxes, second: LocalBoxes): { width: number; height: number } {
  return {
    width:
      Math.min(first.left + first.width, second.left + second.width) -
      Math.max(first.left, second.left),
    height:
      Math.min(first.top + first.height, second.top + second.height) -
      Math.max(first.top, second.top),
  }
}

function mergeBoxes(first: LocalBoxes, second: LocalBoxes): LocalBoxes {
  const left = Math.min(first.left, second.left)
  const top = Math.min(first.top, second.top)
  return {
    left,
    top,
    width: Math.max(first.left + first.width, second.left + second.width) - left,
    height: Math.max(first.top + first.height, second.top + second.height) - top,
  }
}

export type TranslationGeometryIssue =
  | 'invalid-input'
  | 'line-spacing'
  | 'column-jump'
  | 'glyph-alignment'

/** Why a translation could not be placed in place (diagnostics and fallback decision). */
export type TranslationFailureReason =
  | 'text-layer-not-ready'
  | 'text-missing'
  | 'text-ambiguous'
  | 'glyph-mismatch'
  | 'rotated'
  | 'line-spacing'
  | 'column-jump'
  | 'glyph-alignment'
  | 'graphics-overlap'
  | 'erasure-incomplete'
  | 'bounds-outside'
  | 'unverified'
  | 'off-page'
  | 'box-collision'
  | 'fit-failed'

export type TranslationLocatePath = 'direct' | 'structured' | 'region'

/** Detailed result of locating one translation text in the PDF text layer. */
export interface TranslationLocateResult {
  geometry?: TranslationGeometry
  path?: TranslationLocatePath
  /** Final reason when no geometry was produced. */
  reason?: TranslationFailureReason
  /** Reason of each tried path (recorded even after another path succeeds). */
  primary?: TranslationFailureReason
  structured?: TranslationFailureReason
  fallback?: TranslationFailureReason
  /** Number of structural segments validated for a structured legacy block. */
  segments?: number
  /** Diagnostics: matched glyph run count and worst line gap ratio. */
  runs?: number
  gapRatio?: number
}

export interface TranslationGeometryDetail {
  geometry?: TranslationGeometry
  reason?: TranslationGeometryIssue
  /** Index of the run where the check failed (diagnostics only). */
  runIndex?: number
}

/**
 * Group source runs in stream order. On failure the reason and offending run
 * are returned so the page can explain a continuous-translation fallback and
 * only retry structural splits for genuine line-spacing failures.
 */
export function translationGeometryDetailed(
  runs: readonly LocalBoxes[],
  preferredLineHeight?: number,
  preferredFontSize?: number,
): TranslationGeometryDetail {
  const heights = runs.map((run) => run.height).sort((a, b) => a - b)
  const lineHeight = preferredLineHeight ?? heights[Math.floor(heights.length / 2)]
  if (lineHeight === undefined || lineHeight <= 0) return { reason: 'invalid-input' }
  const sourceFontSize =
    preferredFontSize ??
    (() => {
      const sizes = runs.map((run) => run.height).sort((a, b) => a - b)
      return sizes[Math.floor(sizes.length / 2)] ?? lineHeight
    })()
  const lines: LocalBoxes[] = []
  for (let runIndex = 0; runIndex < runs.length; runIndex += 1) {
    const run = runs[runIndex]
    if (run === undefined) continue
    const previous = lines.at(-1)
    if (previous === undefined) {
      lines.push(run)
      continue
    }
    const dy = run.top + run.height / 2 - (previous.top + previous.height / 2)
    const dx = run.left - (previous.left + previous.width)
    if (Math.abs(dy) <= lineHeight * 0.42) {
      if (dx > lineHeight * 0.85 || run.left < previous.left - lineHeight * 0.45) {
        return { reason: 'column-jump', runIndex }
      }
      lines[lines.length - 1] = mergeBoxes(previous, run)
      continue
    }
    if (dy > lineHeight * 1.95) return { reason: 'line-spacing', runIndex }
    if (dy <= 0) return { reason: 'glyph-alignment', runIndex }
    lines.push(run)
  }
  const first = lines[0]
  if (first === undefined || first.width <= lineHeight * 0.75) {
    return { reason: 'glyph-alignment' }
  }
  let bounds = first
  for (const line of lines.slice(1)) {
    const sharedWidth = overlap(first, line).width
    const leftAligned = Math.abs(line.left - first.left) <= lineHeight * 2.4
    const centered =
      Math.abs(line.left + line.width / 2 - first.left - first.width / 2) <= lineHeight
    if (sharedWidth < Math.min(first.width, line.width) * 0.52 || (!leftAligned && !centered)) {
      return { reason: 'column-jump' }
    }
    bounds = mergeBoxes(bounds, line)
  }
  return { geometry: { bounds, eraseRects: lines, lineHeight, sourceFontSize } }
}

/**
 * Build line geometry when the caller already knows which real glyph runs
 * belong to each parsed text line (region fallback). Intra-line run grouping
 * is authoritative, so wide word gaps, inline equations and super/subscripts
 * no longer look like a column jump; spacing and column continuity between
 * lines are still checked strictly with the same thresholds as the direct path.
 */
export function translationGeometryFromLineRects(
  lineRects: readonly LocalBoxes[],
  preferredLineHeight?: number,
  preferredFontSize?: number,
): TranslationGeometryDetail {
  const lines = lineRects.filter((rect) => rect.width > 0 && rect.height > 0)
  const first = lines[0]
  if (first === undefined) return { reason: 'invalid-input' }
  const heights = lines.map((line) => line.height).sort((a, b) => a - b)
  const lineHeight = preferredLineHeight ?? heights[Math.floor(heights.length / 2)] ?? first.height
  if (lineHeight <= 0) return { reason: 'invalid-input' }
  const sourceFontSize = preferredFontSize ?? lineHeight
  if (first.width <= lineHeight * 0.75) return { reason: 'glyph-alignment' }
  let bounds = first
  let previous = first
  for (const line of lines.slice(1)) {
    const dy = line.top + line.height / 2 - (previous.top + previous.height / 2)
    if (dy > lineHeight * 1.95) return { reason: 'line-spacing' }
    if (dy <= lineHeight * 0.42) return { reason: 'glyph-alignment' }
    const sharedWidth = overlap(first, line).width
    const leftAligned = Math.abs(line.left - first.left) <= lineHeight * 2.4
    const centered =
      Math.abs(line.left + line.width / 2 - first.left - first.width / 2) <= lineHeight
    if (sharedWidth < Math.min(first.width, line.width) * 0.52 || (!leftAligned && !centered)) {
      return { reason: 'column-jump' }
    }
    bounds = mergeBoxes(bounds, line)
    previous = line
  }
  return { geometry: { bounds, eraseRects: [...lines], lineHeight, sourceFontSize } }
}

/** Group source runs in stream order, rejecting column jumps and isolated segments. */
export function translationGeometry(
  runs: readonly LocalBoxes[],
  preferredLineHeight?: number,
): TranslationGeometry | undefined {
  return translationGeometryDetailed(runs, preferredLineHeight).geometry
}

/** Index PDF text across span splits without allowing intervening visible characters. */
export function normalizeTranslationText(text: string): {
  text: string
  starts: number[]
  ends: number[]
} {
  let normalized = ''
  const starts: number[] = []
  const ends: number[] = []
  let offset = 0
  for (const char of text) {
    const value = char.normalize('NFKC').replace(/[\s\u00ad\u200b\ufeff]/gu, '')
    normalized += value
    for (let index = 0; index < value.length; index += 1) {
      starts.push(offset)
      ends.push(offset + char.length)
    }
    offset += char.length
  }
  return { text: normalized, starts, ends }
}

export function matchTranslationText(
  page: ReturnType<typeof normalizeTranslationText>,
  quote: string,
): { start: number; end: number } | undefined {
  const located = locateNormalizedText(page, quote)
  if (located.start === undefined || located.end === undefined) return undefined
  return { start: located.start, end: located.end }
}

export function locateNormalizedText(
  page: ReturnType<typeof normalizeTranslationText>,
  quote: string,
): { start?: number; end?: number; reason?: 'text-missing' | 'text-ambiguous' } {
  const needle = normalizeTranslationText(quote).text
  if (needle === '') return { reason: 'text-missing' }
  const match = page.text.indexOf(needle)
  if (match < 0) return { reason: 'text-missing' }
  if (page.text.indexOf(needle, match + 1) >= 0) return { reason: 'text-ambiguous' }
  const last = match + needle.length - 1
  const start = page.starts[match]
  const end = page.ends[last]
  // NFKC can expand a ligature into multiple characters. Take it as a whole.
  if (
    start === undefined ||
    end === undefined ||
    page.starts[match - 1] === start ||
    page.ends[last + 1] === end
  )
    return { reason: 'text-missing' }
  return { start, end }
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
