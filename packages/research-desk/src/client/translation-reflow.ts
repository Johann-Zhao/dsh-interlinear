/**
 * "图文阅读" content planner (docs/25).
 *
 * The strict in-place layout can only replace text where nothing touches a
 * drawing; one conflicting title/caption used to push a whole page into plain
 * continuous text and lose its figures. This module is a pure, DOM-free
 * planner that turns a parsed page, its reading units (Chinese translations)
 * and the recorded PDF drawing bounds into an ordered list of:
 *
 * - text units (title / heading / body / caption ...), and
 * - original-image regions: figure + caption, table + caption, the author /
 *   affiliation strip of page 1, and leftover non-prose originals (formulas).
 *
 * Regions are page fractions with a top-left origin, so the reader can crop
 * them from the rendered original page canvas at any zoom without re-reading
 * the PDF or calling a model. Nothing here mutates the translation cache.
 */
import type { ParsedPage, TextBlock } from '../shared/documents.js'
import {
  analyzePageStructure,
  isRunningHeaderOrFooter,
  type PageStructure,
} from '../shared/translation-structure.js'
import type { InPlaceSelectionBox, TranslationReadingUnit } from './translation-state.js'

/** Page fractions (0..1), origin top-left. */
export interface ReflowRect {
  x: number
  y: number
  width: number
  height: number
}

export type ReflowGraphicsBox = ReflowRect

export type ReflowRegionKind = 'figure' | 'table' | 'frontmatter' | 'original'

export interface ReflowRegionEntry {
  kind: ReflowRegionKind
  id: string
  region: ReflowRect
  /** Caption unit rendered directly under (figure/table) or above the image. */
  caption?: TranslationReadingUnit
  captionPosition: 'above' | 'below'
  label: string
  /** Parsed block ids covered by the region (captions excluded). */
  sourceIds: string[]
}

export type ReflowEntry =
  | { kind: 'text'; unit: TranslationReadingUnit; order: number }
  | (ReflowRegionEntry & { order: number })

export interface ReflowContent {
  page: number
  entries: ReflowEntry[]
  regions: ReflowRegionEntry[]
  captionIds: string[]
}

export interface BuildReflowInput {
  page: ParsedPage
  units: readonly TranslationReadingUnit[]
  graphics?: readonly ReflowGraphicsBox[]
}

// Like the Host filter, a caption lead must end with punctuation or the number
// itself: "Figure 3 shows…" in running text is not a caption.
const CAPTION_BLOCK = /^\s*(figure|fig\.?|table)\s*([A-Za-z]?\d+|[IVXLC]+)(?=\s*[:.]|\s*$)/i
const MATH_SIGNAL = /[=≈≤≥∼←→∑∫√±×÷∞∂∇θ]/
const FURNITURE_TEXT =
  /^(?:arxiv\s*:|preprint\b|proceedings\b|advanced engineering informatics|ieee transactions|doi\s*:|published as\b)/i
const SENTENCE_END = /[.!?。！？…]["'”’)\]]*$/u
const CONTINUATION_START = /^(?:[a-z0-9(]|[,;:)\]}])/u
const HEADING_OR_LIST_START =
  /^\s*(?:\(?\d{1,2}[.)]\s|\d+(?:\.\d+)+\.?\s|[•·▪◦●‣–—-]\s+|\(?[a-z]\)\s+)/u

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function clampRect(rect: ReflowRect): ReflowRect {
  const x0 = clamp01(rect.x)
  const y0 = clamp01(rect.y)
  const x1 = clamp01(rect.x + rect.width)
  const y1 = clamp01(rect.y + rect.height)
  return { x: x0, y: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) }
}

