/**
 * Conservative table caption and original-art region heuristics.
 *
 * This module is deliberately pure: it receives positioned text bounds and,
 * when available, PDF drawing boxes. It never OCRs pixels, invents cells or
 * changes source text. `detectTableRegions` only returns geometric regions
 * supported by drawing rules and/or repeated aligned rows; association is a
 * separate one-to-one decision so uncertain candidates stay ordinary text.
 */

import type { BilingualGraphicBox, BilingualLane, BilingualPageModel } from './model.js'

export interface TableRect {
  x: number
  y: number
  width: number
  height: number
}

/** One positioned source line or table-cell-sized text run in page points. */
export interface BilingualTableLineEvidence {
  text: string
  x: number
  right: number
  baseline: number
  top: number
  bottom: number
  fontSize: number
  fontName: string
  lane: BilingualLane
}

export interface BilingualTableCaptionRef {
  id: string
  text: string
  x: number
  y: number
  width: number
  height: number
  lane: BilingualLane
}

export type TableRegionBasis = 'rules' | 'aligned' | 'rules+aligned'

export type TableCaptionKind = 'punctuated' | 'bare-label' | 'continued-label'

/**
 * Geometric evidence for one detected table. `columns` are aligned column
 * anchors in page points and `header` is only normalized first-row text used
 * to compare repeated headers across a page boundary; neither is typeset.
 */
export interface BilingualTableRegion {
  id: string
  page: number
  lane: BilingualLane
  x: number
  y: number
  width: number
  height: number
  basis: TableRegionBasis
  confidence: number
  columns: number[]
  rowCount: number
  numericRows: number
  header: string[]
  captionId?: string
  captionText?: string
  tableBlockId?: string
  continued: boolean
  continuationOf?: string
  continuedTo?: string
}

export interface DetectTableRegionsInput {
  page: number
  width: number
  height: number
  bodyFontSize: number
  bodyFontName?: string
  /** 1 for a one-column source, 2 when the mirror uses explicit columns. */
  columns?: 1 | 2
  lines?: readonly BilingualTableLineEvidence[]
  /** Recorded drawing bounds as page fractions, matching attachMedia. */
  graphics?: readonly BilingualGraphicBox[]
  /** Absolute-point rules, useful to callers that already normalized boxes. */
  rules?: readonly TableRect[]
}

export interface TableCaptionContext {
  width: number
  height: number
  bodyFontSize: number
  bodyFontName: string
  columns?: 1 | 2
  /** All positioned content text lines on the page, including this line. */
  lines: readonly BilingualTableLineEvidence[]
  /** High-confidence table regions found independently of captions. */
  regions?: readonly BilingualTableRegion[]
}

export interface TableCaptionDecision {
  kind: 'bare-label' | 'continued-label'
  confidence: number
  reasons: string[]
}

export interface TableCaptionAssociation {
  captionId: string
  regionId: string
  /** Caption typographic position relative to the table art. */
  placement: 'above' | 'below'
  confidence: number
  continued: boolean
}

export type TableContinuationReason =
  | 'continued-label'
  | 'repeated-table-label'
  | 'repeated-header'
  | 'repeated-columns'
  | 'page-boundary'

export interface TableContinuationLink {
  previousTableId: string
  nextTableId: string
  previousRegionId: string
  nextRegionId: string
  previousPage: number
  nextPage: number
  samePage: boolean
  reasons: TableContinuationReason[]
  confidence: number
}

