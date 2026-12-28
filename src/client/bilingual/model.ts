/**
 * Column-aware reading model for the bilingual mirror page.
 *
 * PDF.js gives positioned text fragments, not paragraphs. This module turns
 * them into semantic blocks in reading order without copying pixels into the
 * translation layer: the right-hand page is typeset again as readable Chinese,
 * while figure/table regions are cropped from the original page separately.
 *
 * Coordinates are PDF viewport points at scale 1 with origin top-left. Text is
 * only sent to the model for blocks marked translatable; geometry and page
 * furniture never enter translation requests or caches.
 */

import {
  findFirstPageContentTop,
  isAbstractStart,
  isContactOrLinkLine,
  looksLikeProse,
  looksLikeSectionStart,
} from './first-page-meta.js'
import {
  associateTableCaptions,
  type BilingualTableCaptionRef,
  type BilingualTableLineEvidence,
  type BilingualTableRegion,
  detectTableRegions,
  isContinuationCaptionText,
  recognizeTableCaption,
  tableCaptionKind,
} from './table-regions.js'

export type {
  BilingualTableCaptionRef,
  BilingualTableLineEvidence,
  BilingualTableRegion,
} from './table-regions.js'

export const BILINGUAL_MODEL_VERSION = 'bilingual-page-v2'

export type BilingualBlockKind =
  | 'title'
  | 'meta'
  | 'heading'
  | 'paragraph'
  | 'caption'
  | 'formula'
  | 'figure'
  | 'table'

export type BilingualLane = 'full' | 'left' | 'right'

export interface BilingualRawItem {
  str: string
  transform: number[]
  width: number
  height: number
  fontName?: string
}

export interface BilingualRect {
  x: number
  y: number
  width: number
  height: number
}

export interface BilingualBlock {
  id: string
  kind: BilingualBlockKind
  lane: BilingualLane
  /** Normalized natural-language source (formula data stays as extracted). */
  text: string
  /** Bounds in unzoomed PDF viewport points, origin top-left. */
  x: number
  y: number
  width: number
  height: number
  /** Source font size in PDF points; presentation uses its own readable px. */
  fontSize: number
  fontWeight: number
  /** Position in the corrected page reading order. */
  order: number
  /** May be sent to the translator when references are enabled as needed. */
  translatable: boolean
  reference: boolean
  reason?: 'front-matter' | 'references' | 'formula-or-data'
  /** For a media block: the caption it belongs to. */
  captionId?: string
  /** Associative table metadata; never used to merge page crops. */
  tableRegionId?: string
  continued?: boolean
  continuationOf?: string
  continuedTo?: string
}

export interface BilingualPageModel {
  version: string
  page: number
  width: number
  height: number
  columns: 1 | 2
  bodyFontSize: number
  bodyFontName: string
  blocks: BilingualBlock[]
  /** Conservative table-region evidence, used by attachMedia. */
  tableRegions?: BilingualTableRegion[]
  /** Non-rendered line bounds so graphics can refine aligned table regions. */
  tableLines?: BilingualTableLineEvidence[]
}

/** Fractional drawing bounds from the PDF.js recorded graphics layer. */
export interface BilingualGraphicBox {
  x: number
  y: number
  width: number
  height: number
}

interface GlyphFragment {
  text: string
  x: number
  baseline: number
  top: number
  width: number
  right: number
  fontSize: number
  fontName: string
  lane: BilingualLane
}

interface DraftLine {
  parts: Array<{
    text: string
    x: number
    width: number
    right: number
    fontName: string
    fontSize: number
  }>
  sizes: number[]
  x: number
  right: number
  baseline: number
  fontSize: number
  fontName: string
  fontChars: Map<string, number>
  lane: BilingualLane
  top: number
  text: string
}

interface WorkingLine extends DraftLine {
  bottom: number
  height: number
}

const SENTENCE_END = /[.!?。！？;；:：]\s*$/
const CJK = /[\u3040-\u30ff\u3400-\u9fff]/
const CAPTION_START = /^(?:Figure|Fig\.?|Table)\s+[A-Z]?\d+\s*[.:：—-]/
const REFERENCES_HEADING = /^(?:\d+\.?\s*)?(?:References|Bibliography|参考文献)\s*$/i
const NUMBERED_HEADING =
  /^(?:\d+(?:\.\d+)*\.?\s+[A-Z][A-Za-z]|(?:Abstract|Introduction|Related Works?|Background|Preliminaries|Approach|Method(?:s|ology)?|Experiments?|Evaluation|Results?|Discussion|Limitations?|Conclusion(?:s)?|Future Work|Acknowledg(?:e)?ments?|Appendix|References|Bibliography)\b)/i
const ALL_CAPS_HEADING = /^[A-Z][A-Z0-9\s,&:—-]{3,}$/
const BULLET_START = /^(?:[•●▪◦‣–—-]|\d{1,2}[.)])\s+/
const REFERENCE_ENTRY =
  /^(?:\[\d{1,3}\]|\d{1,3}\.\s|[A-Z][A-Za-z'’.-]+,\s+(?:[A-Z]\.|[A-Z][a-z]+)|[A-Z][A-Za-z'’.-]+\s+et al\.)/

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
}

function charCount(text: string): number {
  return text.replace(/\s+/g, '').length
}

function isBodySized(size: number, body: number): boolean {
  return size >= body * 0.86 && size <= body * 1.13
}

function hasCjkBoundary(left: string, right: string): boolean {
  return CJK.test(left.at(-1) ?? '') || CJK.test(right[0] ?? '')
}

/** Join wrapped source lines while keeping break hyphens for the model. */
function joinWrappedLines(parts: readonly string[]): string {
  let value = ''
  for (const raw of parts) {
    const next = raw.replace(/\s+/g, ' ').trim()
    if (!next) continue
    if (!value) {
      value = next
      continue
    }
    if (/[A-Za-z0-9]-$/.test(value)) value += next
    else if (hasCjkBoundary(value, next)) value += next
    else value += ` ${next}`
  }
  return value
}

/**
 * Two columns are declared only when body-sized fragments actually occupy both
 * sides of the page centre. A one-column paper with a few right-aligned table
 * cells or captions must remain one column.
 */
function detectTwoColumns(
  fragments: readonly GlyphFragment[],
  pageWidth: number,
  pageHeight: number,
  bodySize: number,
  frontLimit: number,
  page: number,
): boolean {
  const mid = pageWidth / 2
  // Independent right-column lines tend to start at the same right margin.
  // Measure repeated starts rather than counting every right-aligned fragment:
  // a one-column paper has many continuation/right-aligned pieces but they do
  // not line up at a second column origin.
  const buckets = new Map<number, Set<number>>()
  for (const fragment of fragments) {
    if (!isBodySized(fragment.fontSize, bodySize)) continue
    if (page === 1 && fragment.top < frontLimit - 1) continue
    if (fragment.top < pageHeight * 0.075 || fragment.top > pageHeight * 0.93) continue
    if (!(fragment.x > mid && fragment.x < pageWidth * 0.86)) continue
    if (fragment.width > pageWidth * 0.46) continue
    const bucket = Math.round(fragment.x / 4)
    let rows = buckets.get(bucket)
    if (rows === undefined) {
      rows = new Set<number>()
      buckets.set(bucket, rows)
    }
    rows.add(Math.round(fragment.baseline))
  }
  for (const rows of buckets.values()) if (rows.size >= 3) return true
  return false
}

