/**
 * The single source of truth for inline paper translation.
 *
 * PDF.js text items are grouped into visual lines and reading units here. The
 * same unit supplies the text sent to Host, its source boxes (used only to copy
 * a text-free background patch) and the typography used to lay out Chinese.
 * There is deliberately no matching of translated text back into the DOM.
 */
import type { InlineSourceUnit, InlineUnitKind } from '../../shared/translate.js'

export const INLINE_EXTRACTION_VERSION = 'inline-extract-v1'

export interface InlineRawItem {
  str: string
  transform: number[]
  width: number
  height: number
  fontName?: string
}

export interface InlineRect {
  x: number
  y: number
  width: number
  height: number
}

export interface InlineModelLine {
  text: string
  x: number
  y: number
  width: number
  height: number
  baseline: number
  fontSize: number
}

export interface InlineLayoutUnit extends InlineSourceUnit {
  eligible: boolean
  reason?: 'front-matter' | 'equation' | 'graphic' | 'isolated' | 'references'
  boxes: InlineRect[]
  fontSize: number
  lineHeight: number
  align: 'left' | 'center'
  fontWeight: number
  lines: InlineModelLine[]
  /**
   * Only for a paragraph flowing from one original column into the next.
   * Chinese is laid out as consecutive pieces in the same column boxes;
   * `share` is the source-text proportion used to split the full translation.
   */
  columns?: Array<{ share: number; boxes: InlineRect[] }>
  reference: boolean
}

export interface InlinePageModel {
  version: string
  page: number
  width: number
  height: number
  units: InlineLayoutUnit[]
}

interface WorkLine extends InlineModelLine {
  items: number
  endsParagraph: boolean
  startsCaption: boolean
}

const CAPTION_START = /^\s*(?:figure|fig\.?|table)\s*(?:[A-Za-z]?\d+|[IVXLC]+)\b/i
const EQUATION_SIGNAL = /[=≈≤≥∑∫√∏∞∂∇±×÷]/
const SENTENCE_END = /[.!?。！？;；:：]\s*$/
const CJK = /[\u3040-\u30ff\u3400-\u9fff]/
const REFERENCES_HEADING = /^\s*(?:references|bibliography)\s*$/i

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!
}

function weightedBodySize(lines: readonly WorkLine[], pageHeight: number): number {
  const weighted: number[] = []
  for (const line of lines) {
    if (line.y < pageHeight * 0.08 || line.y > pageHeight * 0.94) continue
    const weight = Math.min(80, Math.max(1, Math.round(line.text.length / 4)))
    for (let index = 0; index < weight; index += 1) weighted.push(line.fontSize)
  }
  return median(weighted)
}

function overlapWidth(a: InlineRect, b: Pick<InlineRect, 'x' | 'width'>): number {
  return Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
}

function joinLines(parts: readonly string[]): string {
  let value = ''
  for (const raw of parts) {
    const next = raw.replace(/\s+/g, ' ').trim()
    if (!next) continue
    if (!value) {
      value = next
      continue
    }
    if (/[A-Za-z]-$/.test(value) && /^[a-z]/.test(next)) {
      value = `${value.slice(0, -1)}${next}`
    } else if (CJK.test(value.at(-1) ?? '') || CJK.test(next[0] ?? '')) {
      value += next
    } else {
      value += ` ${next}`
    }
  }
  return value
}

function readingOrder(a: WorkLine, b: WorkLine): number {
  const tolerance = Math.min(a.fontSize, b.fontSize) * 0.55
  if (Math.abs(a.baseline - b.baseline) <= tolerance) return a.x - b.x
  return a.baseline - b.baseline
}

/**
 * Build lines from PDF.js viewport-coordinate items. The caller supplies a
 * page viewport at scale 1 with its y axis pointing down. Rotated or malformed
 * runs are excluded instead of being sent through a horizontal-only layout.
 */