const TABLE_LABEL_CORE = String.raw`Table\s+((?:[A-Z]{1,2}[.-]?\s*)?\d+[A-Za-z]?)`
const PUNCTUATED_TABLE_CAPTION = new RegExp(String.raw`^${TABLE_LABEL_CORE}\s*[.:：—-]`, 'i')
const BARE_TABLE_CAPTION = new RegExp(
  String.raw`^${TABLE_LABEL_CORE}(?:\s*(?:\((?:(?:continued|cont\.?|cont['’]?d)(?:\s+on\s+next\s+page)?)\)|continued|cont\.?))?$`,
  'i',
)
const CAPTION_NUMBER = new RegExp(String.raw`^${TABLE_LABEL_CORE}(?:\s*[.:：—-]|\s*\(|\s*$)`, 'i')
const CONTINUATION_TEXT =
  /\b(?:continued|cont\.?|cont['’]?d|continued on next page)\b|续表|（续）|\(续\)/i
const NUMBER = String.raw`[±+\-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+\-−]?\d+)?`
const UNIT =
  '(?:%|‰|°|ms|sec|min|h|hrs?|Hz|kHz|MHz|GHz|mm|cm|m|km|kg|g|mg|µg|ug|ml|mL|L|MB|GB|TB|KB|fps|px|pt|dB|×|x)'
const NUMERIC_CELL = new RegExp(
  String.raw`^[~≈<>≤≥±+\-−]?\s*[([{]?\s*${NUMBER}\s*${UNIT}?(?:\s*[±+\-−]\s*${NUMBER}\s*${UNIT}?)?\s*[)\]}?]?\s*$`,
  'i',
)

function compactText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const upper = sorted[mid] ?? 0
  const lower = sorted[mid - 1] ?? upper
  return sorted.length % 2 === 0 ? (lower + upper) / 2 : upper
}

function finiteRect(rect: TableRect): boolean {
  return (
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.width > 0 &&
    rect.height > 0
  )
}

function clampRect(rect: TableRect, width: number, height: number): TableRect {
  const x = Math.max(0, rect.x)
  const y = Math.max(0, rect.y)
  return {
    x,
    y,
    width: Math.max(0, Math.min(width, rect.x + rect.width) - x),
    height: Math.max(0, Math.min(height, rect.y + rect.height) - y),
  }
}

/** Recognize a table-only caption line; running prose after the label is not one. */
export function tableCaptionKind(text: string): TableCaptionKind | undefined {
  const compact = compactText(text)
  if (!compact) return undefined
  if (PUNCTUATED_TABLE_CAPTION.test(compact)) return 'punctuated'
  if (!BARE_TABLE_CAPTION.test(compact)) return undefined
  return CONTINUATION_TEXT.test(compact) ? 'continued-label' : 'bare-label'
}

/** Normalized table number such as "2", "S11" or "A.3". */
export function tableCaptionNumber(text: string): string | undefined {
  const match = CAPTION_NUMBER.exec(compactText(text))
  const raw = match?.[1]
  if (raw === undefined) return undefined
  const normalized = raw.replace(/\s+/g, '').replace(/\./g, '').toLowerCase()
  return normalized || undefined
}

/** True for an explicit continued marker in any table caption form. */
export function isContinuationCaptionText(text: string): boolean {
  return /^\s*Table\b/i.test(text) && CONTINUATION_TEXT.test(text)
}

function isNumericCell(text: string): boolean {
  const compact = text.replace(/\s+/g, ' ').trim()
  if (!compact || !/\d/.test(compact) || compact.length > 30) return false
  return NUMERIC_CELL.test(compact)
}

interface AbsoluteRule extends TableRect {
  orientation: 'horizontal' | 'vertical'
}

interface NormalizedRules {
  horizontal: AbsoluteRule[]
  vertical: AbsoluteRule[]
}

function normalizeRules(input: DetectTableRegionsInput, bodySize: number): NormalizedRules {
  const raw: TableRect[] = []
  for (const rule of input.rules ?? []) if (finiteRect(rule)) raw.push({ ...rule })
  for (const box of input.graphics ?? []) {
    const rect = {
      x: box.x * input.width,
      y: box.y * input.height,
      width: box.width * input.width,
      height: box.height * input.height,
    }
    if (finiteRect(rect)) raw.push(rect)
  }
  const horizontal: AbsoluteRule[] = []
  const vertical: AbsoluteRule[] = []
  const minWidth = Math.max(36, input.width * 0.06)
  for (const rect of raw) {
    if (
      rect.width >= minWidth &&
      rect.width >= rect.height * 4 &&
      rect.height <= Math.max(bodySize * 1.2, 8)
    ) {
      horizontal.push({ ...rect, orientation: 'horizontal' })
    } else if (
      rect.height >= Math.max(18, bodySize * 1.8) &&
      rect.height >= rect.width * 4 &&
      rect.width <= Math.max(bodySize * 1.2, 8)
    ) {
      vertical.push({ ...rect, orientation: 'vertical' })
    }
  }
  return { horizontal, vertical }
}

interface RowCluster {
  baseline: number
  lines: BilingualTableLineEvidence[]
}

function clusterRows(lines: readonly BilingualTableLineEvidence[], bodySize: number): RowCluster[] {
  const sorted = [...lines].sort((a, b) => a.baseline - b.baseline || a.x - b.x)
  const tolerance = Math.max(1.2, bodySize * 0.28)
  const clusters: RowCluster[] = []
  for (const line of sorted) {
    const current = clusters.at(-1)
    if (current !== undefined && Math.abs(line.baseline - current.baseline) <= tolerance) {
      current.lines.push(line)
      current.baseline =
        (current.baseline * (current.lines.length - 1) + line.baseline) / current.lines.length
    } else {
      clusters.push({ baseline: line.baseline, lines: [line] })
    }
  }
  for (const cluster of clusters) cluster.lines.sort((a, b) => a.x - b.x)
  return clusters
}

function laneForBounds(left: number, right: number, width: number, columns: 1 | 2): BilingualLane {
  if (columns === 1) return 'full'
  const mid = width / 2
  if (left >= mid - 2) return 'right'
  if (right > mid + width * 0.055) return 'full'
  return 'left'
}

interface DraftRegion {
  lane: BilingualLane
  x: number
  y: number
  width: number
  height: number
  basis: TableRegionBasis
  confidence: number
  columns: number[]
  rowCount: number
  numericRows: number
  header: string[]
  horizontalRules: AbsoluteRule[]
  verticalRules: AbsoluteRule[]
}

function normalizedHeader(row: readonly BilingualTableLineEvidence[]): string[] {
  return row
    .map((line) => compactText(line.text).toLowerCase().replace(/\s+/g, ' '))
    .filter((token) => token.length > 0)
}

function alignedRowDrafts(
  input: DetectTableRegionsInput,
  bodySize: number,
  layoutColumns: 1 | 2,
): DraftRegion[] {
  const lines = input.lines ?? []
  const byLane = new Map<BilingualLane, BilingualTableLineEvidence[]>()
  for (const line of lines) {
    if (!compactText(line.text) || tableCaptionKind(line.text) !== undefined) continue
    if (
      ![line.x, line.right, line.baseline, line.top, line.bottom, line.fontSize].every(
        Number.isFinite,
      )
    ) {
      continue
    }
    if (line.right <= line.x || line.fontSize < bodySize * 0.68) continue
    if (line.top < input.height * 0.045 || line.bottom > input.height * 0.965) continue
    const group = byLane.get(line.lane)
    if (group === undefined) byLane.set(line.lane, [line])
    else group.push(line)
  }
  const drafts: DraftRegion[] = []
  const tolerance = Math.max(4.5, bodySize * 0.9)
  for (const [lane, laneLines] of byLane) {
    const clusters = clusterRows(laneLines, bodySize)
    const runs: RowCluster[][] = []
    let run: RowCluster[] = []
    let wrapped: RowCluster[] = []
    const flush = (): void => {
      if (run.length > 0) runs.push(run)
      run = []
      wrapped = []
    }
    for (const cluster of clusters) {
      if (cluster.lines.length < 2) {
        const single = cluster.lines[0]
        const firstRow = run[0]
        if (
          single === undefined ||
          firstRow === undefined ||
          tableCaptionKind(single.text) !== undefined
        ) {
          flush()
          continue
        }
        const sortedFirst = [...firstRow.lines].sort((a, b) => a.x - b.x)
        const firstColumn = sortedFirst[0]
        const secondColumn = sortedFirst[1]
        if (firstColumn === undefined || secondColumn === undefined) {
          flush()
          continue
        }
        const previous = run.at(-1)
        if (previous === undefined) {
          flush()
          continue
        }
        const gap = cluster.baseline - previous.baseline
        const labelPad = Math.max(6, bodySize * 0.9)
        const fitsFirstColumn =
          single.x >= firstColumn.x - labelPad && single.right <= secondColumn.x - bodySize * 0.35
        if (
          gap <= 0 ||
          gap > Math.max(bodySize * 3.2, 30) ||
          !fitsFirstColumn ||
          wrapped.length >= 1
        ) {
          flush()
        } else {
          wrapped.push(cluster)
        }
        continue
      }
      const previous = run.at(-1)
      if (previous !== undefined) {
        const last = wrapped.at(-1) ?? previous
        const gap = cluster.baseline - last.baseline
        if (gap <= 0 || gap > Math.max(bodySize * 3.2, 30)) flush()
      }
      if (run.length > 0 && wrapped.length > 0) {
        run.push(...wrapped)
        wrapped = []
      }
      run.push(cluster)
    }
    flush()
    for (const members of runs) {
      const rows = members.map((row) => row.lines)
      const multiRows = rows.filter((row) => row.length >= 2)
      if (multiRows.length < 3) continue
      const frequency = new Map<number, number>()
      for (const row of multiRows) frequency.set(row.length, (frequency.get(row.length) ?? 0) + 1)
      let columnCount = 0
      let bestFrequency = 0
      for (const [count, occurrences] of frequency) {
        if (occurrences > bestFrequency || (occurrences === bestFrequency && count > columnCount)) {
          columnCount = count
          bestFrequency = occurrences
        }
      }
      if (columnCount < 2) continue
      if (bestFrequency < Math.max(2, Math.ceil(multiRows.length * 0.6))) continue
      const columns: number[] = []
      let alignedColumns = 0
      for (let column = 0; column < columnCount; column += 1) {
        const observations = multiRows
          .filter((row) => row.length > column)
          .map((row) => row[column])
          .filter((cell): cell is BilingualTableLineEvidence => cell !== undefined)
        if (observations.length < 2) continue
        const xs = observations.map((cell) => cell.x)
        const rights = observations.map((cell) => cell.right)
        const alignedX = Math.max(...xs) - Math.min(...xs) <= tolerance
        const alignedRight = Math.max(...rights) - Math.min(...rights) <= tolerance
        if (!alignedX && !alignedRight) continue
        alignedColumns += 1
        columns.push(alignedX ? median(xs) : median(rights))
      }
      if (alignedColumns < 2) continue
      const numericRowCount = multiRows.filter((row) =>
        row.some((cell) => isNumericCell(cell.text)),
      ).length
      if (numericRowCount < 2) continue
      const numericCells = multiRows.filter((row) =>
        row.some((cell) => isNumericCell(cell.text)),
      ).length
      if (numericCells < 2) continue
      const allCells = rows.flat()
      const rawLeft = Math.min(...allCells.map((cell) => cell.x))
      const rawRight = Math.max(...allCells.map((cell) => cell.right))
      const rawTop = Math.min(...allCells.map((cell) => cell.top))
      const rawBottom = Math.max(...allCells.map((cell) => cell.bottom))
      if (rawRight - rawLeft < Math.max(60, input.width * 0.12)) continue
      if (rawBottom - rawTop < bodySize * 1.2) continue
      const regionLane = layoutColumns === 1 ? 'full' : lane
      drafts.push({
        lane: regionLane,
        x: rawLeft - 1.5,
        y: rawTop - 1.5,
        width: rawRight - rawLeft + 3,
        height: rawBottom - rawTop + 3,
        basis: 'aligned',
        confidence: Math.min(
          0.94,
          0.68 + numericRowCount * 0.04 + alignedColumns * 0.025 + Math.min(rows.length, 5) * 0.01,
        ),
        columns,
        rowCount: rows.length,
        numericRows: numericRowCount,
        header: normalizedHeader(multiRows[0] ?? []),
        horizontalRules: [],
        verticalRules: [],
      })
    }
  }
  return drafts
}

function horizontalOverlap(left: number, right: number, box: TableRect): number {
  return Math.max(0, Math.min(right, box.x + box.width) - Math.max(left, box.x))
}

function ruleDrafts(
  rules: NormalizedRules,
  input: DetectTableRegionsInput,
  bodySize: number,
  columns: 1 | 2,
): DraftRegion[] {
  const ordered = [...rules.horizontal].sort((a, b) => a.y - b.y || a.x - b.x)
  const maxGap = Math.max(54, bodySize * 7)
  // Side-by-side tables interleave in y order, so keep one open cluster per
  // horizontal band instead of a single "last rule" cluster.
  const open: AbsoluteRule[][] = []
  for (const rule of ordered) {
    let target: AbsoluteRule[] | undefined
    for (let index = open.length - 1; index >= 0; index -= 1) {
      const members = open[index]
      if (members === undefined) continue
      const left = Math.min(...members.map((member) => member.x))
      const right = Math.max(...members.map((member) => member.x + member.width))
      const bottom = Math.max(...members.map((member) => member.y + member.height))
      const overlap = horizontalOverlap(left, right, rule)
      const narrower = Math.max(1, Math.min(right - left, rule.width))
      const separatedByCaption = (input.lines ?? []).some((line) => {
        if (line.baseline <= bottom || line.baseline >= rule.y) return false
        if (
          tableCaptionKind(line.text) === undefined &&
          !/^\s*(?:Table|Figure|Fig\.?)\b/i.test(line.text)
        ) {
          return false
        }
        const lineCenter = (line.x + line.right) / 2
        return lineCenter >= left && lineCenter <= right
      })
      if (rule.y - bottom <= maxGap && overlap / narrower >= 0.4 && !separatedByCaption) {
        target = members
        break
      }
    }
    if (target === undefined) open.push([rule])
    else target.push(rule)
  }
  const clusters = open.filter((members) => members.length >= 2)
  const drafts: DraftRegion[] = []
  for (const members of clusters) {
    let left = Math.min(...members.map((rule) => rule.x))
    let right = Math.max(...members.map((rule) => rule.x + rule.width))
    let top = Math.min(...members.map((rule) => rule.y))
    let bottom = Math.max(...members.map((rule) => rule.y + rule.height))
    const insideVertical = rules.vertical.filter(
      (rule) =>
        rule.y < bottom + 2 &&
        rule.y + rule.height > top - 2 &&
        rule.x >= left - Math.max(bodySize * 2, 16) &&
        rule.x + rule.width <= right + Math.max(bodySize * 2, 16),
    )
    if (insideVertical.length > 0) {
      left = Math.min(left, ...insideVertical.map((rule) => rule.x))
      right = Math.max(right, ...insideVertical.map((rule) => rule.x + rule.width))
      top = Math.min(top, ...insideVertical.map((rule) => rule.y))
      bottom = Math.max(bottom, ...insideVertical.map((rule) => rule.y + rule.height))
    }
    if (right - left < Math.max(60, input.width * 0.1)) continue
    if (bottom - top < bodySize * 1.8) continue
    drafts.push({
      lane: laneForBounds(left, right, input.width, columns),
      x: left - 1.5,
      y: top - 1.5,
      width: right - left + 3,
      height: bottom - top + 3,
      basis: 'rules',
      confidence: 0.86,
      columns: [],
      rowCount: 0,
      numericRows: 0,
      header: [],
      horizontalRules: members,
      verticalRules: insideVertical,
    })
  }
  return drafts
}

function containsRegion(cluster: DraftRegion, region: DraftRegion, bodySize: number): boolean {
  const overlap = horizontalOverlap(cluster.x, cluster.x + cluster.width, {
    x: region.x,
    y: region.y,
    width: region.width,
    height: region.height,
  })
  const narrower = Math.max(1, Math.min(cluster.width, region.width))
  if (overlap / narrower < 0.5) return false
  const verticalGap = Math.max(
    cluster.y - (region.y + region.height),
    region.y - (cluster.y + cluster.height),
    0,
  )
  return verticalGap <= bodySize * 2
}

function unionDraft(base: DraftRegion, other: DraftRegion): DraftRegion {
  const left = Math.min(base.x, other.x)
  const top = Math.min(base.y, other.y)
  const right = Math.max(base.x + base.width, other.x + other.width)
  const bottom = Math.max(base.y + base.height, other.y + other.height)
  const keepBaseEvidence = base.basis !== 'rules'
  return {
    ...base,
    x: left,
    y: top,
    width: right - left,
    height: bottom - top,
    basis: 'rules+aligned',
    confidence: 0.95,
    columns: keepBaseEvidence ? base.columns : other.columns,
    rowCount: keepBaseEvidence ? base.rowCount : other.rowCount,
    numericRows: keepBaseEvidence ? base.numericRows : other.numericRows,
    header: keepBaseEvidence ? base.header : other.header,
    horizontalRules: [...base.horizontalRules, ...other.horizontalRules],
    verticalRules: [...base.verticalRules, ...other.verticalRules],
    lane: keepBaseEvidence ? base.lane : other.lane,
  }
}

function mergeDrafts(
  ruleRegions: readonly DraftRegion[],
  alignedRegions: readonly DraftRegion[],
  bodySize: number,
): DraftRegion[] {
  const remaining = [...alignedRegions]
  const merged: DraftRegion[] = []
  for (const ruleRegion of ruleRegions) {
    let current = ruleRegion
    let matched = false
    for (let index = remaining.length - 1; index >= 0; index -= 1) {
      const candidate = remaining[index]
      if (candidate === undefined) continue
      if (!containsRegion(current, candidate, bodySize)) continue
      current = unionDraft(current, candidate)
      remaining.splice(index, 1)
      matched = true
    }
    if (matched) merged.push(current)
    else merged.push(ruleRegion)
  }
  for (const region of remaining) {
    merged.push(region)
  }
  return merged
}

function expandAlignedWithRules(
  drafts: readonly DraftRegion[],
  rules: NormalizedRules,
  input: DetectTableRegionsInput,
  bodySize: number,
): DraftRegion[] {
  return drafts.map((draft) => {
    if (draft.basis !== 'aligned') return draft
    let left = draft.x
    let top = draft.y
    let right = draft.x + draft.width
    let bottom = draft.y + draft.height
    const horizontal = rules.horizontal.filter((rule) => {
      const overlap = horizontalOverlap(left, right, rule)
      const narrower = Math.max(1, Math.min(right - left, rule.width))
      if (overlap / narrower < 0.6) return false
      return (
        rule.y >= top - Math.max(bodySize * 2.2, 18) &&
        rule.y + rule.height <= bottom + Math.max(bodySize * 2.2, 18)
      )
    })
    const vertical = rules.vertical.filter((rule) => {
      const overlap = Math.max(0, Math.min(bottom, rule.y + rule.height) - Math.max(top, rule.y))
      const narrower = Math.max(1, Math.min(bottom - top, rule.height))
      if (overlap / narrower < 0.5) return false
      const pad = Math.max(bodySize * 2.5, 20)
      return rule.x >= left - pad && rule.x + rule.width <= right + pad
    })
    if (horizontal.length === 0 && vertical.length === 0) return draft
    for (const rule of horizontal) {
      left = Math.min(left, rule.x)
      right = Math.max(right, rule.x + rule.width)
      top = Math.min(top, rule.y)
      bottom = Math.max(bottom, rule.y + rule.height)
    }
    for (const rule of vertical) {
      left = Math.min(left, rule.x)
      right = Math.max(right, rule.x + rule.width)
      top = Math.min(top, rule.y)
      bottom = Math.max(bottom, rule.y + rule.height)
    }
    const expanded: DraftRegion = {
      ...draft,
      x: left,
      y: top,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
      basis: 'rules+aligned',
      confidence: 0.95,
      horizontalRules: horizontal,
      verticalRules: vertical,
    }
    if (!Number.isFinite(expanded.x) || input.width <= 0) return draft
    return expanded
  })
}

/**
 * Detect only table regions with structural evidence: drawn rules and/or at
 * least three rows with aligned columns and repeated numeric/unit values.
 * Decorative lines, figures and ordinary paragraphs do not become tables.
 */
export function detectTableRegions(input: DetectTableRegionsInput): BilingualTableRegion[] {
  if (!(input.width > 0) || !(input.height > 0)) return []
  const bodySize =
    Number.isFinite(input.bodyFontSize) && input.bodyFontSize > 0 ? input.bodyFontSize : 10
  const columns: 1 | 2 = input.columns === 2 ? 2 : 1
  const rules = normalizeRules(input, bodySize)
  const aligned = alignedRowDrafts(input, bodySize, columns)
  const ruled = ruleDrafts(rules, input, bodySize, columns)
  const merged = mergeDrafts(ruled, aligned, bodySize)
  const expanded = expandAlignedWithRules(merged, rules, input, bodySize)
  const normalized = expanded
    .map((draft) => {
      const rect = clampRect(draft, input.width, input.height)
      return { ...draft, ...rect }
    })
    .filter(
      (draft) =>
        draft.width >= Math.max(60, input.width * 0.1) &&
        draft.height >= Math.max(18, bodySize * 1.2),
    )
    .sort((a, b) => a.y - b.y || a.x - b.x || b.width - a.width)
  return normalized.map((draft, index) => ({
    id: `p${input.page}-table-region-${index + 1}`,
    page: input.page,
    lane: draft.lane,
    x: draft.x,
    y: draft.y,
    width: draft.width,
    height: draft.height,
    basis: draft.basis,
    confidence: draft.confidence,
    columns: draft.columns,
    rowCount: draft.rowCount,
    numericRows: draft.numericRows,
    header: draft.header,
    continued: false,
  }))
}

function laneSpanFor(
  line: BilingualTableLineEvidence,
  context: TableCaptionContext,
  lines: readonly BilingualTableLineEvidence[],
): { center: number; span: number; left: number; right: number } {
  const columns: 1 | 2 = context.columns === 2 ? 2 : 1
  const lane = columns === 2 ? line.lane : 'full'
  const sameLane = lines.filter((candidate) => {
    if (columns !== 2) return true
    return candidate.lane === lane
  })
  if (sameLane.length > 0) {
    const left = Math.min(...sameLane.map((candidate) => candidate.x))
    const right = Math.max(...sameLane.map((candidate) => candidate.right))
    if (right - left >= context.width * 0.16) {
      return { center: (left + right) / 2, span: right - left, left, right }
    }
  }
  if (columns === 2) {
    const half = context.width / 2
    if (lane === 'left') {
      return { center: half / 2, span: half, left: 0, right: half }
    }
    if (lane === 'right') {
      return { center: half * 1.5, span: half, left: half, right: context.width }
    }
  }
  return { center: context.width / 2, span: context.width, left: 0, right: context.width }
}

function isBoldLike(line: BilingualTableLineEvidence, bodyFontName: string): boolean {
  return (
    /bold|black|semibold|demi|heavy|extrabold/i.test(line.fontName) ||
    (line.fontName.length > 0 && bodyFontName.length > 0 && line.fontName !== bodyFontName)
  )
}

function proseLike(
  line: BilingualTableLineEvidence,
  cluster: readonly BilingualTableLineEvidence[],
  context: TableCaptionContext,
  laneSpan: { span: number },
): boolean {
  if (cluster.length !== 1) return false
  if (tableCaptionKind(line.text) !== undefined) return false
  const bodySize = context.bodyFontSize
  if (Math.abs(line.fontSize - bodySize) > bodySize * 0.16) return false
  if (context.bodyFontName && line.fontName !== context.bodyFontName) return false
  const text = compactText(line.text)
  const words = text.split(/\s+/).filter(Boolean)
  const cjk = (text.match(/[\u3400-\u9fff]/g) ?? []).length
  if (words.length < 4 && cjk < 10) return false
  const width = line.right - line.x
  return width >= Math.max(60, laneSpan.span * 0.28)
}

function nearbyProse(
  line: BilingualTableLineEvidence,
  context: TableCaptionContext,
  laneSpan: { span: number },
): { above: boolean; below: boolean } {
  const lane = context.columns === 2 ? line.lane : 'full'
  const candidates = context.lines.filter((candidate) => {
    if (candidate === line) return false
    if (context.columns === 2 && candidate.lane !== lane) return false
    const delta = candidate.baseline - line.baseline
    return Math.abs(delta) > 0.2 && Math.abs(delta) <= Math.max(context.bodyFontSize * 4, 40)
  })
  const clusters = clusterRows(candidates, context.bodyFontSize).filter(
    (cluster) =>
      Math.abs(cluster.baseline - line.baseline) <=
      Math.max(context.bodyFontSize * 1.95, line.fontSize * 1.95),
  )
  let above = false
  let below = false
  for (const cluster of clusters) {
    const first = cluster.lines[0]
    if (first === undefined || !proseLike(first, cluster.lines, context, laneSpan)) continue
    if (cluster.baseline < line.baseline) above = true
    else below = true
  }
  return { above, below }
}

function regionNear(
  line: BilingualTableLineEvidence,
  region: BilingualTableRegion,
  context: TableCaptionContext,
): 'above' | 'below' | undefined {
  const columns: 1 | 2 = context.columns === 2 ? 2 : 1
  if (
    columns === 2 &&
    line.lane !== region.lane &&
    line.lane !== 'full' &&
    region.lane !== 'full'
  ) {
    return undefined
  }
  const lineLeft = line.x
  const lineRight = line.right
  const overlap = Math.min(lineRight, region.x + region.width) - Math.max(lineLeft, region.x)
  const narrower = Math.max(1, Math.min(lineRight - lineLeft, region.width))
  const lineCenter = (lineLeft + lineRight) / 2
  const regionCenter = region.x + region.width / 2
  const horizontal =
    overlap / narrower >= 0.2 ||
    Math.abs(lineCenter - regionCenter) <=
      Math.max(bodySizeFromContext(context) * 5, region.width * 0.55)
  if (!horizontal) return undefined
  const bodySize = bodySizeFromContext(context)
  const belowGap = region.y - line.bottom
  if (belowGap >= -Math.max(2, bodySize * 0.7) && belowGap <= Math.max(64, bodySize * 6.5)) {
    return 'above'
  }
  const aboveGap = line.top - (region.y + region.height)
  if (aboveGap >= -Math.max(2, bodySize * 0.7) && aboveGap <= Math.max(36, bodySize * 3.5)) {
    return 'below'
  }
  return undefined
}

function bodySizeFromContext(context: TableCaptionContext): number {
  return Number.isFinite(context.bodyFontSize) && context.bodyFontSize > 0
    ? context.bodyFontSize
    : 10
}

/**
 * Decide whether a bare `Table 2` style line is a caption using independent
 * typography, prose-flow and nearby-table-region signals. Whole-line syntax
 * already excludes "Table 2 summarizes..." and "见 Table 2".
 */
export function recognizeTableCaption(
  line: BilingualTableLineEvidence,
  context: TableCaptionContext,
): TableCaptionDecision | undefined {
  const kind = tableCaptionKind(line.text)
  if (kind !== 'bare-label' && kind !== 'continued-label') return undefined
  const bodySize = bodySizeFromContext(context)
  const laneSpan = laneSpanFor(line, context, context.lines)
  const width = line.right - line.x
  if (
    !Number.isFinite(width) ||
    width <= 0 ||
    width > Math.max(laneSpan.span * 1.05, 80) ||
    line.x < -2 ||
    line.right > context.width + 2
  ) {
    return undefined
  }
  const center = (line.x + line.right) / 2
  const centered =
    Math.abs(center - laneSpan.center) <= Math.max(bodySize * 2.5, laneSpan.span * 0.07, 16)
  const bold = isBoldLike(line, context.bodyFontName)
  const larger = line.fontSize >= bodySize * 1.03
  const pageInterior = line.top >= context.height * 0.055 && line.bottom <= context.height * 0.95
  const explicitContinuation = kind === 'continued-label'
  const nearby = (context.regions ?? []).filter(
    (region) => region.confidence >= 0.65 && regionNear(line, region, context) !== undefined,
  )
  const neighbors = nearbyProse(line, context, laneSpan)
  const embedded =
    (neighbors.above && neighbors.below) ||
    ((neighbors.above || neighbors.below) &&
      !centered &&
      !bold &&
      !explicitContinuation &&
      nearby.length === 0)
  let score = 0
  const reasons: string[] = []
  if (explicitContinuation) {
    score += 0.5
    reasons.push('continued-label')
  }
  if (nearby.length > 0) {
    score += 0.58
    reasons.push('adjacent-table-region')
  }
  if (bold) {
    score += 0.25
    reasons.push('distinct-font')
  }
  if (larger) {
    score += 0.12
    reasons.push('larger-type')
  }
  if (centered) {
    score += 0.22
    reasons.push('centered')
  }
  if (!neighbors.above && !neighbors.below) {
    score += 0.08
    reasons.push('isolated-line')
  }
  if (pageInterior) {
    score += 0.04
    reasons.push('within-content-area')
  }
  if (embedded) {
    score -= 0.7
    reasons.push('embedded-in-prose')
  }
  if (!pageInterior && !explicitContinuation && nearby.length === 0) score -= 0.3
  if (score < 0.58) return undefined
  return { kind, confidence: Math.min(1, score), reasons }
}

interface RankedAssociation {
  association: TableCaptionAssociation
  score: number
}

/**
 * Match table captions one-to-one with detected regions. Placement and
 * horizontal overlap must both agree, so side-by-side tables never pair
 * across the gutter and a caption below/above a figure is left alone.
 */
export function associateTableCaptions(
  captions: readonly BilingualTableCaptionRef[],
  regions: readonly BilingualTableRegion[],
  options: { bodyFontSize?: number } = {},
): TableCaptionAssociation[] {
  const bodySize = options.bodyFontSize ?? 10
  const ranked: RankedAssociation[] = []
  for (const caption of captions) {
    if (!/^\s*Table\b/i.test(caption.text)) continue
    const captionRight = caption.x + caption.width
    const captionBottom = caption.y + caption.height
    const captionCenter = (caption.x + captionRight) / 2
    const continued = isContinuationCaptionText(caption.text)
    for (const region of regions) {
      if (caption.lane !== region.lane && caption.lane !== 'full' && region.lane !== 'full') {
        continue
      }
      const regionRight = region.x + region.width
      const regionBottom = region.y + region.height
      const overlap = Math.min(captionRight, regionRight) - Math.max(caption.x, region.x)
      const narrower = Math.max(1, Math.min(caption.width, region.width))
      const regionCenter = region.x + region.width / 2
      if (
        overlap / narrower < 0.25 &&
        Math.abs(captionCenter - regionCenter) > Math.max(bodySize * 5, region.width * 0.42)
      ) {
        continue
      }
      const belowGap = region.y - captionBottom
      const aboveGap = caption.y - regionBottom
      let placement: 'above' | 'below' | undefined
      let gap = 0
      if (belowGap >= -Math.max(2, bodySize * 0.6) && belowGap <= Math.max(64, bodySize * 6.5)) {
        placement = 'above'
        gap = Math.max(0, belowGap)
      } else if (
        aboveGap >= -Math.max(2, bodySize * 0.6) &&
        aboveGap <= Math.max(36, bodySize * 3.5)
      ) {
        placement = 'below'
        gap = Math.max(0, aboveGap)
      }
      if (placement === undefined) continue
      const centerOffset = Math.abs(captionCenter - regionCenter) / Math.max(1, region.width)
      const placementPenalty = placement === 'below' ? 8 : 0
      const score = gap + centerOffset * 26 + placementPenalty
      ranked.push({
        score,
        association: {
          captionId: caption.id,
          regionId: region.id,
          placement,
          confidence: Math.max(0.6, Math.min(0.99, region.confidence - centerOffset * 0.3)),
          continued,
        },
      })
    }
  }
  ranked.sort(
    (a, b) =>
      a.score - b.score ||
      a.association.captionId.localeCompare(b.association.captionId) ||
      a.association.regionId.localeCompare(b.association.regionId),
  )
  const usedCaptions = new Set<string>()
  const usedRegions = new Set<string>()
  const result: TableCaptionAssociation[] = []
  for (const candidate of ranked) {
    const { captionId, regionId } = candidate.association
    if (usedCaptions.has(captionId) || usedRegions.has(regionId)) continue
    usedCaptions.add(captionId)
    usedRegions.add(regionId)
    result.push(candidate.association)
  }
  return result.sort(
    (a, b) => a.captionId.localeCompare(b.captionId) || a.regionId.localeCompare(b.regionId),
  )
}

interface AttachedTable {
  region: BilingualTableRegion
  pageHeight: number
}

function similarColumns(a: BilingualTableRegion, b: BilingualTableRegion): boolean {
  if (a.columns.length < 2 || a.columns.length !== b.columns.length) return false
  if (Math.abs(a.width - b.width) > Math.max(18, a.width * 0.18)) return false
  const relative = (region: BilingualTableRegion): number[] =>
    region.columns.map((column) => (column - region.x) / Math.max(1, region.width))
  const left = relative(a)
  const right = relative(b)
  return left.every((value, index) => {
    const other = right[index]
    return other !== undefined && Math.abs(value - other) <= 0.08
  })
}

function sameHeader(a: readonly string[], b: readonly string[]): boolean {
  if (a.length < 2 || a.length !== b.length) return false
  return a.every((token, index) => token === b[index])
}

interface ContinuationCues {
  explicit: boolean
  sameLabel: boolean
  repeatedHeader: boolean
  repeatedColumns: boolean
  nearTop: boolean
  previousNearBottom: boolean
  labelsDiffer: boolean
}

function continuationCues(previous: AttachedTable, next: AttachedTable): ContinuationCues {
  const previousLabel = tableCaptionNumber(previous.region.captionText ?? '')
  const nextLabel = tableCaptionNumber(next.region.captionText ?? '')
  return {
    explicit: isContinuationCaptionText(next.region.captionText ?? ''),
    sameLabel:
      previousLabel !== undefined && nextLabel !== undefined && previousLabel === nextLabel,
    repeatedHeader: sameHeader(previous.region.header, next.region.header),
    repeatedColumns: similarColumns(previous.region, next.region),
    nearTop: next.region.y <= next.pageHeight * 0.33,
    previousNearBottom: previous.region.y + previous.region.height >= previous.pageHeight * 0.55,
    labelsDiffer:
      previousLabel !== undefined && nextLabel !== undefined && previousLabel !== nextLabel,
  }
}

function evaluateContinuation(
  previous: AttachedTable,
  next: AttachedTable,
  samePage: boolean,
): { reasons: TableContinuationReason[]; confidence: number } | undefined {
  const cues = continuationCues(previous, next)
  if (cues.labelsDiffer) return undefined
  const reasons: TableContinuationReason[] = []
  let confidence = 0
  if (cues.explicit) {
    reasons.push('continued-label')
    confidence += 0.4
  }
  if (cues.sameLabel) {
    reasons.push('repeated-table-label')
    confidence += 0.35
  }
  if (cues.repeatedHeader) {
    reasons.push('repeated-header')
    confidence += 0.2
  }
  if (cues.repeatedColumns) {
    reasons.push('repeated-columns')
    confidence += 0.15
  }
  let qualifies = false
  if (samePage) {
    qualifies =
      (cues.explicit && (cues.sameLabel || cues.repeatedHeader || cues.repeatedColumns)) ||
      (cues.sameLabel && cues.repeatedHeader)
  } else if (cues.explicit && cues.sameLabel) {
    qualifies = true
  } else if (!cues.explicit && cues.sameLabel && cues.nearTop) {
    qualifies = true
  } else if (cues.explicit && (cues.repeatedHeader || cues.repeatedColumns) && cues.nearTop) {
    qualifies = true
  } else if (
    cues.explicit &&
    cues.previousNearBottom &&
    cues.nearTop &&
    tableCaptionNumber(previous.region.captionText ?? '') === undefined &&
    tableCaptionNumber(next.region.captionText ?? '') === undefined
  ) {
    reasons.push('page-boundary')
    qualifies = true
  } else if (
    !cues.explicit &&
    cues.repeatedHeader &&
    cues.repeatedColumns &&
    cues.nearTop &&
    cues.previousNearBottom &&
    (tableCaptionNumber(previous.region.captionText ?? '') === undefined ||
      tableCaptionNumber(next.region.captionText ?? '') === undefined)
  ) {
    reasons.push('page-boundary')
    qualifies = true
  }
  if (!qualifies || confidence < 0.35) return undefined
  return {
    reasons,
    confidence: Math.min(1, Math.round(confidence * 100) / 100),
  }
}

/**
 * Link repeated/continued table crops across pages (or two crops on one page)
 * purely as metadata. Models and their per-page crop rectangles are untouched.
 */
export function associateTableContinuations(
  pages: readonly BilingualPageModel[],
): TableContinuationLink[] {
  const attached: AttachedTable[] = []
  for (const model of pages) {
    for (const region of model.tableRegions ?? []) {
      if (region.tableBlockId === undefined) continue
      if (
        !model.blocks.some((block) => block.id === region.tableBlockId && block.kind === 'table')
      ) {
        continue
      }
      attached.push({ region, pageHeight: model.height })
    }
  }
  attached.sort(
    (a, b) =>
      a.region.page - b.region.page ||
      a.region.y - b.region.y ||
      a.region.x - b.region.x ||
      a.region.id.localeCompare(b.region.id),
  )
  const links: TableContinuationLink[] = []
  const linkedNext = new Set<string>()
  for (let index = 0; index < attached.length; index += 1) {
    const next = attached[index]
    if (next === undefined) continue
    if (linkedNext.has(next.region.id)) continue
    const previousCandidates = attached
      .slice(0, index)
      .filter(
        (candidate) =>
          candidate.region.page === next.region.page ||
          candidate.region.page === next.region.page - 1,
      )
    let best:
      | {
          previous: AttachedTable
          samePage: boolean
          reasons: TableContinuationReason[]
          confidence: number
          score: number
        }
      | undefined
    for (const previous of previousCandidates) {
      const samePage = previous.region.page === next.region.page
      const evaluated = evaluateContinuation(previous, next, samePage)
      if (evaluated === undefined) continue
      const score =
        evaluated.confidence * 100 +
        (samePage ? 4 : 0) -
        Math.abs(next.region.y - previous.region.y) * 0.01
      if (best === undefined || score > best.score) {
        best = {
          previous,
          samePage,
          reasons: evaluated.reasons,
          confidence: evaluated.confidence,
          score,
        }
      }
    }
    if (best === undefined) continue
    const previousTableId = best.previous.region.tableBlockId
    const nextTableId = next.region.tableBlockId
    if (previousTableId === undefined || nextTableId === undefined) continue
    links.push({
      previousTableId,
      nextTableId,
      previousRegionId: best.previous.region.id,
      nextRegionId: next.region.id,
      previousPage: best.previous.region.page,
      nextPage: next.region.page,
      samePage: best.samePage,
      reasons: best.reasons,
      confidence: best.confidence,
    })
    linkedNext.add(next.region.id)
  }
  return links
}

/**
 * Return copies with continuation links on table blocks/regions. Crop bounds,
 * pages and all text remain unchanged; this is association metadata only.
 */
export function applyTableContinuationLinks(
  pages: readonly BilingualPageModel[],
  links: readonly TableContinuationLink[] = associateTableContinuations(pages),
): BilingualPageModel[] {
  const incoming = new Map<string, string>()
  const outgoing = new Map<string, string>()
  for (const link of links) {
    outgoing.set(link.previousTableId, link.nextTableId)
    incoming.set(link.nextTableId, link.previousTableId)
  }
  return pages.map((model) => {
    let changed = false
    const blocks = model.blocks.map((block) => {
      if (block.kind !== 'table') return block
      const continuationOf = incoming.get(block.id)
      const continuedTo = outgoing.get(block.id)
      if (continuationOf === undefined && continuedTo === undefined) return block
      changed = true
      return {
        ...block,
        ...(continuationOf === undefined ? {} : { continuationOf }),
        ...(continuedTo === undefined ? {} : { continuedTo }),
        ...(continuationOf === undefined ? {} : { continued: true }),
      }
    })
    const tableRegions = (model.tableRegions ?? []).map((region) => {
      if (region.tableBlockId === undefined) return region
      const continuationOf = incoming.get(region.tableBlockId)
      const continuedTo = outgoing.get(region.tableBlockId)
      if (continuationOf === undefined && continuedTo === undefined) return region
      changed = true
      return {
        ...region,
        ...(continuationOf === undefined ? {} : { continuationOf }),
        ...(continuedTo === undefined ? {} : { continuedTo }),
        ...(continuationOf === undefined ? {} : { continued: true }),
      }
    })
    if (!changed) return model
    return {
      ...model,
      blocks,
      ...(model.tableRegions === undefined ? {} : { tableRegions }),
    }
  })
}