function bucketLane(
  fragment: GlyphFragment,
  twoColumns: boolean,
  pageWidth: number,
  isFrontMatter: boolean,
): BilingualLane {
  if (isFrontMatter || !twoColumns) return 'full'
  const mid = pageWidth / 2
  if (fragment.x >= mid - 2) return 'right'
  const crossesWide = fragment.x + fragment.width > mid + pageWidth * 0.055
  if (crossesWide) return 'full'
  return 'left'
}

function mergeFragmentsIntoLines(fragments: readonly GlyphFragment[]): WorkingLine[] {
  const byLane = new Map<BilingualLane, GlyphFragment[]>()
  for (const fragment of fragments) {
    const lane = fragment.lane
    const group = byLane.get(lane)
    if (group === undefined) byLane.set(lane, [fragment])
    else group.push(fragment)
  }
  const result: WorkingLine[] = []
  for (const [lane, group] of byLane) {
    group.sort((a, b) => a.baseline - b.baseline || a.x - b.x)
    const drafts: DraftLine[] = []
    for (const fragment of group) {
      let target: DraftLine | undefined
      for (let index = drafts.length - 1; index >= 0; index -= 1) {
        const candidate = drafts[index]!
        const size = Math.max(candidate.fontSize, fragment.fontSize)
        if (Math.abs(candidate.baseline - fragment.baseline) > size * 0.26) continue
        const gap = Math.max(fragment.x - candidate.right, candidate.x - fragment.right)
        if (gap > size * 1.65) continue
        target = candidate
        break
      }
      if (target === undefined) {
        drafts.push({
          parts: [
            {
              text: fragment.text,
              x: fragment.x,
              width: fragment.width,
              right: fragment.right,
              fontName: fragment.fontName,
              fontSize: fragment.fontSize,
            },
          ],
          sizes: [fragment.fontSize],
          x: fragment.x,
          right: fragment.right,
          baseline: fragment.baseline,
          fontSize: fragment.fontSize,
          fontName: fragment.fontName,
          fontChars: new Map([[fragment.fontName, charCount(fragment.text)]]),
          lane,
          top: fragment.top,
          text: '',
        })
      } else {
        target.parts.push({
          text: fragment.text,
          x: fragment.x,
          width: fragment.width,
          right: fragment.right,
          fontName: fragment.fontName,
          fontSize: fragment.fontSize,
        })
        target.sizes.push(fragment.fontSize)
        target.x = Math.min(target.x, fragment.x)
        target.right = Math.max(target.right, fragment.right)
        target.baseline =
          (target.baseline * target.parts.length + fragment.baseline) / (target.parts.length + 1)
        target.fontChars.set(
          fragment.fontName,
          (target.fontChars.get(fragment.fontName) ?? 0) + charCount(fragment.text),
        )
      }
    }
    for (const draft of drafts) {
      draft.parts.sort((a, b) => a.x - b.x)
      let text = ''
      let previous: DraftLine['parts'][number] | undefined
      for (const part of draft.parts) {
        const clean = part.text.replace(/\s+/g, ' ').trim()
        if (!clean) continue
        if (previous !== undefined) {
          const gap = part.x - previous.right
          const needsSpace =
            gap > Math.min(draft.fontSize, Math.max(1, part.width)) * 0.13 &&
            !hasCjkBoundary(text, clean)
          if (needsSpace) text += ' '
        }
        text += clean
        previous = part
      }
      draft.text = text.replace(/\s+/g, ' ').trim()
      if (!draft.text) continue
      let bestFont = draft.fontName
      let bestCount = -1
      for (const [name, count] of draft.fontChars) {
        if (count > bestCount) {
          bestCount = count
          bestFont = name
        }
      }
      draft.fontName = bestFont
      draft.fontSize = median(draft.sizes.filter((size) => size > 1))
      const top = draft.baseline - draft.fontSize * 0.86
      result.push({
        ...draft,
        top,
        bottom: top + draft.fontSize * 1.16,
        height: draft.fontSize * 1.16,
      })
    }
  }
  return result
}

/**
 * A full-width caption often begins with short runs in one lane and ends with
 * a run that crosses the gutter (for example "Figure 2." + the explanation).
 * Join same-baseline runs into that caption before role classification.
 */
function joinCaptionBands(lines: readonly WorkingLine[]): WorkingLine[] {
  const ordered = [...lines].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const consumed = new Set<WorkingLine>()
  for (const line of ordered) {
    if (consumed.has(line) || !CAPTION_START.test(line.text)) continue
    for (const candidate of ordered) {
      if (candidate === line || consumed.has(candidate)) continue
      // Two narrow table/figure captions can share a baseline in different
      // columns. Only join fragments; never swallow the other caption.
      if (CAPTION_START.test(candidate.text)) continue
      if (
        Math.abs(candidate.baseline - line.baseline) >
        Math.max(line.fontSize, candidate.fontSize) * 0.3
      ) {
        continue
      }
      if (candidate.x < line.right - 2) continue
      if (candidate.x - line.right > line.fontSize * 4) continue
      line.parts.push(...candidate.parts)
      line.right = Math.max(line.right, candidate.right)
      line.x = Math.min(line.x, candidate.x)
      line.text = `${line.text} ${candidate.text}`.trim()
      for (const [name, count] of candidate.fontChars) {
        line.fontChars.set(name, (line.fontChars.get(name) ?? 0) + count)
      }
      line.fontSize = median([line.fontSize, candidate.fontSize])
      consumed.add(candidate)
    }
  }
  return ordered.filter((line) => !consumed.has(line))
}

function captionMembers(lines: readonly WorkingLine[]): Set<WorkingLine> {
  const members = new Set<WorkingLine>()
  const ordered = [...lines].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  for (let index = 0; index < ordered.length; index += 1) {
    const line = ordered[index]
    if (line === undefined || !CAPTION_START.test(line.text)) continue
    members.add(line)
    let previous = line
    for (let nextIndex = index + 1; nextIndex < ordered.length; nextIndex += 1) {
      const next = ordered[nextIndex]
      if (next === undefined || next.lane !== line.lane) continue
      const gap = next.baseline - previous.baseline
      if (gap <= 0 || gap > Math.max(previous.fontSize, next.fontSize) * 1.74) break
      members.add(next)
      previous = next
    }
  }
  return members
}

function lineBoundaryBlock(line: WorkingLine, bodyFontName: string, bodySize: number): boolean {
  const compact = line.text.replace(/\s+/g, ' ').trim()
  if (!compact) return true
  if (CAPTION_START.test(compact)) return true
  return headingKind(compact, line.fontSize, bodySize, line.fontName, bodyFontName) !== undefined
}

function headingKind(
  text: string,
  fontSize: number,
  bodySize: number,
  fontName: string,
  bodyFontName: string,
): 'heading' | undefined {
  const compact = text.replace(/\s+/g, ' ').trim()
  if (!compact || compact.length > 180) return undefined
  if (CAPTION_START.test(compact)) return undefined
  if (SENTENCE_END.test(compact) && !/^Abstract[.:]?$/i.test(compact)) return undefined
  const ratio = fontSize / Math.max(1, bodySize)
  const words = compact.split(/\s+/).length
  if (ratio >= 1.14 && words <= 22) return 'heading'
  if (
    ratio >= 0.94 &&
    words <= 16 &&
    fontName !== bodyFontName &&
    (NUMBERED_HEADING.test(compact) || ALL_CAPS_HEADING.test(compact))
  ) {
    return 'heading'
  }
  return undefined
}

