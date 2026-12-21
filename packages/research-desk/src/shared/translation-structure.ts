/**
 * Pure page-structure helpers shared by the Host translation pipeline and the
 * client layout planner. They never touch the DOM or the model:
 *
 * - find reliable section-heading / paragraph boundaries inside a parsed page;
 * - split a parsed block into independently translatable units;
 * - split a legacy (whole-block) translation into verifiable segments.
 *
 * Coordinates are the Host parser's PDF coordinates (origin bottom-left).
 */
import type { ParsedPage, TextBlock, TextLine } from './documents.js'

export type LineColumn = 'single' | 'left' | 'right'

export type TranslationUnitRole =
  | 'title'
  | 'heading'
  | 'body'
  | 'list'
  | 'caption'
  | 'abstract'
  | 'keywords'

export interface LineLayout {
  /** Index in `page.lines`. */
  index: number
  column: LineColumn
  /** Left edge of the body text in this column (PDF units). */
  columnLeft: number
  /** Bottom-to-top whitespace gap to the previous / next line in the same column. */
  gapBefore?: number
  gapAfter?: number
  /** True when this line is a section heading (never a decimal, citation or list item). */
  heading: boolean
}

export interface PageStructure {
  bodySize: number
  /** Typical gap between two wrapped lines of the same paragraph. */
  normalGap: number
  twoColumn: boolean
  lines: LineLayout[]
}

export interface TranslationSegment {
  role: Exclude<TranslationUnitRole, 'title' | 'abstract' | 'keywords'>
  /** Joined parsed line texts (the Host parser joins block lines with spaces). */
  text: string
  /** Global indices into `page.lines`. */
  lineIndexes: number[]
  /** Offsets in `page.text`. */
  start: number
  end: number
}

const LIST_START = /^\s*(?:[•·▪◦●‣–—-]\s+|\d{1,2}[.)]\s+\p{Lu}|\(?[a-z]\)\s+|\p{Lu}\)\s+)/u
const NAMED_HEADING =
  /^(?:abstract|introduction|related works?|background|preliminaries|methods?|methodology|approach|experiments?|evaluation|results?|discussion|conclusions?|limitations?|future work|acknowledg(?:e)?ments?|references|bibliography|appendix|keywords|index terms)\b/i
const NON_HEADING =
  /^(?:fig(?:ure)?\.?|table|algorithm|listing|theorem|lemma|definition|corollary|proposition|example|remark)\b/i
const NUMBERED_HEADING = /^(\d+(?:\.\d+)*)(\.?)\s+\S/u
const SENTENCE_END = /[.!?。！？][)\]"'”’»]*$/u