export function buildInlineModel(input: {
  page: number
  width: number
  height: number
  items: readonly InlineRawItem[]
}): InlinePageModel {
  const { page, width, height } = input
  interface Glyph {
    text: string
    x: number
    baseline: number
    width: number
    fontSize: number
  }
  const glyphs: Glyph[] = []
  for (const item of input.items) {
    const text = typeof item.str === 'string' ? item.str.replace(/\s+/g, ' ').trim() : ''
    if (!text || !Array.isArray(item.transform) || item.transform.length < 6) continue
    const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number]
    const fontSize = Math.hypot(c, d)
    if (
      !(fontSize > 1) ||
      Math.abs(b) > fontSize * 0.08 ||
      a <= 0 ||
      Math.abs(Math.abs(a) - fontSize) > fontSize * 0.08
    ) {
      continue
    }
    const w = Number.isFinite(item.width) ? item.width : 0
    if (!(w > 0) || !Number.isFinite(e) || !Number.isFinite(f)) continue
    glyphs.push({ text, x: e, baseline: f, width: w, fontSize })
  }

  glyphs.sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const draft: Array<{
    glyphs: Glyph[]
    baseline: number
    fontSize: number
    x: number
    right: number
  }> = []
  for (const glyph of glyphs) {
    const tolerance = glyph.fontSize * 0.3
    let target: (typeof draft)[number] | undefined
    for (let index = draft.length - 1; index >= 0; index -= 1) {
      const candidate = draft[index]!
      if (Math.abs(candidate.baseline - glyph.baseline) > tolerance) continue
      const size = Math.max(candidate.fontSize, glyph.fontSize)
      const gap = Math.max(glyph.x - candidate.right, candidate.x - (glyph.x + glyph.width))
      // A large horizontal gap is a column/table/axis boundary, not a space.
      if (gap > size * 2.8) continue
      target = candidate
      break
    }
    if (target === undefined) {
      draft.push({
        glyphs: [glyph],
        baseline: glyph.baseline,
        fontSize: glyph.fontSize,
        x: glyph.x,
        right: glyph.x + glyph.width,
      })
    } else {
      target.glyphs.push(glyph)
      target.x = Math.min(target.x, glyph.x)
      target.right = Math.max(target.right, glyph.x + glyph.width)
      target.baseline =
        target.glyphs.reduce((sum, entry) => sum + entry.baseline, 0) / target.glyphs.length
      target.fontSize = median(target.glyphs.map((entry) => entry.fontSize))
    }
  }

  const lines: WorkLine[] = []
  for (const group of draft) {
    const entries = [...group.glyphs].sort((a, b) => a.x - b.x)
    const parts: string[] = []
    let previous: Glyph | undefined
    for (const entry of entries) {
      if (previous !== undefined) {
        const gap = entry.x - (previous.x + previous.width)
        const needsSpace =
          gap > Math.min(previous.fontSize, entry.fontSize) * 0.18 &&
          !/\s$/.test(previous.text) &&
          !/^\s/.test(entry.text) &&
          !CJK.test(previous.text.at(-1) ?? '') &&
          !CJK.test(entry.text[0] ?? '')
        if (needsSpace) parts.push(' ')
      }
      parts.push(entry.text)
      previous = entry
    }
    const text = parts.join('').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const fontSize = group.fontSize
    const top = group.baseline - fontSize * 0.86
    lines.push({
      text,
      x: group.x,
      y: top,
      width: Math.max(1, group.right - group.x),
      height: fontSize * 1.1,
      baseline: group.baseline,
      fontSize,
      items: entries.length,
      endsParagraph: SENTENCE_END.test(text),
      startsCaption: CAPTION_START.test(text),
    })
  }

  const bodySize = weightedBodySize(lines, height) || 10
  const visible = lines.filter(
    (line) => line.y + line.height >= height * 0.045 && line.y <= height * 0.965,
  )
  visible.sort(readingOrder)

  const titleCandidates =
    page === 1
      ? visible.filter(
          (line) =>
            line.y < height * 0.4 &&
            line.fontSize >= bodySize * 1.35 &&
            line.text.length >= 6 &&
            !line.startsCaption &&
            !EQUATION_SIGNAL.test(line.text),
        )
      : []
  const titleSize =
    titleCandidates.length === 0 ? 0 : Math.max(...titleCandidates.map((line) => line.fontSize))
  const titleLines = titleCandidates.filter(
    (line) => Math.abs(line.fontSize - titleSize) <= titleSize * 0.1,
  )
  const titleSet = new Set(titleLines)

  const remaining = visible.filter((line) => !titleSet.has(line))
  const groups: Array<{
    kind: InlineUnitKind | 'protected'
    lines: WorkLine[]
    lanes?: WorkLine[][]
  }> = []
  if (titleLines.length > 0) {
    groups.push({ kind: 'title', lines: titleLines.sort(readingOrder) })
  }

  // Group body-sized lines into paragraphs using only geometric neighbours in
  // the same horizontal lane. Headings/captions stay independent.
  const paragraphs: Array<{
    lines: WorkLine[]
    kind: 'body' | 'heading' | 'caption' | 'protected'
    lanes?: WorkLine[][]
  }> = []
  const ordered = [...remaining].sort(readingOrder)
  for (const line of ordered) {
    const ratio = line.fontSize / bodySize
    const caption = line.startsCaption
    const heading =
      !caption &&
      ratio > 1.08 &&
      line.text.length <= 180 &&
      !SENTENCE_END.test(line.text) &&
      !EQUATION_SIGNAL.test(line.text) &&
      line.text.split(/\s+/).length <= 24
    const bodyLike = !caption && !heading && ratio >= 0.86 && ratio <= 1.12
    const kind = caption ? 'caption' : heading ? 'heading' : bodyLike ? 'body' : 'protected'
    if (kind === 'heading' && line.fontSize > bodySize * 1.22) {
      groups.push({ kind: 'heading', lines: [line] })
      continue
    }
    if (kind === 'protected') {
      // Keep protected lines as fixed anchors; one unit per line is enough.
      paragraphs.push({ lines: [line], kind: 'protected' })
      continue
    }
    let target: (typeof paragraphs)[number] | undefined
    for (let index = paragraphs.length - 1; index >= 0; index -= 1) {
      const candidate = paragraphs[index]!
      if (candidate.kind !== kind) continue
      const previous = candidate.lines.at(-1)!
      const baselineGap = line.baseline - previous.baseline
      const size = Math.min(line.fontSize, previous.fontSize)
      if (baselineGap <= 0 || baselineGap > size * 1.9) continue
      const horizontalOverlap = overlapWidth(previous, line)
      if (horizontalOverlap < Math.min(previous.width, line.width) * 0.5) continue
      if (
        kind === 'body' &&
        baselineGap > size * 1.5 &&
        (previous.endsParagraph || line.x > previous.x + size * 0.6)
      ) {
        continue
      }
      target = candidate
      break
    }
    if (target === undefined) paragraphs.push({ lines: [line], kind })
    else target.lines.push(line)
  }
  // Reading order of paragraphs by their first line, with same-baseline lanes
  // ordered left-to-right.
  // A caption often begins with a full-width line and continues as ordinary
  // body-sized lines. They are one caption translation, not body prose.
  for (let index = 0; index < paragraphs.length; index += 1) {
    const current = paragraphs[index]
    if (current?.kind !== 'caption') continue
    while (true) {
      const next = paragraphs[index + 1]
      if (next?.kind !== 'body') break
      const last = current.lines.at(-1)!
      const first = next.lines[0]!
      const gap = first.baseline - last.baseline
      const overlap = overlapWidth(last, first)
      if (
        gap <= 0 ||
        gap > Math.min(last.fontSize, first.fontSize) * 2 ||
        overlap < Math.min(last.width, first.width) * 0.5 ||
        SENTENCE_END.test(last.text)
      ) {
        break
      }
      current.lines.push(...next.lines)
      paragraphs.splice(index + 1, 1)
    }
  }
  paragraphs.sort((a, b) => readingOrder(a.lines[0]!, b.lines[0]!))
  // A single prose paragraph can continue from the bottom of one column to
  // the top of the next, with the word split at the column boundary
  // ("involv-" / "ing"). Keep it as ONE semantic unit so the model never sees
  // a translation unit that begins mid-word. Its source boxes still name both
  // original columns; only the Chinese for this paragraph uses their combined
  // original width.
  paragraphs.sort((a, b) => {
    const aHyphen = a.kind === 'body' && /[A-Za-z]-$/.test(a.lines.at(-1)?.text ?? '') ? 0 : 1
    const bHyphen = b.kind === 'body' && /[A-Za-z]-$/.test(b.lines.at(-1)?.text ?? '') ? 0 : 1
    return aHyphen - bHyphen || readingOrder(a.lines[0]!, b.lines[0]!)
  })
  const consumed = new Set<number>()
  const semantic: typeof paragraphs = []
  for (let index = 0; index < paragraphs.length; index += 1) {
    if (consumed.has(index)) continue
    const paragraph = paragraphs[index]!
    let partner = -1
    if (paragraph.kind === 'body' && /[A-Za-z]-$/.test(paragraph.lines.at(-1)?.text ?? '')) {
      for (let other = 0; other < paragraphs.length; other += 1) {
        if (other === index || consumed.has(other)) continue
        const candidate = paragraphs[other]!
        if (candidate.kind !== 'body') continue
        const first = candidate.lines[0]
        if (first === undefined || !/^[a-z]/.test(first.text)) continue
        const a = paragraph.lines[0]!
        const b = candidate.lines[0]!
        const gap =
          Math.min(...candidate.lines.map((line) => line.y)) -
          Math.min(...paragraph.lines.map((line) => line.y))
        const horizontalOverlap = overlapWidth(a, b)
        if (
          Math.abs(gap) > Math.max(a.fontSize, b.fontSize) * 12 ||
          horizontalOverlap > Math.min(a.width, b.width) * 0.15
        ) {
          continue
        }
        partner = other
        break
      }
    }
    if (partner >= 0) {
      const candidate = paragraphs[partner]!
      consumed.add(partner)
      semantic.push({
        kind: 'body',
        lines: [...paragraph.lines, ...candidate.lines],
        lanes: [paragraph.lines, candidate.lines],
      })
    } else {
      semantic.push(paragraph)
    }
  }
  for (const paragraph of semantic) {
    groups.push({
      kind: paragraph.kind,
      lines: paragraph.lines,
      ...(paragraph.lanes === undefined ? {} : { lanes: paragraph.lanes }),
    })
  }

  // Locate the start of real page content. Centered author/affiliation lines on
  // page 1 are fixed original pixels, even when their font matches body text.
  const firstSubstantialBody = groups.find(
    (group) =>
      group.kind === 'body' &&
      group.lines.length >= 2 &&
      joinLines(group.lines.map((line) => line.text)).length >= 120 &&
      (group.lines[0]?.y ?? 0) > height * 0.22,
  )
  const firstAbstractHeading = groups.find(
    (group) => group.kind === 'heading' && /^abstract\b/i.test(group.lines[0]?.text ?? ''),
  )
  const contentTop =
    firstAbstractHeading?.lines[0]?.y ?? firstSubstantialBody?.lines[0]?.y ?? height
  let references = false
  let charOffset = 0
  const units: InlineLayoutUnit[] = []
  for (const group of groups) {
    const text = joinLines(group.lines.map((line) => line.text)).trim()
    if (!text) continue
    const id = `p${page}-c${charOffset}`
    charOffset += Math.max(1, text.length)
    const kind: InlineUnitKind = group.kind === 'protected' ? 'body' : group.kind
    const firstY = group.lines[0]!.y
    const isReferenceHeading = group.kind === 'heading' && REFERENCES_HEADING.test(text)
    if (isReferenceHeading) references = true
    let eligible = group.kind !== 'protected'
    let reason: InlineLayoutUnit['reason']
    if (references) {
      eligible = false
      reason = 'references'
    } else if (
      page === 1 &&
      group.kind !== 'title' &&
      group.kind !== 'caption' &&
      firstY < contentTop - Math.max(2, bodySize * 0.4)
    ) {
      eligible = false
      reason = 'front-matter'
    } else if (EQUATION_SIGNAL.test(text)) {
      eligible = false
      reason = 'equation'
    } else if (
      group.kind === 'body' &&
      (text.length < 40 ||
        (group.lines.length === 1 && firstY > height * 0.88 && text.length < 100))
    ) {
      eligible = false
      reason = 'isolated'
    }
    const fontSize = median(group.lines.map((line) => line.fontSize))
    const lineHeight = kind === 'title' || kind === 'heading' ? 1.28 : 1.46
    const centered = group.lines.every(
      (line) => Math.abs(line.x + line.width / 2 - width / 2) < width * 0.055,
    )
    const laneCharacters = group.lanes?.map(
      (lane) => joinLines(lane.map((line) => line.text)).replace(/\s+/g, '').length,
    )
    const laneTotal = laneCharacters?.reduce((sum, count) => sum + count, 0) ?? 0
    units.push({
      id,
      text,
      kind,
      eligible,
      ...(reason === undefined ? {} : { reason }),
      boxes: group.lines.map((line) => ({
        x: line.x,
        y: line.y,
        width: line.width,
        height: Math.max(line.height, line.fontSize * 1.1),
      })),
      fontSize,
      lineHeight,
      align: centered && (kind === 'title' || group.lines.length === 1) ? 'center' : 'left',
      fontWeight: kind === 'title' || kind === 'heading' ? 700 : 400,
      lines: group.lines.map((line) => ({
        text: line.text,
        x: line.x,
        y: line.y,
        width: line.width,
        height: line.height,
        baseline: line.baseline,
        fontSize: line.fontSize,
      })),
      ...(group.lanes === undefined || laneCharacters === undefined || laneTotal <= 0
        ? {}
        : {
            columns: group.lanes.map((lane, index) => ({
              share: (laneCharacters[index] ?? 0) / laneTotal,
              boxes: lane.map((line) => ({
                x: line.x,
                y: line.y,
                width: line.width,
                height: Math.max(line.height, line.fontSize * 1.1),
              })),
            })),
          }),
      reference: references,
    })
  }
  return { version: INLINE_EXTRACTION_VERSION, page, width, height, units }
}

export function inlineSourceUnits(
  model: InlinePageModel,
  includeReferences = false,
): InlineSourceUnit[] {
  return model.units
    .filter((unit) => unit.eligible && (includeReferences || !unit.reference))
    .filter((unit) => unit.text.trim().length > 0)
    .map((unit) => ({ id: unit.id, text: unit.text, kind: unit.kind }))
}