function makeBlock(
  kind: BilingualBlockKind,
  lane: BilingualLane,
  lines: readonly WorkingLine[],
  text: string,
  bodyFontName: string,
): Omit<BilingualBlock, 'id' | 'order' | 'reference' | 'translatable'> {
  const left = Math.min(...lines.map((line) => line.x))
  const top = Math.min(...lines.map((line) => line.top))
  const right = Math.max(...lines.map((line) => line.right))
  const bottom = Math.max(...lines.map((line) => line.bottom))
  const fontSize = median(lines.map((line) => line.fontSize))
  const bold =
    kind === 'title' ||
    kind === 'heading' ||
    (lines.length > 0 && lines.every((line) => line.fontName !== bodyFontName))
  return {
    kind,
    lane,
    text,
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
    fontSize,
    fontWeight: bold ? 700 : 400,
    ...(kind === 'meta' ? { reason: 'front-matter' as const } : {}),
    ...(kind === 'formula' ? { reason: 'formula-or-data' as const } : {}),
  }
}

type BilingualBlockDraft = Omit<BilingualBlock, 'id' | 'order' | 'reference' | 'translatable'>

function orderTwoColumns(
  top: readonly BilingualBlockDraft[],
  blocks: readonly BilingualBlockDraft[],
): BilingualBlockDraft[] {
  const left = blocks
    .filter((block) => block.lane === 'left')
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const right = blocks
    .filter((block) => block.lane === 'right')
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const full = blocks
    .filter((block) => block.lane === 'full')
    .sort((a, b) => a.y - b.y || a.x - b.x)
  const result = [...top]
  let li = 0
  let ri = 0
  for (const anchor of full) {
    while (li < left.length && left[li]!.y < anchor.y - 1) result.push(left[li++]!)
    while (ri < right.length && right[ri]!.y < anchor.y - 1) result.push(right[ri++]!)
    result.push(anchor)
  }
  while (li < left.length) result.push(left[li++]!)
  while (ri < right.length) result.push(right[ri++]!)
  return result
}

function blocksForLane(
  lines: readonly WorkingLine[],
  kindHint: 'caption' | 'heading' | 'paragraph',
): Array<{ lines: WorkingLine[]; kind: 'caption' | 'heading' | 'paragraph' }> {
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  if (kindHint === 'heading') return sorted.map((line) => ({ lines: [line], kind: 'heading' }))
  if (kindHint === 'caption') {
    const groups: Array<{ lines: WorkingLine[]; kind: 'caption' }> = []
    for (const line of sorted) {
      const previous = groups.at(-1)
      const last = previous?.lines.at(-1)
      if (previous !== undefined && last !== undefined) {
        const gap = line.baseline - last.baseline
        if (
          gap > 0 &&
          gap <= Math.max(last.fontSize, line.fontSize) * 1.74 &&
          !lineBoundaryBlock(line, '', 1)
        ) {
          previous.lines.push(line)
          continue
        }
      }
      groups.push({ lines: [line], kind: 'caption' })
    }
    return groups
  }
  const paragraphs: Array<{ lines: WorkingLine[]; kind: 'paragraph' }> = []
  for (const line of sorted) {
    let target = paragraphs.at(-1)
    if (target !== undefined) {
      const previous = target.lines.at(-1)!
      const gap = line.baseline - previous.baseline
      const size = Math.max(previous.fontSize, line.fontSize)
      const bullet = BULLET_START.test(line.text)
      const indented = line.x > previous.x + size * 0.65 && SENTENCE_END.test(previous.text)
      if (gap <= 0 || gap > size * 1.48 || bullet || indented) target = undefined
    }
    if (target === undefined) paragraphs.push({ lines: [line], kind: 'paragraph' })
    else target.lines.push(line)
  }
  return paragraphs
}

interface FormulaRowEvidence {
  total: number
  bodyChars: number
  bodyLetters: number
  totalLetters: number
  smallParts: number
  smallChars: number
}

function formulaRowEvidence(
  line: WorkingLine,
  bodyFontName: string,
  bodySize: number,
): FormulaRowEvidence {
  let total = 0
  let bodyChars = 0
  let bodyLetters = 0
  let totalLetters = 0
  let smallParts = 0
  let smallChars = 0
  for (const part of line.parts) {
    const compact = part.text.replace(/\s+/g, '')
    if (compact.length === 0) continue
    const letters = (compact.match(/[A-Za-z]/g) ?? []).length
    total += compact.length
    totalLetters += letters
    if (part.fontName === bodyFontName) {
      bodyChars += compact.length
      bodyLetters += letters
    }
    if (part.fontSize < bodySize * 0.86) {
      smallChars += compact.length
      smallParts += 1
    }
  }
  return { total, bodyChars, bodyLetters, totalLetters, smallParts, smallChars }
}

/** Letter-based operators and relation signs used by typeset formulas. */
const FORMULA_OPERATOR = /[=≈≃≤≥≠≡∝→←↔∑∏∫√∂∞±×÷·⋅∈∉⊂⊆∪∩^_|]/gu
const FORMULA_RELATION = /[=≈≃≤≥≠≡∝→←↔]/gu

function countSymbols(text: string, pattern: RegExp): number {
  pattern.lastIndex = 0
  let count = 0
  while (pattern.exec(text) !== null) count += 1
  return count
}

/**
 * A visual row is a display-formula seed only when it contains an equation
 * relation AND typeset mathematics is the dominant signal. Natural-language
 * rows that merely contain an inline formula keep their body words/font and
 * are deliberately rejected. No concrete PDF font names are hard-coded.
 */
function isFormulaSeed(line: WorkingLine, evidence: FormulaRowEvidence): boolean {
  if (evidence.total === 0 || evidence.total > 260) return false
  const compact = line.text.replace(/\s+/g, '')
  const nonBodyRatio = (evidence.total - evidence.bodyChars) / evidence.total
  const bodyCharsRatio = evidence.bodyChars / evidence.total
  const bodyLetterRatio =
    evidence.totalLetters === 0 ? 0 : evidence.bodyLetters / evidence.totalLetters
  if (bodyLetterRatio > 0.18 || bodyCharsRatio > 0.58) return false
  const relations = countSymbols(compact, FORMULA_RELATION)
  const operators = countSymbols(compact, FORMULA_OPERATOR)
  const mathTypography = nonBodyRatio >= 0.32 || evidence.smallChars >= 2
  if (relations > 0 && mathTypography) return true
  if (operators >= 2 && nonBodyRatio >= 0.55) return true
  // A lone superscript such as the "−6" in 10^−6 is a fragment of an inline
  // expression, not an independent display equation. Require a relation or
  // multiple operators before treating a standalone row as a seed.
  return false
}

/**
 * Neighbouring fragments of one display equation (a numerator, a denominator,
 * a limit, a lone summation) are often emitted as separate visual rows. They
 * have little or no body-font prose and are joined geometrically below.
 */
function isFormulaFragment(line: WorkingLine, evidence: FormulaRowEvidence): boolean {
  if (evidence.total === 0 || evidence.total > 260) return false
  const compact = line.text.replace(/\s+/g, '')
  const nonBodyRatio = (evidence.total - evidence.bodyChars) / evidence.total
  const bodyCharsRatio = evidence.bodyChars / evidence.total
  const bodyLetterRatio =
    evidence.totalLetters === 0 ? 0 : evidence.bodyLetters / evidence.totalLetters
  if (bodyLetterRatio > 0.18 || bodyCharsRatio > 0.58) return false
  if (nonBodyRatio >= 0.62) return true
  if (evidence.smallChars >= 1 && nonBodyRatio >= 0.35) return true
  return countSymbols(compact, FORMULA_OPERATOR) >= 1 && nonBodyRatio >= 0.55
}