export function weightedMedianFontSize(
  lines: ReadonlyArray<Pick<TextLine, 'fontSize' | 'text'>>,
): number {
  const entries = lines
    .filter((line) => line.fontSize > 0 && line.text.trim() !== '')
    .map((line) => ({ size: line.fontSize, weight: Math.max(1, line.text.trim().length) }))
    .sort((a, b) => a.size - b.size)
  const total = entries.reduce((sum, entry) => sum + entry.weight, 0)
  if (total === 0) return 0
  let running = 0
  for (const entry of entries) {
    running += entry.weight
    if (running >= total / 2) return entry.size
  }
  return entries.at(-1)?.size ?? 0
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/** Most frequent left edge (ties resolved towards the smaller value). */
function modalLeft(values: readonly number[]): number {
  if (values.length === 0) return 0
  const counts = new Map<number, number>()
  for (const value of values) {
    const key = Math.round(value * 2) / 2
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let best = Number.POSITIVE_INFINITY
  let bestCount = -1
  for (const [value, count] of counts) {
    if (count > bestCount || (count === bestCount && value < best)) {
      best = value
      bestCount = count
    }
  }
  return best
}

/** A page is treated as two-column only when a substantial share of body lines sits right of centre. */
function hasTwoColumns(page: ParsedPage, bodySize: number): boolean {
  if (page.width <= 0) return false
  let body = 0
  let right = 0
  for (const line of page.lines) {
    const text = line.text.trim()
    if (text.length < 30 || Math.abs(line.fontSize - bodySize) > bodySize * 0.2) continue
    if (line.rect.width > page.width * 0.62) continue
    body += 1
    if (line.rect.x >= page.width * 0.4) right += 1
  }
  return body >= 6 && right / body >= 0.25 && right / body <= 0.8
}

function columnOf(line: TextLine, page: ParsedPage, twoColumn: boolean): LineColumn {
  if (!twoColumn) return 'single'
  if (line.rect.width > page.width * 0.62) return 'single'
  // Column membership follows the left edge: a centred running header or
  // title may cross the page centre while still belonging to neither column.
  return line.rect.x >= page.width * 0.4 ? 'right' : 'left'
}

function isListStart(text: string): boolean {
  return LIST_START.test(text)
}

/** A numbered candidate that lacks a trailing dot and contains a dot may be a decimal. */
function isAmbiguousDecimalNumber(text: string): boolean {
  const match = NUMBERED_HEADING.exec(text.trim())
  if (match === null) return false
  return match[2] !== '.' && (match[1] ?? '').includes('.')
}

interface RawLine {
  line: TextLine
  index: number
  column: LineColumn
  columnLeft: number
  gapBefore?: number
  gapAfter?: number
  bodySize: number
  normalGap: number
}

function isHeadingLine(raw: RawLine): boolean {
  const { line, gapBefore, gapAfter, bodySize, normalGap, columnLeft } = raw
  const text = line.text.trim()
  if (text.length === 0 || text.length > 90) return false
  if (/[.,;:]$/u.test(text)) return false
  if (NON_HEADING.test(text)) return false
  const numbered = NUMBERED_HEADING.test(text)
  const named = NAMED_HEADING.test(text)
  if (!numbered && !named) return false
  // Numbered list items carry the same "1." shape as a heading. At body font
  // size they are indented from the column's left edge; a larger bold section
  // title may legitimately be centred and is exempt from the indent rule.
  if (numbered && line.fontSize <= bodySize * 1.05) {
    const indent = line.rect.x - columnLeft
    if (indent > bodySize * 0.7) return false
  }
  const bigBefore = gapBefore !== undefined && gapBefore > normalGap + bodySize * 0.3
  const bigAfter = gapAfter !== undefined && gapAfter > normalGap + bodySize * 0.3
  if (!bigBefore && !bigAfter) return false
  if (line.fontSize < bodySize * 0.97) return false
  if (named && !numbered) return true
  if (isAmbiguousDecimalNumber(text)) return bigBefore && bigAfter
  return true
}

/** Analyse columns, typical line gaps and heading candidates of one parsed page. */
export function analyzePageStructure(page: ParsedPage): PageStructure {
  const bodySize = weightedMedianFontSize(page.lines) || 10
  const twoColumn = hasTwoColumns(page, bodySize)
  const columns = page.lines.map((line) => columnOf(line, page, twoColumn))
  const columnLefts = new Map<LineColumn, number>()
  for (const column of ['left', 'right'] as const) {
    const xs = page.lines
      .filter(
        (line, index) =>
          columns[index] === column && Math.abs(line.fontSize - bodySize) <= bodySize * 0.15,
      )
      .map((line) => line.rect.x)
    // Most frequent left edge: page numbers/footers, centred running headers
    // and indented paragraphs are minorities that must not drag the column's
    // body-text left margin around.
    if (xs.length > 0) columnLefts.set(column, modalLeft(xs))
  }
  const singleXs = page.lines
    .filter(
      (line, index) =>
        columns[index] === 'single' && Math.abs(line.fontSize - bodySize) <= bodySize * 0.15,
    )
    .map((line) => line.rect.x)
  const singleLeft = singleXs.length > 0 ? modalLeft(singleXs) : Number.POSITIVE_INFINITY

  const gapBetween = (upper: TextLine, lower: TextLine): number =>
    upper.rect.y - (lower.rect.y + lower.rect.height)

  const raw: RawLine[] = page.lines.map((line, index) => {
    const column = columns[index] ?? 'single'
    return {
      line,
      index,
      column,
      columnLeft:
        columnLefts.get(column) ?? (Number.isFinite(singleLeft) ? singleLeft : line.rect.x),
      bodySize,
      normalGap: 0,
    }
  })
  // Neighbouring lines of the same column only. Parsed lines are in reading
  // order, so the previous/next same-column entry is the vertical neighbour.
  for (const entry of raw) {
    if (entry.column === 'single' && twoColumn) continue
    for (let index = entry.index - 1; index >= 0; index -= 1) {
      const candidate = raw[index]
      if (candidate === undefined || candidate.column !== entry.column) continue
      const gap = gapBetween(candidate.line, entry.line)
      if (gap >= -entry.bodySize * 0.4 && gap <= entry.bodySize * 4) entry.gapBefore = gap
      break
    }
    for (let index = entry.index + 1; index < raw.length; index += 1) {
      const candidate = raw[index]
      if (candidate === undefined || candidate.column !== entry.column) continue
      const gap = gapBetween(entry.line, candidate.line)
      if (gap >= -entry.bodySize * 0.4 && gap <= entry.bodySize * 4) entry.gapAfter = gap
      break
    }
  }
  const tightGaps = raw
    .map((entry) => entry.gapAfter)
    .filter((gap): gap is number => gap !== undefined && gap >= 0 && gap <= bodySize * 0.6)
  const normalGap = median(tightGaps)
  for (const entry of raw) entry.normalGap = normalGap
  const lines: LineLayout[] = raw.map((entry) => ({
    index: entry.index,
    column: entry.column,
    columnLeft: entry.columnLeft,
    ...(entry.gapBefore === undefined ? {} : { gapBefore: entry.gapBefore }),
    ...(entry.gapAfter === undefined ? {} : { gapAfter: entry.gapAfter }),
    heading: isHeadingLine(entry),
  }))
  return { bodySize, normalGap, twoColumn, lines }
}

function structureOf(page: ParsedPage, provided?: PageStructure): PageStructure {
  return provided ?? analyzePageStructure(page)
}

function lineRole(
  page: ParsedPage,
  layout: LineLayout,
  index: number,
  structure: PageStructure,
): TranslationUnitRole | undefined {
  const line = page.lines[index]
  if (line === undefined) return undefined
  const text = line.text.trim()
  if (layout.heading) return 'heading'
  if (/^(?:abstract|summary)\s*$/i.test(text)) return 'abstract'
  if (/^(?:keywords?|index terms)\b/i.test(text)) return 'keywords'
  if (/^\s*(?:fig(?:ure)?\.?|table)\s*\d+\b/i.test(text)) return 'caption'
  if (isListStart(text)) return 'list'
  const first = structure.lines.find((candidate) => candidate.index === index)
  if (
    first?.gapBefore !== undefined &&
    first.gapBefore > structure.normalGap + structure.bodySize * 0.6
  ) {
    const prev = page.lines[index - 1]
    if (prev !== undefined && SENTENCE_END.test(prev.text.trim())) return 'body'
  }
  return undefined
}

/**
 * Is `index` the first line of a new paragraph / list item / heading inside the
 * same column? Uses both gap and indentation, and never splits a word carried
 * with a hyphen onto the next line.
 */
export function startsNewUnit(page: ParsedPage, index: number, structure?: PageStructure): boolean {
  const analysis = structureOf(page, structure)
  const current = analysis.lines[index]
  const currentLine = page.lines[index]
  if (current === undefined || currentLine === undefined) return true
  if (current.heading) return true
  const previousIndex = index - 1
  const previous = analysis.lines[previousIndex]
  const previousLine = page.lines[previousIndex]
  if (previous === undefined || previousLine === undefined) return true
  if (previous.column !== current.column) return true
  // A section heading never shares a unit with the paragraph below it.
  if (previous.heading) return true
  if (Math.abs(currentLine.fontSize - previousLine.fontSize) > analysis.bodySize * 0.12) return true
  const role = lineRole(page, current, index, analysis)
  if (role === 'list' || role === 'caption' || role === 'abstract' || role === 'keywords')
    return true
  const prevText = previousLine.text.trim()
  const nextText = currentLine.text.trim()
  if (/-$/.test(prevText) && /^[a-z]/u.test(nextText)) return false
  const gap = current.gapBefore
  const bigGap = gap !== undefined && gap > analysis.normalGap + analysis.bodySize * 0.22
  const indented = currentLine.rect.x - current.columnLeft > analysis.bodySize * 0.6
  const sentenceEnd = SENTENCE_END.test(prevText)
  if (indented && sentenceEnd) return true
  if (bigGap && sentenceEnd) return true
  if (bigGap && indented) return true
  return false
}

/** Lines belonging to `block`, in parsed order. */
export function linesOfBlock(page: ParsedPage, block: TextBlock): number[] {
  const result: number[] = []
  for (let index = 0; index < page.lines.length; index += 1) {
    const line = page.lines[index]
    if (line === undefined) continue
    if (line.start >= block.start && line.end <= block.end) result.push(index)
  }
  return result
}

function roleOfSegment(
  page: ParsedPage,
  layout: LineLayout,
  index: number,
  structure: PageStructure,
  text: string,
): TranslationSegment['role'] {
  if (layout.heading) return 'heading'
  if (/^\s*(?:fig(?:ure)?\.?|table)\s*\d+\b/i.test(text)) return 'caption'
  const role = lineRole(page, layout, index, structure)
  if (role === 'list') return 'list'
  return 'body'
}

/**
 * Split one parsed block into structural segments: every section heading is
 * its own segment; paragraphs, captions and list blocks are split at reliable
 * boundaries only. Returns one segment when no reliable boundary is found.
 */
export function segmentTranslationBlock(
  page: ParsedPage,
  block: TextBlock,
  structure?: PageStructure,
): TranslationSegment[] {
  const analysis = structureOf(page, structure)
  const indexes = linesOfBlock(page, block)
  if (indexes.length === 0) {
    return [
      {
        role: 'body',
        text: block.text,
        lineIndexes: [],
        start: block.start,
        end: block.end,
      },
    ]
  }
  const roleOverride =
    /\s*(?:\p{Lu}[\p{Ll}]+-\p{Lu}[\p{Ll}]+\s+[Ll]ayer\s*\d+)\s*$/u.test(block.text) ||
    /^\s*(?:fig(?:ure)?\.?|table)\s*\d+\b/i.test(block.text)
  const groups: number[][] = []
  let current: number[] = []
  for (const position of indexes) {
    const starts = current.length === 0 || startsNewUnit(page, position, analysis)
    if (starts && current.length > 0) {
      groups.push(current)
      current = []
    }
    current.push(position)
  }
  if (current.length > 0) groups.push(current)
  const segments: TranslationSegment[] = []
  for (const group of groups) {
    const firstIndex = group[0]
    const lastIndex = group.at(-1)
    if (firstIndex === undefined || lastIndex === undefined) continue
    const firstLine = page.lines[firstIndex]
    const lastLine = page.lines[lastIndex]
    const layout = analysis.lines[firstIndex]
    if (firstLine === undefined || lastLine === undefined || layout === undefined) continue
    const text = group.map((index) => page.lines[index]?.text ?? '').join('\n')
    if (text.trim() === '') continue
    const role = roleOverride
      ? /^\s*(?:fig(?:ure)?\.?|table)\s*\d+\b/i.test(block.text)
        ? 'caption'
        : 'body'
      : roleOfSegment(page, layout, firstIndex, analysis, text)
    segments.push({
      role,
      text,
      lineIndexes: group,
      start: firstLine.start,
      end: lastLine.end,
    })
  }
  return segments.length > 0
    ? segments
    : [{ role: 'body', text: block.text, lineIndexes: indexes, start: block.start, end: block.end }]
}

/** True when the block text is exactly one structural heading line. */
export function isHeadingBlock(
  page: ParsedPage,
  block: TextBlock,
  structure?: PageStructure,
): boolean {
  const analysis = structureOf(page, structure)
  const indexes = linesOfBlock(page, block)
  if (indexes.length !== 1) return false
  const index = indexes[0]
  if (index === undefined) return false
  return analysis.lines[index]?.heading === true
}

/** True for a running header/footer/page number that should stay in the original language. */
export function isRunningHeaderOrFooter(
  page: ParsedPage,
  block: TextBlock,
  structure?: PageStructure,
): boolean {
  const analysis = structureOf(page, structure)
  if (block.rect.height <= 0 || page.height <= 0) return false
  const indexes = linesOfBlock(page, block)
  if (indexes.length === 0 || indexes.length > 1) return false
  const index = indexes[0]
  const line = index === undefined ? undefined : page.lines[index]
  if (line === undefined) return false
  if (analysis.lines[index ?? -1]?.heading === true) return false
  const top = block.rect.y + block.rect.height
  const bottom = block.rect.y
  const topZone = page.height * 0.92
  const bottomZone = page.height * 0.085
  const inZone = top >= topZone || bottom <= bottomZone
  if (!inZone) return false
  if (Math.abs(line.fontSize - analysis.bodySize) > analysis.bodySize * 0.12) return false
  if (block.text.trim().length > 120) return false
  return true
}

/** Join unit texts into one paragraph block for compatible display. */
export function joinUnitTexts(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter((text) => text !== '')
    .join('\n')
}

export interface PageLineGap {
  index: number
  dyRatio: number
}

/** Diagnostic helper: centre-to-centre line spacing divided by the line's font size. */
export function lineSpacingRatios(
  page: ParsedPage,
  lineIndexes?: readonly number[],
): PageLineGap[] {
  const indexes = lineIndexes ?? page.lines.map((_, index) => index)
  const result: PageLineGap[] = []
  for (let position = 1; position < indexes.length; position += 1) {
    const previousIndex = indexes[position - 1]
    const currentIndex = indexes[position]
    if (previousIndex === undefined || currentIndex === undefined) continue
    const previous = page.lines[previousIndex]
    const current = page.lines[currentIndex]
    if (previous === undefined || current === undefined) continue
    const height = Math.min(previous.fontSize, current.fontSize) || 1
    const dy =
      (current.rect.y + current.rect.height / 2 - (previous.rect.y + previous.rect.height / 2)) /
      height
    result.push({ index: currentIndex, dyRatio: Math.abs(dy) })
  }
  return result
}
