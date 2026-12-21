import type { ParsedPage } from '../shared/documents.js'
import {
  type LocalBoxes,
  normalizeTranslationText,
  type TranslationGeometry,
  translationGeometryFromLineRects,
} from './translation-layout.js'

function unionLineRects(rects: readonly LocalBoxes[]): LocalBoxes | undefined {
  const first = rects[0]
  if (first === undefined) return undefined
  let left = first.left
  let top = first.top
  let right = left + first.width
  let bottom = top + first.height
  for (const rect of rects.slice(1)) {
    left = Math.min(left, rect.left)
    top = Math.min(top, rect.top)
    right = Math.max(right, rect.left + rect.width)
    bottom = Math.max(bottom, rect.top + rect.height)
  }
  return { left, top, width: right - left, height: bottom - top }
}

/**
 * Legacy fallback geometry from parsed PDF lines. Kept for callers that have
 * no DOM glyph data; the production locator resolves real TextLayer glyphs
 * inside these line regions instead (see `selectFallbackRuns`).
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
  const fontSizes: number[] = []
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
    fontSizes.push(height)
  }
  if (rects.length === 0) return undefined
  rects.sort((a, b) => a.top - b.top)
  const left = Math.min(...rects.map((rect) => rect.left))
  const top = Math.min(...rects.map((rect) => rect.top))
  const right = Math.max(...rects.map((rect) => rect.left + rect.width))
  const bottom = Math.max(...rects.map((rect) => rect.top + rect.height))
  const heights = rects.map((rect) => rect.height).sort((a, b) => a - b)
  fontSizes.sort((a, b) => a - b)
  return {
    bounds: { left, top, width: right - left, height: bottom - top },
    eraseRects: rects,
    lineHeight: heights[Math.floor(heights.length / 2)] ?? bottom - top,
    sourceFontSize: fontSizes[Math.floor(fontSizes.length / 2)],
  }
}

/** Parsed line rectangles converted to overlay CSS pixels, in parsed order. */
export function sourceLineBoxes(
  page: ParsedPage,
  sourceIds: readonly string[],
  overlayWidth: number,
  overlayHeight: number,
): LocalBoxes[] {
  if (sourceIds.length === 0 || overlayWidth <= 0 || overlayHeight <= 0) return []
  const ids = new Set(sourceIds)
  const blocks = page.blocks.filter((block) => ids.has(block.id))
  if (blocks.length === 0) return []
  const boxes: LocalBoxes[] = []
  for (const line of page.lines) {
    if (line.text.trim() === '') continue
    if (!blocks.some((block) => line.start < block.end && line.end > block.start)) continue
    const rect = line.rect
    const left = (rect.x / page.width) * overlayWidth
    const top = (1 - (rect.y + rect.height) / page.height) * overlayHeight
    const width = (rect.width / page.width) * overlayWidth
    const height = (rect.height / page.height) * overlayHeight
    if (width <= 0 || height <= 0) continue
    boxes.push({ left, top, width, height })
  }
  return boxes
}

export interface FallbackRunInput {
  rect: LocalBoxes
  text: string
  rotated: boolean
  fontSize: number
}

export type FallbackSelectionReason =
  | 'empty-target'
  | 'not-matching'
  | 'ambiguous'
  | 'unrelated-glyphs'
  | 'rotated'
  | 'invalid-input'
  | 'line-spacing'
  | 'column-jump'
  | 'glyph-alignment'

export interface FallbackSelection {
  runIndexes?: number[]
  geometry?: TranslationGeometry
  reason?: FallbackSelectionReason
}

function centerInside(run: LocalBoxes, line: LocalBoxes, tolerance: number): boolean {
  const cx = run.left + run.width / 2
  const cy = run.top + run.height / 2
  return (
    cx >= line.left - tolerance &&
    cx <= line.left + line.width + tolerance &&
    cy >= line.top - tolerance &&
    cy <= line.top + line.height + tolerance
  )
}

/**
 * Repair a failed exact-text location using parsed line rectangles as search
 * regions. Inside those regions real TextLayer glyph runs are consumed in
 * order; their normalized text must spell the exact sent fragment (so a
 * filtered caption matches only the part actually sent). Any rotated glyph,
 * unrelated run or broken sequence rejects the erasure.
 */
export function selectFallbackRuns(
  lineBoxes: readonly LocalBoxes[],
  runs: readonly FallbackRunInput[],
  targetText: string,
): FallbackSelection {
  const target = normalizeTranslationText(targetText).text
  if (target === '') return { reason: 'empty-target' }
  if (lineBoxes.length === 0 || runs.length === 0) return { reason: 'not-matching' }
  // Ambiguity is checked over every run inside the parsed line regions before
  // choosing anything: two identical fragments cannot be told apart even if
  // one of them comes first in reading order.
  const orderedCandidates: number[] = []
  const queued = new Set<number>()
  for (const line of lineBoxes) {
    const tolerance = Math.max(1.5, line.height * 0.55)
    const inLine = runs
      .map((run, index) => ({ run, index }))
      .filter(({ run, index }) => !queued.has(index) && centerInside(run.rect, line, tolerance))
      .sort((a, b) => a.run.rect.left - b.run.rect.left)
    for (const { index } of inLine) {
      queued.add(index)
      orderedCandidates.push(index)
    }
  }
  const haystack = orderedCandidates
    .map((index) => normalizeTranslationText(runs[index]?.text ?? '').text)
    .join('')
  let occurrences = 0
  for (let from = haystack.indexOf(target); from >= 0; from = haystack.indexOf(target, from + 1)) {
    occurrences += 1
    if (occurrences > 1) return { reason: 'ambiguous' }
  }
  if (occurrences === 0) return { reason: 'not-matching' }
  const used = new Set<number>()
  const chosenGroups: number[][] = []
  let assembled = ''
  let finished = false
  for (const line of lineBoxes) {
    if (finished) break
    const tolerance = Math.max(1.5, line.height * 0.55)
    const candidates = runs
      .map((run, index) => ({ run, index }))
      .filter(({ run, index }) => !used.has(index) && centerInside(run.rect, line, tolerance))
      .sort((a, b) => a.run.rect.left - b.run.rect.left)
    const group: number[] = []
    for (const { run, index } of candidates) {
      if (run.rotated) return { reason: 'rotated' }
      const normalized = normalizeTranslationText(run.text).text
      if (normalized === '') continue
      const next = assembled + normalized
      if (!target.startsWith(next)) return { reason: 'unrelated-glyphs' }
      used.add(index)
      group.push(index)
      assembled = next
      if (assembled === target) {
        finished = true
        break
      }
    }
    if (group.length > 0) chosenGroups.push(group)
  }
  if (!finished || chosenGroups.length === 0) return { reason: 'not-matching' }
  const chosen = chosenGroups.flat()
  const chosenRuns = chosen.flatMap((index) => {
    const run = runs[index]
    return run === undefined ? [] : [run]
  })
  const fontSizes = chosenRuns.map((run) => run.fontSize).sort((a, b) => a - b)
  const lineRects = chosenGroups.flatMap((group) => {
    const rects = group.flatMap((index) => {
      const run = runs[index]
      return run === undefined ? [] : [run.rect]
    })
    const union = unionLineRects(rects)
    return union === undefined ? [] : [union]
  })
  const medianFont = fontSizes[Math.floor(fontSizes.length / 2)]
  const detail = translationGeometryFromLineRects(lineRects, medianFont, medianFont)
  if (detail.geometry === undefined) return { reason: detail.reason ?? 'invalid-input' }
  return { runIndexes: chosen, geometry: detail.geometry }
}