function formulasCanJoin(left: WorkingLine, right: WorkingLine, bodySize: number): boolean {
  const baselineGap = Math.abs(left.baseline - right.baseline)
  // Two-line display equations (for example sin on one line and cos below)
  // are commonly separated by a little under two body lines.
  const verticalLimit = Math.max(bodySize * 1.8, Math.min(left.fontSize, right.fontSize) * 1.8)
  if (baselineGap > verticalLimit) return false
  // PDF.js emits wide math spacing as separate "lines" on the same baseline
  // (for example "log p..." begins ~60pt after the left-hand summand). Bridge
  // small gaps; the gutter between real table/page columns is wider than this.
  const gap = Math.max(left.x, right.x) - Math.min(left.right, right.right)
  return gap <= bodySize * 1.2
}

const EQUATION_TAG = /^[（([]\s*[A-Za-z]?\d+(?:\.\d+)?[a-z]?\s*[）)\]]$/i
const EQUATION_TAG_END =
  /(?:\(\s*[A-Za-z]?\d+(?:\.\d+)?[a-z]?\s*\)|（\s*[A-Za-z]?\d+(?:\.\d+)?[a-z]?\s*）|\[\s*[A-Za-z]?\d+(?:\.\d+)?[a-z]?\s*\])\s*$/i

/**
 * Unnumbered display math sits in its own vertical band. A fragment extracted
 * from an inline formula is still surrounded by normal prose lines within one
 * line-height, even when PDF.js emitted it as a separate "line". Requiring
 * extra separation on both sides rejects those inline fragments (and prose
 * hyper-parameters) while keeping isolated equations; a right-aligned equation
 * number is a separate strong anchor handled by the caller.
 */
function isVerticallyIsolatedMath(
  line: WorkingLine,
  lines: readonly WorkingLine[],
  bodySize: number,
  isMathRow: (candidate: WorkingLine) => boolean,
): boolean {
  let nearestAbove = Number.POSITIVE_INFINITY
  let nearestBelow = Number.POSITIVE_INFINITY
  for (const other of lines) {
    if (other === line || isMathRow(other)) continue
    if (other.text.trim() === '') continue
    const overlap = Math.min(line.right, other.right) - Math.max(line.x, other.x)
    const narrower = Math.max(1, Math.min(line.right - line.x, other.right - other.x))
    if (overlap < narrower * 0.2) continue
    if (other.baseline < line.baseline) {
      nearestAbove = Math.min(nearestAbove, line.baseline - other.baseline)
    } else if (other.baseline > line.baseline) {
      nearestBelow = Math.min(nearestBelow, other.baseline - line.baseline)
    } else {
      return false
    }
  }
  const minimumClearance = Math.max(bodySize * 1.35, line.fontSize * 1.35)
  return nearestAbove > minimumClearance && nearestBelow > minimumClearance
}

interface DisplayFormulaGroup {
  lines: WorkingLine[]
  x: number
  y: number
  width: number
  height: number
  text: string
}

/**
 * Detect whole display-equation regions before paragraphs are assembled.
 * Seeds need a relation/operator plus math typography; connected fragments
 * (numerators, denominators, scripts, equation tags) grow into the same group.
 * Returns the groups and every row consumed, so no equation fragment can leak
 * into a translated paragraph.
 */
function detectDisplayFormulaGroups(
  lines: readonly WorkingLine[],
  bodyFontName: string,
  bodySize: number,
  pageWidth: number,
  pageHeight: number,
): { groups: DisplayFormulaGroup[]; consumed: Set<WorkingLine> } {
  const evidence = new Map<WorkingLine, FormulaRowEvidence>()
  const seeds = new Set<WorkingLine>()
  const candidates: WorkingLine[] = []
  for (const line of lines) {
    if (!line.text.trim() || CAPTION_START.test(line.text)) continue
    evidence.set(line, formulaRowEvidence(line, bodyFontName, bodySize))
  }
  const isMathRow = (line: WorkingLine): boolean => {
    const row = evidence.get(line)
    if (row === undefined) return false
    return (
      (line.fontSize >= bodySize * 0.86 && isFormulaSeed(line, row)) || isFormulaFragment(line, row)
    )
  }
  for (const line of lines) {
    const row = evidence.get(line)
    if (row === undefined) continue
    // Tiny diagram labels/embedded code use math-like glyphs but are not a
    // display equation of the article. A seed's main run must be body-sized.
    const mathRow = line.fontSize >= bodySize * 0.86 && isFormulaSeed(line, row)
    const anchor = EQUATION_TAG_END.test(line.text.trim())
    const seed = mathRow && (anchor || isVerticallyIsolatedMath(line, lines, bodySize, isMathRow))
    if (seed) seeds.add(line)
    if (mathRow || isFormulaFragment(line, row)) candidates.push(line)
  }
  const consumed = new Set<WorkingLine>()
  const groups: DisplayFormulaGroup[] = []
  const visited = new Set<WorkingLine>()
  const satellites = new Set<WorkingLine>()
  for (const start of candidates) {
    if (visited.has(start)) continue
    const component: WorkingLine[] = []
    const stack = [start]
    visited.add(start)
    let hasSeed = false
    while (stack.length > 0) {
      const current = stack.pop()!
      component.push(current)
      if (seeds.has(current)) hasSeed = true
      for (const next of candidates) {
        if (visited.has(next) || !formulasCanJoin(current, next, bodySize)) continue
        visited.add(next)
        stack.push(next)
      }
    }
    if (!hasSeed) continue
    const members = [...component]
    const joined = new Set(component)
    // Absorb tiny pieces that sit inside the assembled formula but have only
    // body-font punctuation/digits (for example a trailing comma or equation
    // number). Candidate rows from another seed are never stolen here.
    let expanded = true
    while (expanded) {
      expanded = false
      const left = Math.min(...members.map((line) => line.x))
      const right = Math.max(...members.map((line) => line.right))
      const firstBaseline = Math.min(...members.map((line) => line.baseline))
      const lastBaseline = Math.max(...members.map((line) => line.baseline))
      const verticalReach = bodySize * 0.55
      const horizontalPad = bodySize * 0.65
      for (const line of lines) {
        // A non-seed fragment (for example a detached math ")" emitted as
        // its own tiny candidate row) may sit just outside the graph bridge.
        // Absorb it when it is punctuation of this formula; never steal a
        // different seeded equation component.
        if (joined.has(line) || satellites.has(line) || seeds.has(line)) continue
        const compact = line.text.replace(/\s+/g, '')
        if (compact.length === 0 || compact.length > 16) continue
        if (
          line.baseline < firstBaseline - verticalReach ||
          line.baseline > lastBaseline + verticalReach
        ) {
          continue
        }
        const inside = line.x >= left - horizontalPad && line.right <= right + horizontalPad
        const rightGap = line.x - right
        const leftGap = left - line.right
        const delimiterOnly = /^[()[\]{}|.,;:]+$/.test(compact) && compact.length <= 12
        const delimiter =
          delimiterOnly &&
          ((rightGap >= -bodySize && rightGap <= bodySize * 3) ||
            (leftGap >= -bodySize && leftGap <= bodySize * 3))
        const tag =
          EQUATION_TAG.test(compact) &&
          rightGap >= -bodySize * 1.5 &&
          rightGap <= pageWidth * 0.28 &&
          line.x > (left + right) / 2
        if (!inside && !delimiter && !tag) continue
        members.push(line)
        joined.add(line)
        satellites.add(line)
        expanded = true
      }
    }
    const ordered = [...members].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
    const padX = Math.max(1.5, bodySize * 0.22)
    const padY = Math.max(2, bodySize * 0.32)
    const left = Math.min(...ordered.map((line) => line.x))
    const right = Math.max(...ordered.map((line) => line.right))
    const top = Math.min(...ordered.map((line) => line.top))
    const bottom = Math.max(...ordered.map((line) => line.bottom))
    const x = Math.max(0, left - padX)
    const y = Math.max(0, top - padY)
    const rightEdge = Math.min(pageWidth, right + padX)
    const bottomEdge = Math.min(pageHeight, bottom + padY)
    if (rightEdge - x < 2 || bottomEdge - y < 2) continue
    for (const line of ordered) consumed.add(line)
    groups.push({
      lines: ordered,
      x,
      y,
      width: Math.max(1, rightEdge - x),
      height: Math.max(1, bottomEdge - y),
      text: ordered.map((line) => line.text).join(' '),
    })
  }
  return { groups, consumed }
}

