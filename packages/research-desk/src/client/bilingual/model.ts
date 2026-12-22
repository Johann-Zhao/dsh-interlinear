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

export const BILINGUAL_MODEL_VERSION = 'bilingual-page-v1'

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
  parts: Array<{ text: string; x: number; width: number; right: number; fontName: string }>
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
const MATH_SIGNAL = /[=+−×÷≈≤≥∑∏∫√∂∞±∈⊂∪∩→←↔α-ωΑ-Ω]/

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

function looksLikeFormula(text: string): boolean {
  const compact = text.replace(/\s+/g, '')
  if (compact.length === 0 || compact.length > 260) return false
  const letters = (compact.match(/[A-Za-z]/g) ?? []).length
  const digits = (compact.match(/\d/g) ?? []).length
  const signs = (compact.match(/[=+−×÷≈≤≥∑∏∫√∂∞±∈⊂∪∩→←↔α-ωΑ-Ω^_]/g) ?? []).length
  if (MATH_SIGNAL.test(compact) && letters <= compact.length * 0.22) return true
  return letters + digits > 0 && letters / compact.length < 0.2 && signs > 0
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

function findFrontMatterLimit(
  fragments: readonly GlyphFragment[],
  page: number,
  pageHeight: number,
): number {
  if (page !== 1) return 0
  let limit = Number.POSITIVE_INFINITY
  for (const fragment of fragments) {
    if (fragment.top < pageHeight * 0.1 || fragment.top > pageHeight * 0.82) continue
    if (/^(?:Abstract|ABSTRACT|摘要)\b/.test(fragment.text.trim())) {
      limit = Math.min(limit, fragment.top)
    }
  }
  if (Number.isFinite(limit)) return limit
  // No abstract heading: conservatively treat the title area only as front
  // matter. Body classification below still protects author-like lines.
  return pageHeight * 0.24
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
  bodySize: number,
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
  const frontLimit = findFrontMatterLimit(provisional, page, height)
  const twoColumns = detectTwoColumns(provisional, width, height, bodyFontSize, frontLimit, page)
  const fragments: GlyphFragment[] = provisional.map((fragment) => ({
    ...fragment,
    lane: bucketLane(fragment, twoColumns, width, page === 1 && fragment.top < frontLimit - 1),
  }))
  const mergedLines = joinCaptionBands(mergeFragmentsIntoLines(fragments))

  const contentLines: WorkingLine[] = []
  for (const line of mergedLines) {
    if (!line.text) continue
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

  const bodyBlocks: BilingualBlockDraft[] = []
  const consumed = new Set<WorkingLine>()

  // 1) Title: largest centered full-width run on page 1.
  if (page === 1) {
    const titlePool = contentLines.filter(
      (line) =>
        line.lane === 'full' &&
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
      bodyBlocks.push(makeBlock('title', 'full', titleLines, text, bodyFontName, bodyFontSize))
    }
  }

  // 2) Page-1 author/affiliation/link lines: readable original metadata; never sent.
  if (page === 1) {
    const reservedCaptions = captionMembers(contentLines)
    const eligibleMeta = contentLines
      .filter(
        (line) =>
          !consumed.has(line) &&
          !reservedCaptions.has(line) &&
          line.top < frontLimit - 1 &&
          !CAPTION_START.test(line.text),
      )
      .sort((a, b) => a.baseline - b.baseline || a.x - b.x)
    const metaLines = eligibleMeta
    for (const line of metaLines) {
      consumed.add(line)
      bodyBlocks.push(makeBlock('meta', 'full', [line], line.text, bodyFontName, bodyFontSize))
    }
  }

  // 3) Captions per lane, including continuation lines directly beneath them.
  for (const lane of ['full', 'left', 'right'] as const) {
    const laneLines = contentLines
      .filter((line) => !consumed.has(line) && line.lane === lane)
      .sort((a, b) => a.baseline - b.baseline || a.x - b.x)
    for (let index = 0; index < laneLines.length; index += 1) {
      const line = laneLines[index]!
      if (!CAPTION_START.test(line.text)) continue
      const caption = [line]
      consumed.add(line)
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
      bodyBlocks.push(makeBlock('caption', lane, caption, text, bodyFontName, bodyFontSize))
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
      bodyBlocks.push(
        makeBlock('heading', lane, [line], line.text.trim(), bodyFontName, bodyFontSize),
      )
    }
    for (const group of blocksForLane(proseLines, 'paragraph')) {
      const text = joinWrappedLines(group.lines.map((line) => line.text))
      const formula = looksLikeFormula(text)
      bodyBlocks.push(
        makeBlock(
          formula ? 'formula' : 'paragraph',
          lane,
          group.lines,
          text,
          bodyFontName,
          bodyFontSize,
        ),
      )
    }
  }

  // Title precedes metadata on page 1; all other full-width top items retain y.
  const titleBlocks = bodyBlocks.filter((block) => block.kind === 'title')
  const metaBlocks = bodyBlocks.filter((block) => block.kind === 'meta').sort((a, b) => a.y - b.y)
  const flow = bodyBlocks.filter((block) => block.kind !== 'title' && block.kind !== 'meta')
  let ordered: BilingualBlockDraft[]
  if (twoColumns) {
    ordered = orderTwoColumns([...titleBlocks, ...metaBlocks], flow)
  } else {
    ordered = [...titleBlocks, ...metaBlocks, ...flow].sort((a, b) =>
      a.kind === b.kind ? a.y - b.y || a.x - b.x : 0,
    )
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
    const id = `p${page}-b${charOffset}`
    charOffset += Math.max(1, charCount(block.text))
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
  if (graphics === undefined || graphics.length === 0) return model
  const boxes = graphics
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
  if (boxes.length === 0) return model
  const captions = model.blocks.filter((block) => block.kind === 'caption')
  const nonCaptions = model.blocks.filter((block) => block.kind !== 'caption')
  const media: Array<{ block: BilingualBlock; placement: 'before' | 'after' }> = []
  const covered = new Set<string>()
  let figureCount = 0
  let tableCount = 0
  for (const caption of captions) {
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
        const cx = (box.left + box.right) / 2
        const cy = (box.top + box.bottom) / 2
        return (
          cy > topLimit &&
          cy < bottomLimit &&
          box.left < caption.x + caption.width + 4 &&
          box.right > caption.x - 4
        )
      })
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
    const width = right - left
    const boxHeight = bottom - top
    if (width < model.width * 0.15 || boxHeight < 18) continue
    const id = isTable
      ? `p${model.page}-table-${++tableCount}`
      : `p${model.page}-figure-${++figureCount}`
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
      },
    })
    for (const block of nonCaptions) {
      if (block.kind === 'formula') continue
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
    ordered.push(block)
    for (const item of after.get(block.id) ?? []) ordered.push(item)
  }
  return { ...model, blocks: ordered.map((block, order) => ({ ...block, order })) }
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