function unionRects(rects: readonly ReflowRect[]): ReflowRect | undefined {
  const first = rects[0]
  if (first === undefined) return undefined
  let x0 = first.x
  let y0 = first.y
  let x1 = first.x + first.width
  let y1 = first.y + first.height
  for (const rect of rects.slice(1)) {
    x0 = Math.min(x0, rect.x)
    y0 = Math.min(y0, rect.y)
    x1 = Math.max(x1, rect.x + rect.width)
    y1 = Math.max(y1, rect.y + rect.height)
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

function expandRect(rect: ReflowRect, padX: number, padY: number): ReflowRect {
  return clampRect({
    x: rect.x - padX,
    y: rect.y - padY,
    width: rect.width + padX * 2,
    height: rect.height + padY * 2,
  })
}

function horizontalOverlap(a: ReflowRect, b: ReflowRect): number {
  return Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
}

function overlapArea(a: ReflowRect, b: ReflowRect): number {
  const dx = horizontalOverlap(a, b)
  const dy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return dx > 0 && dy > 0 ? dx * dy : 0
}

function centerInside(inner: ReflowRect, outer: ReflowRect, margin = 0): boolean {
  const cx = inner.x + inner.width / 2
  const cy = inner.y + inner.height / 2
  return (
    cx >= outer.x - margin &&
    cx <= outer.x + outer.width + margin &&
    cy >= outer.y - margin &&
    cy <= outer.y + outer.height + margin
  )
}

/** Parse a figure/table caption lead such as "Figure 2." or "Table 1:". */
export function captionInfoOf(
  text: string,
): { kind: 'figure' | 'table'; label: string } | undefined {
  const match = CAPTION_BLOCK.exec(text)
  if (match === null) return undefined
  const table = /^table$/i.test(match[1] ?? '')
  const number = (match[2] ?? '').toUpperCase()
  return { kind: table ? 'table' : 'figure', label: `${table ? '表' : '图'} ${number}` }
}

function blockIndexMap(page: ParsedPage): Map<string, number> {
  return new Map(page.blocks.map((block, index) => [block.id, index]))
}

/** Normalised top-origin rectangle of a parsed block (handles negative extents). */
export function blockRectOf(page: ParsedPage, block: TextBlock): ReflowRect {
  if (page.width <= 0 || page.height <= 0) return { x: 0, y: 0, width: 0, height: 0 }
  const x0 = Math.min(block.rect.x, block.rect.x + block.rect.width)
  const x1 = Math.max(block.rect.x, block.rect.x + block.rect.width)
  const yBottom = Math.min(block.rect.y, block.rect.y + block.rect.height)
  const yTop = Math.max(block.rect.y, block.rect.y + block.rect.height)
  return clampRect({
    x: x0 / page.width,
    y: (page.height - yTop) / page.height,
    width: (x1 - x0) / page.width,
    height: (yTop - yBottom) / page.height,
  })
}

function unitBlockIds(unit: TranslationReadingUnit): string[] {
  if (unit.sourceIds !== undefined && unit.sourceIds.length > 0) return [...unit.sourceIds]
  return unit.parentId === undefined ? [unit.id] : [unit.id, unit.parentId]
}

interface IndexedUnit {
  unit: TranslationReadingUnit
  blockIds: string[]
  blocks: TextBlock[]
  order: number
}

function indexUnits(page: ParsedPage, units: readonly TranslationReadingUnit[]): IndexedUnit[] {
  const blockById = new Map(page.blocks.map((block) => [block.id, block]))
  const blockOrder = blockIndexMap(page)
  return units.map((unit) => {
    const blockIds = unitBlockIds(unit)
    const blocks = blockIds.flatMap((id) => {
      const block = blockById.get(id)
      return block === undefined ? [] : [block]
    })
    const order = Math.min(
      Number.POSITIVE_INFINITY,
      ...blockIds.map((id) => blockOrder.get(id) ?? Number.POSITIVE_INFINITY),
    )
    return { unit, blockIds, blocks, order }
  })
}

function captionOfUnit(
  indexed: IndexedUnit,
): { kind: 'figure' | 'table'; label: string } | undefined {
  if (indexed.unit.role === 'caption') {
    for (const block of indexed.blocks) {
      const info = captionInfoOf(block.text)
      if (info !== undefined) return info
    }
    return { kind: 'figure', label: '图' }
  }
  for (const block of indexed.blocks) {
    const info = captionInfoOf(block.text)
    if (info !== undefined) return info
  }
  return undefined
}

function joinChinese(left: string, right: string): string {
  const a = left.trimEnd()
  const b = right.trimStart()
  if (a === '') return b
  if (b === '') return a
  if (/[A-Za-z0-9]$/u.test(a) && /^[A-Za-z0-9]/u.test(b)) return `${a} ${b}`
  return `${a}${b}`
}

/**
 * Legacy v2 caches sometimes split one caption into a "Figure N. ..." block
 * followed by plain body blocks on the next visual lines. Join such following
 * blocks back into the caption so the caption reads as one paragraph beside
 * its figure instead of leaking into the body.
 */
function mergeCaptionContinuations(
  indexed: readonly IndexedUnit[],
  page: ParsedPage,
): IndexedUnit[] {
  const result: IndexedUnit[] = []
  for (let at = 0; at < indexed.length; at += 1) {
    const current = indexed[at]
    if (current === undefined) continue
    const info = captionOfUnit(current)
    if (info === undefined) {
      result.push(current)
      continue
    }
    let merged: IndexedUnit = { ...current, unit: { ...current.unit } }
    let nextAt = at + 1
    while (nextAt < indexed.length) {
      const next = indexed[nextAt]
      if (next === undefined) break
      const previousBlock = merged.blocks.at(-1)
      // A completed caption sentence ends the caption, even if the next body
      // block happens to sit on the following line.
      if (previousBlock !== undefined && SENTENCE_END.test(previousBlock.text.trim())) break
      const nextUnit = next.unit
      if (
        nextUnit.state === 'pending' ||
        nextUnit.zh === undefined ||
        nextUnit.zh.trim() === '' ||
        (nextUnit.role !== 'body' && nextUnit.role !== 'abstract')
      ) {
        break
      }
      if (next.blocks.length !== 1) break
      const lastBlock = merged.blocks.at(-1)
      const nextBlock = next.blocks[0]
      if (lastBlock === undefined || nextBlock === undefined) break
      const a = blockRectOf(page, lastBlock)
      const b = blockRectOf(page, nextBlock)
      const gap = b.y - (a.y + a.height)
      const overlap = horizontalOverlap(a, b)
      const adjacent =
        gap >= -0.012 &&
        gap <= Math.max(0.004, b.height * 1.8) &&
        overlap >= Math.min(a.width, b.width) * 0.3
      if (!adjacent) break
      const before = merged.unit
      merged = {
        ...merged,
        unit: {
          ...before,
          zh: joinChinese(before.zh ?? '', nextUnit.zh ?? ''),
          sourceText: `${before.sourceText.trim()} ${nextUnit.sourceText.trim()}`.trim(),
          sourceIds: [...(before.sourceIds ?? merged.blockIds), ...next.blockIds],
        },
        blockIds: [...merged.blockIds, ...next.blockIds],
        blocks: [...merged.blocks, ...next.blocks],
      }
      nextAt += 1
    }
    result.push(merged)
    at = nextAt - 1
  }
  return result
}

/**
 * Legacy whole-block caches split a paragraph at page-block boundaries (a
 * column break, a hyphenated word, an inline figure). Join consecutive body
 * units that are clearly one sentence: the previous unit has no terminal
 * punctuation and the next one starts like a continuation (lowercase / digit /
 * punctuation), or a hyphenated word runs across a column break. Numbered
 * headings and list items are never merged.
 */
function mergeLegacyParagraphs(indexed: readonly IndexedUnit[], page: ParsedPage): IndexedUnit[] {
  const result: IndexedUnit[] = []
  for (const entry of indexed) {
    const previous = result.at(-1)
    let merged: IndexedUnit = entry
    if (
      previous !== undefined &&
      previous.unit.role === 'body' &&
      entry.unit.role === 'body' &&
      previous.unit.state !== 'pending' &&
      entry.unit.state !== 'pending' &&
      (previous.unit.zh ?? '').trim() !== '' &&
      (entry.unit.zh ?? '').trim() !== '' &&
      previous.blocks.length > 0 &&
      entry.blocks.length > 0
    ) {
      const lastBlock = previous.blocks.at(-1)
      const firstBlock = entry.blocks[0]
      if (lastBlock !== undefined && firstBlock !== undefined) {
        const previousSource = previous.unit.sourceText.trim()
        const nextSource = entry.unit.sourceText.trim()
        const hyphenated = /[A-Za-z]-$/.test(previousSource)
        const openEnd =
          !SENTENCE_END.test(previousSource) && !/[：:；;]['"”’)\]]*$/u.test(previousSource)
        const continues =
          CONTINUATION_START.test(nextSource) && !HEADING_OR_LIST_START.test(nextSource)
        const a = blockRectOf(page, lastBlock)
        const b = blockRectOf(page, firstBlock)
        const gap = b.y - (a.y + a.height)
        const sameBand =
          horizontalOverlap(a, b) >= Math.min(a.width, b.width) * 0.35 &&
          gap >= -0.012 &&
          gap <= Math.max(0.008, b.height * 0.8)
        const crossColumnHyphen = hyphenated && /^[a-z]/.test(nextSource)
        if (continues && openEnd && (sameBand || crossColumnHyphen)) {
          merged = {
            ...previous,
            unit: {
              ...previous.unit,
              zh: joinChinese(previous.unit.zh ?? '', entry.unit.zh ?? ''),
              sourceText: `${previousSource} ${nextSource}`.trim(),
              sourceIds: [...(previous.unit.sourceIds ?? previous.blockIds), ...entry.blockIds],
            },
            blockIds: [...previous.blockIds, ...entry.blockIds],
            blocks: [...previous.blocks, ...entry.blocks],
          }
          result[result.length - 1] = merged
          continue
        }
      }
    }
    result.push(merged)
  }
  return result
}

interface BoxCluster extends ReflowRect {
  count: number
}

/** Cluster drawing boxes whose gap is at most `tolX` / `tolY` page fractions. */
export function clusterGraphics(
  boxes: readonly ReflowGraphicsBox[],
  tolX = 0.012,
  tolY = 0.012,
): BoxCluster[] {
  const valid = boxes
    .map((box) => clampRect(box))
    .filter((box) => box.width > 0.0005 && box.height > 0.0005)
  const parent = valid.map((_, index) => index)
  const find = (index: number): number => {
    let root = index
    while ((parent[root] ?? root) !== root) root = parent[root] ?? root
    let cursor = index
    while ((parent[cursor] ?? cursor) !== root) {
      const next = parent[cursor] ?? cursor
      parent[cursor] = root
      cursor = next
    }
    return root
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  for (let i = 0; i < valid.length; i += 1) {
    const a = valid[i]
    if (a === undefined) continue
    for (let j = i + 1; j < valid.length; j += 1) {
      const b = valid[j]
      if (b === undefined) continue
      const nearX = a.x - tolX <= b.x + b.width && b.x <= a.x + a.width + tolX
      const nearY = a.y - tolY <= b.y + b.height && b.y <= a.y + a.height + tolY
      if (nearX && nearY) union(i, j)
    }
  }
  const merged = new Map<number, BoxCluster>()
  for (const [index, box] of valid.entries()) {
    const root = find(index)
    const current = merged.get(root)
    if (current === undefined) {
      merged.set(root, { ...box, count: 1 })
    } else {
      const x0 = Math.min(current.x, box.x)
      const y0 = Math.min(current.y, box.y)
      const x1 = Math.max(current.x + current.width, box.x + box.width)
      const y1 = Math.max(current.y + current.height, box.y + box.height)
      merged.set(root, {
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
        count: current.count + 1,
      })
    }
  }
  return [...merged.values()]
}

function isFurnitureBlock(
  page: ParsedPage,
  block: TextBlock,
  structure: PageStructure,
  rect: ReflowRect,
): boolean {
  const text = block.text.trim()
  if (text === '') return true
  if (isRunningHeaderOrFooter(page, block, structure)) return true
  if (FURNITURE_TEXT.test(text)) return true
  if (/^(?:\d{1,4}|[ivxlcdm]{1,6})$/i.test(text)) return true
  if (!/\p{L}/u.test(text)) return true
  if (rect.height <= 0.0005 || rect.width <= 0.0005) return true
  if (text.length < 2 && block.headingLevel === undefined) return true
  return false
}

function proseBlockIds(
  page: ParsedPage,
  indexed: readonly IndexedUnit[],
): Map<string, IndexedUnit> {
  const map = new Map<string, IndexedUnit>()
  for (const entry of indexed) {
    for (const block of entry.blocks) map.set(block.id, entry)
  }
  return map
}

function candidateAbove(
  caption: ReflowRect,
  band: { left: number; right: number },
  clusters: readonly BoxCluster[],
  acceptGap = 0.06,
): BoxCluster | undefined {
  let best: { cluster: BoxCluster; gap: number } | undefined
  for (const cluster of clusters) {
    const overlap = Math.min(band.right, cluster.x + cluster.width) - Math.max(band.left, cluster.x)
    if (overlap < cluster.width * 0.45) continue
    const gap = caption.y - (cluster.y + cluster.height)
    if (gap < -0.004 || gap > acceptGap) continue
    if (best === undefined || gap < best.gap) best = { cluster, gap }
  }
  return best?.cluster
}

function candidateBelow(
  caption: ReflowRect,
  band: { left: number; right: number },
  clusters: readonly BoxCluster[],
  limit = 1,
  acceptGap = 0.06,
): BoxCluster | undefined {
  let best: { cluster: BoxCluster; gap: number } | undefined
  for (const cluster of clusters) {
    const overlap = Math.min(band.right, cluster.x + cluster.width) - Math.max(band.left, cluster.x)
    if (overlap < cluster.width * 0.45) continue
    const gap = cluster.y - (caption.y + caption.height)
    if (gap < -0.004 || gap > acceptGap) continue
    if (cluster.y + cluster.height > limit + 0.004) continue
    if (best === undefined || gap < best.gap) best = { cluster, gap }
  }
  return best?.cluster
}

function rectConflicts(
  region: ReflowRect,
  page: ParsedPage,
  indexed: readonly IndexedUnit[],
  skip: IndexedUnit,
): boolean {
  for (const entry of indexed) {
    if (entry === skip) continue
    for (const block of entry.blocks) {
      if (entry.unit.role === 'caption') continue
      const rect = blockRectOf(page, block)
      if (rect.width <= 0 || rect.height <= 0) continue
      if (!centerInside(rect, region)) continue
      const share = overlapArea(rect, region) / (rect.width * rect.height)
      if (share >= 0.25 && (entry.unit.zh ?? '').trim() !== '') return true
    }
  }
  return false
}

interface RegionDraft {
  entry: ReflowRegionEntry
  order: number
}

function columnExtents(
  indexed: readonly IndexedUnitWithRects[],
  regions: readonly RegionDraft[],
): {
  left: number
  right: number
} {
  let left = 1
  let right = 0
  const include = (rect: ReflowRect): void => {
    if (rect.width <= 0) return
    left = Math.min(left, rect.x)
    right = Math.max(right, rect.x + rect.width)
  }
  for (const entry of indexed) for (const rect of entry.rects) include(rect)
  for (const draft of regions) include(draft.entry.region)
  if (right <= left) return { left: 0, right: 1 }
  return { left, right }
}

interface IndexedUnitWithRects extends IndexedUnit {
  rects: ReflowRect[]
}

function withRects(indexed: readonly IndexedUnit[], page: ParsedPage): IndexedUnitWithRects[] {
  return indexed.map((entry) => ({
    ...entry,
    rects: entry.blocks.map((block) => blockRectOf(page, block)),
  }))
}

/**
 * Build the ordered reflow content list for one page.
 * `units` are the page's reading units (already grouped / pending-marked by
 * `analyzeTranslationPage`); the function never mutates them.
 */
export function buildReflowContent(input: BuildReflowInput): ReflowContent {
  const { page } = input
  const graphics = (input.graphics ?? []).map((box) => clampRect(box))
  const baseIndexed = indexUnits(page, input.units)
  const mergedBase = mergeCaptionContinuations(baseIndexed, page)
  const indexed = withRects(mergeLegacyParagraphs(mergedBase, page), page)
  const structure = analyzePageStructure(page)
  const blockOrder = blockIndexMap(page)
  const clusters = clusterGraphics(graphics)
  // A thin full-width rule above the body is the running-header separator; it
  // must not be dragged into a figure crop (pdf.js clusters it with the
  // figure when the gap is small).
  const runningHeaderBottom = page.blocks
    .filter((block) => isRunningHeaderOrFooter(page, block, structure))
    .map((block) => blockRectOf(page, block))
    .filter((rect) => rect.y < 0.12)
    .reduce((bottom, rect) => Math.max(bottom, rect.y + rect.height), 0)
  const headerRuleBottom = Math.max(
    runningHeaderBottom > 0 ? runningHeaderBottom + 0.012 : 0,
    clusters
      .filter((cluster) => cluster.y < 0.1 && cluster.height <= 0.018 && cluster.width >= 0.5)
      .reduce((bottom, cluster) => Math.max(bottom, cluster.y + cluster.height), 0),
  )
  const clipHeaderRule = (rect: ReflowRect): ReflowRect => {
    if (headerRuleBottom <= 0 || rect.y >= headerRuleBottom) return rect
    const bottom = rect.y + rect.height
    const top = Math.max(rect.y, headerRuleBottom + 0.004)
    return { ...rect, y: top, height: Math.max(0, bottom - top) }
  }
  const drafts: RegionDraft[] = []
  const captionIds: string[] = []
  const attached = new Set<string>()

  // --- Figure / table regions attached to caption units -------------------
  for (const entry of indexed) {
    const info = captionOfUnit(entry)
    if (info === undefined) continue
    const captionBlock = entry.blocks.find((block) => captionInfoOf(block.text) !== undefined)
    const captionRect =
      captionBlock === undefined ? entry.rects[0] : blockRectOf(page, captionBlock)
    if (captionRect === undefined || captionRect.width <= 0) continue
    const band = {
      left: Math.max(0, captionRect.x - 0.014),
      right: Math.min(1, captionRect.x + captionRect.width + 0.014),
    }
    const captionBottom = captionRect.y + captionRect.height
    let region: ReflowRect | undefined
    let sourceIds: string[] = []
    if (info.kind === 'figure') {
      const above = candidateAbove(captionRect, band, clusters)
      const below = above === undefined ? candidateBelow(captionRect, band, clusters) : undefined
      const chosen = above ?? below
      if (chosen !== undefined) {
        region = expandRect(chosen, 0.008, 0.004)
      }
    } else {
      // Table content below its caption: union every drawing and every
      // untranslated text block inside the caption's column band down to the
      // next translated prose block.
      const unitByBlock = proseBlockIds(page, indexed)
      let limit = 1
      for (const other of indexed) {
        if (other === entry) continue
        if (other.unit.role === 'caption') continue
        for (const [block, rect] of other.blocks.map(
          (block, index) => [block, other.rects[index]] as const,
        )) {
          if (rect === undefined) continue
          if (
            !centerInside(rect, { x: band.left, y: 0, width: band.right - band.left, height: 1 })
          ) {
            continue
          }
          if (rect.y <= captionBottom + 0.002) continue
          void block
          limit = Math.min(limit, rect.y)
        }
      }
      const parts: ReflowRect[] = []
      for (const cluster of clusters) {
        const overlap =
          Math.min(band.right, cluster.x + cluster.width) - Math.max(band.left, cluster.x)
        if (overlap < cluster.width * 0.4) continue
        if (cluster.y < captionBottom - 0.004) continue
        if (cluster.y + cluster.height > limit + 0.004) continue
        parts.push(cluster)
      }
      for (const block of page.blocks) {
        if (unitByBlock.has(block.id)) continue
        if (captionInfoOf(block.text) !== undefined) continue
        const rect = blockRectOf(page, block)
        if (isFurnitureBlock(page, block, structure, rect)) continue
        const cx = rect.x + rect.width / 2
        if (cx < band.left || cx > band.right) continue
        if (rect.y < captionBottom - 0.006) continue
        if (rect.y + rect.height > limit + 0.004) continue
        parts.push(rect)
      }
      const union = unionRects(parts)
      if (union !== undefined) region = expandRect(union, 0.006, 0.004)
    }
    if (region === undefined) continue
    region = clipHeaderRule(region)
    if (region.width < 0.1 || region.height < 0.012) continue
    if (rectConflicts(region, page, indexed, entry)) continue
    // Overlapping candidates: keep the first (reading order) region.
    if (
      drafts.some(
        (draft) => overlapArea(draft.entry.region, region) > 0.35 * region.width * region.height,
      )
    )
      continue
    // Captions must never be swallowed by their own image region.
    if (overlapArea(captionRect, region) > captionRect.width * captionRect.height * 0.25) continue
    const coveredIds = page.blocks
      .filter((block) => block.id !== captionBlock?.id)
      .filter((block) => centerInside(blockRectOf(page, block), region, 0.004))
      .map((block) => block.id)
    sourceIds = coveredIds
    drafts.push({
      order: blockOrder.get(captionBlock?.id ?? '') ?? entry.order,
      entry: {
        kind: info.kind,
        id: `${entry.unit.id}-${info.kind}`,
        region,
        caption: entry.unit,
        captionPosition: info.kind === 'figure' ? 'below' : 'above',
        label: info.label,
        sourceIds,
      },
    })
    captionIds.push(entry.unit.id)
    attached.add(entry.unit.id)
  }

  // --- Display equations that legacy caches translated as plain text --------
  // A centred equation line is kept as the original image: its symbols,
  // fractions and numbering survive the cache's lossy plain-text extraction.
  for (const entry of indexed) {
    if (entry.unit.role !== 'body' || attached.has(entry.unit.id)) continue
    const source = entry.unit.sourceText.trim()
    if (source === '' || source.length > 400) continue
    if (/[。！？]/u.test(source)) continue
    if (!/[=≈≤≥∼←→∑∫√]/u.test(source)) continue
    const mathCount = source.match(/[=≈≤≥∼←→∑∫√±×÷∞∂∇θ]/gu)?.length ?? 0
    if (mathCount / source.length < 0.04) continue
    // Long prose that merely mentions an inline formula stays translated.
    const words = source.match(/[A-Za-z]{2,}/g)?.length ?? 0
    if (words > 24) continue
    const union = unionRects(entry.rects)
    if (union === undefined || union.width < 0.05 || union.height < 0.008) continue
    const region = expandRect(union, 0.004, 0.003)
    if (rectConflicts(region, page, indexed, entry)) continue
    drafts.push({
      order: entry.order,
      entry: {
        kind: 'original',
        id: `p${page.page}-equation-${entry.unit.id}`,
        region,
        captionPosition: 'below',
        label: '公式 · 原文',
        sourceIds: [...entry.blockIds],
      },
    })
    attached.add(entry.unit.id)
  }

  // --- Page-1 author / affiliation strip ----------------------------------
  if (page.page === 1) {
    const title = indexed.find((entry) => entry.unit.role === 'title')
    if (title !== undefined && title.blocks.length > 0) {
      const titleRects = title.rects
      const titleBottom = Math.max(...titleRects.map((rect) => rect.y + rect.height))
      let anchorTop = 1
      for (const other of indexed) {
        if (other === title) continue
        if (other.order <= title.order) continue
        for (const rect of other.rects) anchorTop = Math.min(anchorTop, rect.y)
      }
      for (const draft of drafts) {
        if (draft.order > title.order) anchorTop = Math.min(anchorTop, draft.entry.region.y)
      }
      const unitBlocks = new Set(indexed.flatMap((entry) => entry.blockIds))
      const candidates: TextBlock[] = []
      for (const block of page.blocks) {
        const index = blockOrder.get(block.id) ?? -1
        if (index <= title.order) continue
        if (unitBlocks.has(block.id)) continue
        if (captionInfoOf(block.text) !== undefined) continue
        const rect = blockRectOf(page, block)
        if (rect.width <= 0 || rect.height <= 0) continue
        if (rect.y < titleBottom - 0.003) continue
        if (rect.y + rect.height > anchorTop + 0.003) continue
        if (drafts.some((draft) => centerInside(rect, draft.entry.region, 0.004))) continue
        if (isFurnitureBlock(page, block, structure, rect)) continue
        candidates.push(block)
      }
      const candidateRects = candidates.map((block) => blockRectOf(page, block))
      const union = unionRects(candidateRects)
      if (candidates.length > 0 && union !== undefined) {
        const extents = columnExtents(indexed, drafts)
        const y0 = Math.max(titleBottom + 0.003, union.y - 0.008)
        const y1 = Math.min(anchorTop - 0.004, union.y + union.height + 0.008)
        const region: ReflowRect = {
          x: Math.max(0, extents.left - 0.004),
          y: y0,
          width: Math.min(1, extents.right + 0.004) - Math.max(0, extents.left - 0.004),
          height: Math.max(0, y1 - y0),
        }
        if (region.height >= 0.02) {
          drafts.push({
            order: Math.min(...candidates.map((block) => blockOrder.get(block.id) ?? 0)),
            entry: {
              kind: 'frontmatter',
              id: `p${page.page}-authors`,
              region,
              captionPosition: 'below',
              label: '作者与机构（原文）',
              sourceIds: candidates.map((block) => block.id),
            },
          })
        }
      }
    }
  }

  // --- Leftover originals: formulas, contributor lists, stray labels ------
  const consumed = new Set<string>(indexed.flatMap((entry) => entry.blockIds))
  for (const draft of drafts) {
    for (const block of page.blocks) {
      const rect = blockRectOf(page, block)
      if (rect.width <= 0 || rect.height <= 0) continue
      const area = rect.width * rect.height
      if (
        centerInside(rect, draft.entry.region, 0.006) ||
        overlapArea(rect, draft.entry.region) >= area * 0.2
      ) {
        consumed.add(block.id)
      }
    }
    for (const id of draft.entry.sourceIds) consumed.add(id)
  }
  // Leftover originals are clustered from ALL unconsumed text blocks (digits
  // and operators included) so a formula is one picture rather than pieces.
  // Rotated text blocks have misleading axis-aligned bounds and are almost
  // always axis labels already inside a figure region.
  const residualEntries: Array<{ block: TextBlock; rect: ReflowRect }> = []
  for (const block of page.blocks) {
    if (consumed.has(block.id)) continue
    // Rotated text has misleading axis-aligned bounds (charts/axis titles).
    if (block.rect.width < 0 || block.rect.height <= 0) continue
    const rect = blockRectOf(page, block)
    if (rect.height < 0.0005) continue
    if (block.text.trim() === '') continue
    residualEntries.push({ block, rect })
  }
  const residualParent = residualEntries.map((_, index) => index)
  const findRoot = (index: number): number => {
    let root = index
    while ((residualParent[root] ?? root) !== root) root = residualParent[root] ?? root
    return root
  }
  for (let i = 0; i < residualEntries.length; i += 1) {
    const a = residualEntries[i]?.rect
    if (a === undefined) continue
    for (let j = i + 1; j < residualEntries.length; j += 1) {
      const b = residualEntries[j]?.rect
      if (b === undefined) continue
      if (a.x - 0.02 <= b.x + b.width && b.x <= a.x + a.width + 0.02) {
        if (a.y - 0.012 <= b.y + b.height && b.y <= a.y + a.height + 0.012) {
          const ra = findRoot(i)
          const rb = findRoot(j)
          if (ra !== rb) residualParent[ra] = rb
        }
      }
    }
  }
  const residualGroups = new Map<number, Array<{ block: TextBlock; rect: ReflowRect }>>()
  for (const [index, item] of residualEntries.entries()) {
    const root = findRoot(index)
    const group = residualGroups.get(root)
    if (group === undefined) residualGroups.set(root, [item])
    else group.push(item)
  }
  let residualOrdinal = 0
  for (const group of residualGroups.values()) {
    const union = unionRects(group.map((item) => item.rect))
    if (union === undefined) continue
    const region = expandRect(union, 0.006, 0.004)
    if (region.width < 0.03 || region.height < 0.008) continue
    // Page numbers, arXiv stamps, running footers and pure symbols alone are
    // furniture. A cluster of mostly-furniture blocks that also carries real
    // prose/math is a formula worth keeping.
    const meaningful = group.filter(
      (item) => !isFurnitureBlock(page, item.block, structure, item.rect),
    )
    if (meaningful.length === 0) continue
    // A filtered caption/body fragment whose crop overlaps already translated
    // text (e.g. a caption continuation dropped by the Host filter) would
    // duplicate that paragraph in giant type; leave it out of the reflow.
    const regionArea = Math.max(1e-9, region.width * region.height)
    const duplicatesTranslated = indexed.some((entry) =>
      entry.blocks.some((block) => {
        if (overlapArea(blockRectOf(page, block), region) / regionArea >= 0.25) return true
        return false
      }),
    )
    if (duplicatesTranslated) continue
    // Only formula-like leftovers become original pictures; author lists and
    // chart labels that were not translated are left out instead of being
    // duplicated as crops.
    if (!group.some((item) => MATH_SIGNAL.test(item.block.text))) continue
    const symbols = group.reduce(
      (sum, item) => sum + (item.block.text.match(/[=≈≤≥∼←→∑∫√±×÷∞∂∇θ]/gu)?.length ?? 0),
      0,
    )
    const chars = group.reduce((sum, item) => sum + item.block.text.replace(/\s/g, '').length, 0)
    // Only formula-like leftovers are kept; prose fragments whose math tokens
    // come from a sentence are already (partly) translated and would duplicate
    // the paragraph in oversized type.
    if (symbols / Math.max(1, chars) < 0.04) continue
    residualOrdinal += 1
    drafts.push({
      order: Math.min(...group.map((item) => blockOrder.get(item.block.id) ?? 0)),
      entry: {
        kind: 'original',
        id: `p${page.page}-original-${residualOrdinal}`,
        region,
        captionPosition: 'below',
        label: '公式 · 原文',
        sourceIds: group.map((item) => item.block.id),
      },
    })
  }

  // --- Final ordered entries ----------------------------------------------
  const entries: ReflowEntry[] = []
  for (const entry of indexed) {
    if (attached.has(entry.unit.id)) continue
    entries.push({ kind: 'text', unit: entry.unit, order: entry.order })
  }
  for (const draft of drafts) {
    entries.push({ ...draft.entry, order: draft.order })
  }
  entries.sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    if (a.kind === b.kind) return 0
    return a.kind === 'text' ? 1 : -1
  })
  return { page: page.page, entries, regions: drafts.map((draft) => draft.entry), captionIds }
}

function selectionBoxOfUnit(
  unit: TranslationReadingUnit,
  page: number,
): InPlaceSelectionBox | undefined {
  void page
  const zh = unit.zh?.trim() ?? ''
  if (zh === '') return undefined
  return {
    id: unit.id,
    ...(unit.parentId === undefined ? {} : { parentId: unit.parentId }),
    sourceIds:
      unit.sourceIds ?? (unit.parentId === undefined ? [unit.id] : [unit.id, unit.parentId]),
    source: unit.sourceText,
    translated: zh,
    lines: [zh],
    bounds: { left: 0, top: 0, width: 0, height: 0 },
    eraseRects: [],
    lineHeight: 1,
    fontSize: 1,
    heading: unit.role === 'heading' || unit.role === 'title',
    title: unit.role === 'title',
    caption: unit.role === 'caption',
    fontFamily: '',
  }
}

/** Selection / highlight metadata for every translated unit shown by the reflow view. */
export function reflowSelectionBoxes(content: ReflowContent): InPlaceSelectionBox[] {
  const boxes: InPlaceSelectionBox[] = []
  for (const entry of content.entries) {
    const unit = entry.kind === 'text' ? entry.unit : entry.caption
    if (unit === undefined) continue
    const box = selectionBoxOfUnit(unit, content.page)
    if (box !== undefined) boxes.push(box)
  }
  return boxes
}