/**
 * Build one page of semantic blocks. The function is pure and deterministic;
 * malformed glyph runs are ignored rather than guessed into columns.
 */
export function buildBilingualModel(input: {
  page: number
  width: number
  height: number
  items: readonly BilingualRawItem[]
}): BilingualPageModel {
  const { page, width, height } = input
  if (!(width > 0) || !(height > 0)) {
    return {
      version: BILINGUAL_MODEL_VERSION,
      page,
      width: Math.max(1, width),
      height: Math.max(1, height),
      columns: 1,
      bodyFontSize: 10,
      bodyFontName: '',
      blocks: [],
    }
  }

  const preliminary: Array<{
    text: string
    x: number
    baseline: number
    width: number
    fontSize: number
    fontName: string
  }> = []
  for (const item of input.items) {
    if (typeof item.str !== 'string') continue
    const text = item.str.replace(/\s+/g, ' ').trim()
    if (!text || !Array.isArray(item.transform) || item.transform.length < 6) continue
    const [, , , , e, f] = item.transform as [number, number, number, number, number, number]
    if (![e, f, item.width, item.height].every(Number.isFinite)) continue
    const fontSize = Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0)
    if (!(fontSize > 1) || !(item.width > 0)) continue
    preliminary.push({
      text,
      x: e,
      baseline: f,
      width: item.width,
      fontSize,
      fontName: item.fontName ?? '',
    })
  }
  if (preliminary.length === 0) {
    return {
      version: BILINGUAL_MODEL_VERSION,
      page,
      width,
      height,
      columns: 1,
      bodyFontSize: 10,
      bodyFontName: '',
      blocks: [],
    }
  }

  // Body size = character-weighted mode. Figure panels add hundreds of short
  // labels of many sizes; a mean/median is dragged around by them, while the
  // body face carries most characters on the page.
  const charsBySize = new Map<number, number>()
  const weightsByFont = new Map<string, number>()
  for (const fragment of preliminary) {
    const top = fragment.baseline - fragment.fontSize * 0.86
    if (top < height * 0.075 || top > height * 0.935) continue
    const key = Math.round(fragment.fontSize * 10) / 10
    charsBySize.set(key, (charsBySize.get(key) ?? 0) + charCount(fragment.text))
  }
  let bodyFontSize = median(preliminary.map((f) => f.fontSize))
  let sizeChars = -1
  for (const [size, chars] of charsBySize) {
    if (chars > sizeChars) {
      sizeChars = chars
      bodyFontSize = size
    }
  }
  for (const fragment of preliminary) {
    const top = fragment.baseline - fragment.fontSize * 0.86
    if (top < height * 0.075 || top > height * 0.935) continue
    if (!isBodySized(fragment.fontSize, bodyFontSize)) continue
    weightsByFont.set(
      fragment.fontName,
      (weightsByFont.get(fragment.fontName) ?? 0) + charCount(fragment.text),
    )
  }
  let bodyFontName = ''
  let fontCount = -1
  for (const [name, count] of weightsByFont) {
    if (count > fontCount) {
      fontCount = count
      bodyFontName = name
    }
  }

  const provisional: GlyphFragment[] = preliminary.map((fragment) => ({
    ...fragment,
    right: fragment.x + fragment.width,
    top: fragment.baseline - fragment.fontSize * 0.86,
    lane: 'full',
  }))
  // First-page front matter ends where the first content row starts: an
  // explicit Abstract heading, a section heading, or the first prose line.
  // The provisional all-full lane merge is only used to read the top-of-page
  // rows; real lanes are assigned afterwards from the detected boundary.
  let frontLimit = 0
  if (page === 1) {
    const previewLines = mergeFragmentsIntoLines(provisional)
    frontLimit =
      findFirstPageContentTop(previewLines, {
        width,
        height,
        bodyFontSize,
        bodyFontName,
        isHeading: (candidate) =>
          headingKind(
            candidate.text,
            candidate.fontSize,
            bodyFontSize,
            candidate.fontName,
            bodyFontName,
          ) !== undefined,
      }) ?? height * 0.24
  }
  const twoColumns = detectTwoColumns(provisional, width, height, bodyFontSize, frontLimit, page)
  const fragments: GlyphFragment[] = provisional.map((fragment) => ({
    ...fragment,
    lane: bucketLane(fragment, twoColumns, width, page === 1 && fragment.top < frontLimit - 1),
  }))
  const mergedLines = joinCaptionBands(mergeFragmentsIntoLines(fragments))
  // Display equations are a separate reading role. Identify the complete
  // geometric group before paragraphs form, so fractions/limits/number tags
  // cannot leak into prose translation as disconnected fragments.
  const formulaDetection = detectDisplayFormulaGroups(
    mergedLines,
    bodyFontName,
    bodyFontSize,
    width,
    height,
  )

  const contentLines: WorkingLine[] = []
  for (const line of mergedLines) {
    if (!line.text) continue
    if (formulaDetection.consumed.has(line)) continue
    if (CAPTION_START.test(line.text)) {
      const mid = width / 2
      // Only a caption that starts on the left half AND crosses the gutter is
      // page-wide. A right-column table caption also ends beyond the gutter
      // but must stay in the right column.
      if (line.x < mid - width * 0.08 && line.right > mid + width * 0.055) line.lane = 'full'
    }
    // Glyph runs that belong to a figure's embedded labels are much smaller
    // than body copy; they stay in the original-art crop, not in the article.
    if (line.fontSize < bodyFontSize * 0.78) continue
    const compact = line.text.trim()
    if (!compact) continue
    if (/^\d{1,4}$/.test(compact) && (line.top > height * 0.9 || line.top < height * 0.075))
      continue
    const atTop = line.top < height * 0.075
    const atBottom =
      line.top > height * 0.905 ||
      line.baseline > height * 0.955 ||
      (line.top > height * 0.889 && line.fontSize < bodyFontSize * 0.94)
    if ((atTop || atBottom) && line.fontSize <= bodyFontSize * 1.06) continue
    contentLines.push(line)
  }

  // Bare table labels (`Table 2`, `Table S11`, `Table 2 (continued)`) need
  // independent typography/geometry evidence; prose mentions are left alone.
  const tableLines: BilingualTableLineEvidence[] = contentLines.map((line) => ({
    text: line.text,
    x: line.x,
    right: line.right,
    baseline: line.baseline,
    top: line.top,
    bottom: line.bottom,
    fontSize: line.fontSize,
    fontName: line.fontName,
    lane: line.lane,
  }))
  const preliminaryTableRegions = detectTableRegions({
    page,
    width,
    height,
    bodyFontSize,
    bodyFontName,
    columns: twoColumns ? 2 : 1,
    lines: tableLines,
  })
  const noPunctuationCaptions = new Map<WorkingLine, 'bare-label' | 'continued-label'>()
  for (let index = 0; index < contentLines.length; index += 1) {
    const line = contentLines[index]
    const evidence = tableLines[index]
    if (line === undefined || evidence === undefined) continue
    const decision = recognizeTableCaption(evidence, {
      width,
      height,
      bodyFontSize,
      bodyFontName,
      columns: twoColumns ? 2 : 1,
      lines: tableLines,
      regions: preliminaryTableRegions,
    })
    if (decision !== undefined) noPunctuationCaptions.set(line, decision.kind)
  }

  const bodyBlocks: BilingualBlockDraft[] = []
  const consumed = new Set<WorkingLine>()

  // 1) Title: largest centered full-width run on page 1.
  if (page === 1) {
    const titlePool = contentLines.filter(
      (line) =>
        line.lane === 'full' &&
        !noPunctuationCaptions.has(line) &&
        line.top < height * 0.4 &&
        line.fontSize >= bodyFontSize * 1.3 &&
        line.text.length >= 5,
    )
    if (titlePool.length > 0) {
      const maxTitle = Math.max(...titlePool.map((line) => line.fontSize))
      const titleLines = titlePool
        .filter((line) => line.fontSize >= maxTitle * 0.9)
        .sort((a, b) => a.baseline - b.baseline || a.x - b.x)
      for (const line of titleLines) consumed.add(line)
      const text = joinWrappedLines(titleLines.map((line) => line.text))
      bodyBlocks.push(makeBlock('title', 'full', titleLines, text, bodyFontName))
    }
  }

  // 2) Page-1 author/affiliation/link lines: readable original metadata; never sent.
  if (page === 1) {
    const reservedCaptions = captionMembers(contentLines)
    for (const caption of noPunctuationCaptions.keys()) reservedCaptions.add(caption)
    const titleTop = bodyBlocks.find((block) => block.kind === 'title')?.y
    const isClearContent = (line: WorkingLine): boolean =>
      isAbstractStart(line.text) || looksLikeSectionStart(line.text) || looksLikeProse(line.text)
    const eligibleMeta = contentLines
      .filter((line) => {
        if (consumed.has(line) || reservedCaptions.has(line) || CAPTION_START.test(line.text)) {
          return false
        }
        // Cover notices above the article title (license boilerplate, journal
        // banners, arXiv stamps) are readable metadata, never article prose.
        if (titleTop !== undefined && line.top < titleTop - 1) return true
        // Above the first content line, every non-content row is front matter:
        // author names, affiliations, emails, links or a subtitle.
        if (line.top < frontLimit - 1) return !isClearContent(line)
        // Below it only a self-identifying contact/link line stays metadata.
        // A prose sentence that merely mentions a URL or email is translated.
        return isContactOrLinkLine(line.text)
      })
      .sort((a, b) => a.baseline - b.baseline || a.x - b.x)
    const metaLines = eligibleMeta
    for (const line of metaLines) {
      consumed.add(line)
      bodyBlocks.push(makeBlock('meta', line.lane, [line], line.text, bodyFontName))
    }
  }

  // 3) Captions per lane, including continuation lines directly beneath them.
  for (const lane of ['full', 'left', 'right'] as const) {
    const laneLines = contentLines
      .filter((line) => !consumed.has(line) && line.lane === lane)
      .sort((a, b) => a.baseline - b.baseline || a.x - b.x)
    for (let index = 0; index < laneLines.length; index += 1) {
      const line = laneLines[index]!
      const bareCaption = noPunctuationCaptions.get(line)
      if (!CAPTION_START.test(line.text) && bareCaption === undefined) continue
      const caption = [line]
      consumed.add(line)
      if (bareCaption !== undefined) {
        bodyBlocks.push(makeBlock('caption', lane, caption, line.text.trim(), bodyFontName))
        continue
      }
      let previous = line
      for (let nextIndex = index + 1; nextIndex < laneLines.length; nextIndex += 1) {
        const next = laneLines[nextIndex]!
        if (consumed.has(next)) continue
        const gap = next.baseline - previous.baseline
        if (
          gap <= 0 ||
          gap > Math.max(previous.fontSize, next.fontSize) * 1.74 ||
          lineBoundaryBlock(next, bodyFontName, bodyFontSize)
        ) {
          break
        }
        caption.push(next)
        consumed.add(next)
        previous = next
      }
      const text = joinWrappedLines(caption.map((item) => item.text))
      bodyBlocks.push(makeBlock('caption', lane, caption, text, bodyFontName))
    }
  }

  // 4) Remaining lines -> headings / paragraphs, independently within each lane.
  for (const lane of ['full', 'left', 'right'] as const) {
    const laneLines = contentLines.filter((line) => !consumed.has(line) && line.lane === lane)
    const headingLines: WorkingLine[] = []
    const proseLines: WorkingLine[] = []
    for (const line of laneLines) {
      if (headingKind(line.text, line.fontSize, bodyFontSize, line.fontName, bodyFontName)) {
        headingLines.push(line)
      } else {
        proseLines.push(line)
      }
    }
    for (const group of blocksForLane(headingLines, 'heading')) {
      const line = group.lines[0]!
      bodyBlocks.push(makeBlock('heading', lane, [line], line.text.trim(), bodyFontName))
    }
    for (const group of blocksForLane(proseLines, 'paragraph')) {
      const text = joinWrappedLines(group.lines.map((line) => line.text))
      bodyBlocks.push(makeBlock('paragraph', lane, group.lines, text, bodyFontName))
    }
  }

  // Display equations remain original page pixels. They are not sent to the
  // translation model and never re-typeset from lossy PDF text operators.
  for (const group of formulaDetection.groups) {
    let lane: BilingualLane = 'full'
    if (twoColumns) {
      const mid = width / 2
      const spansPage = group.x < mid - width * 0.08 && group.x + group.width > mid + width * 0.055
      if (!spansPage) lane = group.x + group.width / 2 >= mid ? 'right' : 'left'
    }
    bodyBlocks.push({
      kind: 'formula',
      lane,
      text: group.text,
      x: group.x,
      y: group.y,
      width: group.width,
      height: group.height,
      fontSize: bodyFontSize,
      fontWeight: 400,
      reason: 'formula-or-data',
    })
  }

  // Title precedes metadata on page 1; all other full-width top items retain y.
  const titleBlocks = bodyBlocks.filter((block) => block.kind === 'title')
  // Only front-matter metadata above the first content line is hoisted below
  // the title. A contact/link line further down the page (for example an email
  // footnote after the abstract) keeps its reading lane and reading position.
  const isFrontMeta = (block: BilingualBlockDraft): boolean =>
    block.kind === 'meta' && block.y < frontLimit - 1
  const frontMetaBlocks = bodyBlocks.filter(isFrontMeta).sort((a, b) => a.y - b.y || a.x - b.x)
  const flow = bodyBlocks.filter((block) => block.kind !== 'title' && !isFrontMeta(block))
  let ordered: BilingualBlockDraft[]
  if (twoColumns) {
    ordered = orderTwoColumns([...titleBlocks, ...frontMetaBlocks], flow)
  } else {
    // A single-column page reads top-to-bottom regardless of role; keeping
    // role buckets would move equations/captions away from their context.
    ordered = [
      ...titleBlocks,
      ...frontMetaBlocks,
      ...[...flow].sort((a, b) => a.y - b.y || a.x - b.x),
    ]
  }

  // Reference continuation pages often omit the heading. Treat a page whose
  // body is dominated by year-bearing citation entries as references.
  const proseBlocks = ordered.filter((block) => block.kind === 'paragraph')
  const referenceHeavy =
    proseBlocks.length >= 4 &&
    proseBlocks.filter((block) => REFERENCE_ENTRY.test(block.text)).length / proseBlocks.length >=
      0.5
  let inReferences = false
  let charOffset = 0
  let formulaIndex = 0
  const blocks: BilingualBlock[] = ordered.map((block, order) => {
    if (block.kind === 'heading' && REFERENCES_HEADING.test(block.text.trim())) {
      inReferences = true
    } else if (block.kind !== 'heading' && block.kind !== 'formula') {
      if (inReferences || (referenceHeavy && block.kind === 'paragraph')) inReferences = true
    }
    const isReference = inReferences && block.kind === 'paragraph'
    const translatable = !isReference
      ? block.kind === 'title' ||
        block.kind === 'heading' ||
        block.kind === 'paragraph' ||
        block.kind === 'caption'
      : true
    // Formula images get their own namespace and do not advance charOffset:
    // every surviving prose block keeps the v1 id and can reuse its cached
    // translation when only its neighbouring formula was removed from text.
    const id =
      block.kind === 'formula' ? `p${page}-formula-${++formulaIndex}` : `p${page}-b${charOffset}`
    if (block.kind !== 'formula') charOffset += Math.max(1, charCount(block.text))
    return {
      ...block,
      id,
      order,
      translatable,
      reference: isReference,
      ...(isReference ? { reason: 'references' as const } : {}),
    }
  })

  return {
    version: BILINGUAL_MODEL_VERSION,
    page,
    width,
    height,
    columns: twoColumns ? 2 : 1,
    bodyFontSize,
    bodyFontName,
    blocks,
    ...(preliminaryTableRegions.length > 0
      ? { tableRegions: preliminaryTableRegions, tableLines }
      : {}),
  }
}

/**
 * Recognize and place figure/table art from recorded PDF drawing bounds.
 * Caption anchors are semantic (caption text already classified); rectangles
 * only select which original pixels to show in the mirror, never position
 * translated sentences or feed back into source text.
 */
export function attachMedia(
  model: BilingualPageModel,
  graphics: readonly BilingualGraphicBox[] | undefined,
): BilingualPageModel {
  const boxes = (graphics ?? [])
    .filter((box) => [box.x, box.y, box.width, box.height].every(Number.isFinite))
    .map((box) => ({
      left: box.x * model.width,
      top: box.y * model.height,
      right: (box.x + box.width) * model.width,
      bottom: (box.y + box.height) * model.height,
    }))
    .filter((box) => box.right - box.left > 0.35 && box.bottom - box.top > 0.35)
    .filter(
      (box) =>
        ((box.right - box.left) * (box.bottom - box.top)) / (model.width * model.height) < 0.36,
    )
  const detectedRegions = detectTableRegions({
    page: model.page,
    width: model.width,
    height: model.height,
    bodyFontSize: model.bodyFontSize,
    bodyFontName: model.bodyFontName,
    columns: model.columns,
    lines: model.tableLines ?? [],
    graphics,
  })
  const regions: BilingualTableRegion[] =
    detectedRegions.length > 0 || model.tableLines !== undefined
      ? detectedRegions
      : (model.tableRegions ?? []).map((region) => ({ ...region }))
  if (boxes.length === 0 && regions.length === 0) return model

  const originalCaptions = model.blocks.filter((block) => block.kind === 'caption')
  const promotionCandidates = model.blocks.filter((block) => {
    if (block.kind !== 'paragraph' && block.kind !== 'heading') return false
    const kind = tableCaptionKind(block.text)
    return kind === 'bare-label' || kind === 'continued-label'
  })
  const captionRefs: BilingualTableCaptionRef[] = [...originalCaptions, ...promotionCandidates].map(
    (block) => ({
      id: block.id,
      text: block.text,
      x: block.x,
      y: block.y,
      width: block.width,
      height: block.height,
      lane: block.lane,
    }),
  )
  const associations = associateTableCaptions(captionRefs, regions, {
    bodyFontSize: model.bodyFontSize,
  })
  const associationByCaption = new Map(associations.map((item) => [item.captionId, item]))
  const promoted = new Map<string, BilingualBlock>()
  for (const candidate of promotionCandidates) {
    if (!associationByCaption.has(candidate.id)) continue
    promoted.set(candidate.id, { ...candidate, kind: 'caption' })
  }
  const nonCaptions = model.blocks.filter(
    (block) => block.kind !== 'caption' && !promoted.has(block.id),
  )
  const media: Array<{ block: BilingualBlock; placement: 'before' | 'after' }> = []
  const covered = new Set<string>()
  let figureCount = 0
  let tableCount = 0
  for (const rawCaption of model.blocks) {
    if (rawCaption.kind !== 'caption' && !promoted.has(rawCaption.id)) continue
    const caption = promoted.get(rawCaption.id) ?? rawCaption
    const isTable = /^\s*Table\b/i.test(caption.text)
    const captionTop = caption.y
    const captionBottom = caption.y + caption.height
    const previousBottom = Math.max(
      0,
      ...nonCaptions
        .filter((block) => block.y + block.height <= captionTop + 2)
        .map((block) => block.y + block.height),
    )
    const nextTop = Math.min(
      model.height,
      ...nonCaptions.filter((block) => block.y >= captionBottom - 2).map((block) => block.y),
    )
    const inBand = (topLimit: number, bottomLimit: number) =>
      boxes.filter((box) => {
        const cy = (box.top + box.bottom) / 2
        return (
          cy > topLimit &&
          cy < bottomLimit &&
          box.left < caption.x + caption.width + 4 &&
          box.right > caption.x - 4
        )
      })
    let selected:
      | {
          left: number
          top: number
          right: number
          bottom: number
          placement: 'before' | 'after'
          region?: BilingualTableRegion
        }
      | undefined
    const association = isTable ? associationByCaption.get(caption.id) : undefined
    if (association !== undefined) {
      const region = regions.find((candidate) => candidate.id === association.regionId)
      if (region !== undefined && region.tableBlockId === undefined) {
        const left = Math.max(0, region.x)
        let top = Math.max(0, region.y)
        const right = Math.min(model.width, region.x + region.width)
        let bottom = Math.min(model.height, region.y + region.height)
        const placement: 'before' | 'after' = association.placement === 'above' ? 'after' : 'before'
        // Keep source caption pixels out of the original table crop.
        if (placement === 'before') bottom = Math.min(bottom, captionTop - 0.5)
        else top = Math.max(top, captionBottom + 0.5)
        const width = right - left
        const boxHeight = bottom - top
        if (width >= Math.max(24, model.width * 0.1) && boxHeight >= 18) {
          selected = { left, top, right, bottom, placement, region }
        }
      }
    }
    if (selected === undefined) {
      // Ruled tables are delimited by their horizontal rules. Selecting those
      // rules avoids mistake from table cells becoming ordinary text blocks:
      // the union spans every row, including rows between two rules.
      const tableRules: Array<{ left: number; top: number; right: number; bottom: number }> = []
      if (isTable) {
        const candidates = boxes
          .filter((box) => {
            const width = box.right - box.left
            const height = box.bottom - box.top
            return (
              box.top >= captionBottom - 2 &&
              width >= caption.width * 0.45 &&
              width <= caption.width * 1.25 &&
              height <= model.bodyFontSize * 1.2 &&
              box.left < caption.x + caption.width + 8 &&
              box.right > caption.x - 8
            )
          })
          .sort((a, b) => a.top - b.top)
        const cluster: Array<{ left: number; top: number; right: number; bottom: number }> = []
        let clusterBottom = -Infinity
        const maxGap = Math.max(48, model.bodyFontSize * 7)
        for (const rule of candidates) {
          if (cluster.length > 0 && rule.top - clusterBottom > maxGap) break
          cluster.push(rule)
          clusterBottom = Math.max(clusterBottom, rule.bottom)
        }
        if (cluster.length >= 2) tableRules.push(...cluster)
      }
      let band =
        tableRules.length >= 2
          ? tableRules
          : isTable
            ? inBand(captionBottom - 2, nextTop + 2)
            : inBand(previousBottom - 2, captionTop + 2)
      let placement: 'before' | 'after' = isTable ? 'after' : 'before'
      if (band.length === 0 || (tableRules.length >= 2 && tableRules === band)) {
        // Ruled tables already have their exact region; only unruled tables need
        // the generic look-above fallback.
        if (tableRules.length >= 2) {
          // keep band
        } else {
          band = isTable
            ? inBand(previousBottom - 2, captionTop + 2)
            : inBand(captionBottom - 2, nextTop + 2)
          placement = isTable ? 'before' : 'after'
        }
      }
      if (band.length === 0) continue
      const pad = 1.5
      const left = Math.max(0, Math.min(...band.map((box) => box.left)) - pad)
      let top = Math.max(0, Math.min(...band.map((box) => box.top)) - pad)
      const right = Math.min(model.width, Math.max(...band.map((box) => box.right)) + pad)
      let bottom = Math.min(model.height, Math.max(...band.map((box) => box.bottom)) + pad)
      // A drawing box can cross the caption baseline. The translated caption is
      // emitted separately, so never include its original glyphs in the crop.
      if (placement === 'before') bottom = Math.min(bottom, captionTop - 0.5)
      else top = Math.max(top, captionBottom + 0.5)
      if (right - left < model.width * 0.15 || bottom - top < 18) continue
      selected = { left, top, right, bottom, placement }
    }
    const { left, top, right, bottom, placement, region } = selected
    const width = right - left
    const boxHeight = bottom - top
    const id = isTable
      ? `p${model.page}-table-${++tableCount}`
      : `p${model.page}-figure-${++figureCount}`
    const continued = isTable && isContinuationCaptionText(caption.text)
    media.push({
      placement,
      block: {
        id,
        kind: isTable ? 'table' : 'figure',
        lane: caption.lane,
        text: '',
        x: left,
        y: top,
        width,
        height: boxHeight,
        fontSize: 0,
        fontWeight: 400,
        order: 0,
        translatable: false,
        reference: false,
        captionId: caption.id,
        ...(region === undefined ? {} : { tableRegionId: region.id }),
        ...(continued ? { continued: true } : {}),
      },
    })
    if (region !== undefined) {
      region.captionId = caption.id
      region.captionText = caption.text
      region.tableBlockId = id
      region.continued = continued
    }
    for (const block of nonCaptions) {
      const cx = block.x + block.width / 2
      const cy = block.y + block.height / 2
      if (cx >= left - 2 && cx <= right + 2 && cy >= top - 2 && cy <= bottom + 2) {
        covered.add(block.id)
      }
    }
  }
  if (media.length === 0) return model
  const ordered: BilingualBlock[] = []
  const before = new Map<string, BilingualBlock[]>()
  const after = new Map<string, BilingualBlock[]>()
  for (const item of media) {
    const map = item.placement === 'before' ? before : after
    const key = item.block.captionId ?? ''
    const list = map.get(key)
    if (list === undefined) map.set(key, [item.block])
    else list.push(item.block)
  }
  for (const block of model.blocks) {
    if (covered.has(block.id)) continue
    for (const item of before.get(block.id) ?? []) ordered.push(item)
    ordered.push(promoted.get(block.id) ?? block)
    for (const item of after.get(block.id) ?? []) ordered.push(item)
  }
  return {
    ...model,
    blocks: ordered.map((block, order) => ({ ...block, order })),
    ...(regions.length > 0 ? { tableRegions: regions } : {}),
  }
}

/** Bounded wait for painted media/graphics before translating determinable text. */
export const MEDIA_FALLBACK_GRACE_MS = 800

export type BilingualMediaMode = 'extracting' | 'waiting' | 'ready' | 'fallback'

export interface BilingualMediaPlan {
  mode: BilingualMediaMode
  displayModel?: BilingualPageModel
  /** True only when translation proceeds before all media is available. */
  degraded: boolean
}

/**
 * T01: keep the existing "wait for media, then send only final visible blocks"
 * path when graphics and the painted canvas are ready. When they are missing,
 * waiting stays side-effect free; after the bounded grace the same base model
 * is attachable from text evidence alone so prose/captions can translate first
 * and graphics arriving later only refine the visible block set (stable IDs).
 */
export function planBilingualMedia(input: {
  model?: BilingualPageModel
  graphics?: readonly BilingualGraphicBox[]
  hasSourceCanvas: boolean
  fallbackElapsed: boolean
}): BilingualMediaPlan {
  if (input.model === undefined) return { mode: 'extracting', degraded: false }
  const mediaReady = input.graphics !== undefined && input.hasSourceCanvas
  if (mediaReady) {
    return {
      mode: 'ready',
      displayModel: attachMedia(input.model, input.graphics),
      degraded: false,
    }
  }
  if (input.fallbackElapsed) {
    return {
      mode: 'fallback',
      displayModel: attachMedia(input.model, input.graphics ?? []),
      degraded: true,
    }
  }
  return {
    mode: 'waiting',
    displayModel: attachMedia(input.model, input.graphics),
    degraded: false,
  }
}

export interface BilingualSourceUnit {
  id: string
  kind: 'title' | 'heading' | 'body' | 'caption'
  text: string
}

/** Text blocks eligible for the translation RPC in reading order. */
export function bilingualSourceUnits(
  model: BilingualPageModel,
  includeReferences = false,
): BilingualSourceUnit[] {
  return model.blocks
    .filter((block) => block.translatable && block.text.trim().length > 0)
    .filter((block) => includeReferences || !block.reference)
    .map((block) => ({
      id: block.id,
      kind:
        block.kind === 'title'
          ? 'title'
          : block.kind === 'heading'
            ? 'heading'
            : block.kind === 'caption'
              ? 'caption'
              : 'body',
      text: block.text,
    }))
}
