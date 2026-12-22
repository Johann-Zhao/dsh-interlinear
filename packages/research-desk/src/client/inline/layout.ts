/**
 * Constrained in-place planner. It never creates a new page layout: fixed
 * figures/text stay where PDF.js drew them. Only translated paragraphs in the
 * same horizontal lane move downwards when a previous Chinese paragraph needs
 * more height. A unit that cannot fit before the next fixed object stays
 * original; its failure is local and never changes the page's display mode.
 */
import type { InlineLayoutUnit, InlinePageModel, InlineRect } from './model.js'

export interface InlineTranslationMap {
  readonly [id: string]: string | undefined
}

export interface InlinePlacedUnit {
  id: string
  /** Column fragment index; multi-column paragraphs have several pieces. */
  piece: number
  kind: InlineLayoutUnit['kind']
  text: string
  x: number
  y: number
  width: number
  fontSize: number
  lineHeight: number
  fontWeight: number
  align: InlineLayoutUnit['align']
  /** Current display pixels; copied from the text-free background. */
  sourceBoxes: InlineRect[]
}

export interface InlinePlan {
  placements: InlinePlacedUnit[]
  /** Released translations that cannot replace their source. */
  fallbackIds: string[]
  /** Why each released translation stayed original (diagnostics only). */
  fallbackReasons: Record<string, 'graphic' | 'fixed' | 'collision'>
  /** Measured Chinese heights at 100/95/90% for local fallback diagnosis. */
  fallbackHeights: Record<string, number[]>
  fallbackLaneHeights: Record<string, number[][]>
  pendingIds: string[]
  /** Full display height including bottom growth, in current CSS pixels. */
  height: number
}

/** Measure a Chinese translation at a given font-size multiplier. */
export type InlineMeasure = (
  unit: InlineLayoutUnit,
  text: string,
  fontScale: number,
  widthOverride?: number,
) => number

/**
 * Split one paragraph translation between the original columns by semantic
 * source share, preferring nearby Chinese/English punctuation. This is only a
 * text partition for layout; the model always translates the complete unit.
 */
export function splitBetweenColumns(text: string, shares: readonly number[]): string[] {
  if (shares.length <= 1) return [text]
  const pieces: string[] = []
  let start = 0
  for (let index = 0; index < shares.length - 1; index += 1) {
    const remaining = shares.length - index - 1
    const restTotal = shares.slice(index).reduce((sum, share) => sum + Math.max(0, share), 0) || 1
    const target = Math.round(((text.length - start) * Math.max(0, shares[index] ?? 0)) / restTotal)
    let cut = Math.max(1, Math.min(text.length - start - remaining, target))
    // Do not leave an opening quote/bracket at the end of a column or start
    // the next column with a comma/full stop. A nearby punctuation boundary
    // reads better than an arbitrary glyph midpoint.
    let best = -1
    for (let distance = 0; distance <= 16; distance += 1) {
      for (const candidate of [target - distance, target + distance]) {
        if (candidate < 1 || candidate >= text.length - start - remaining + 1) continue
        const previous = text[start + candidate - 1] ?? ''
        const next = text[start + candidate] ?? ''
        if (
          /[，。；：、,.;:!?！？）】》”’]/.test(previous) &&
          !/[，。；：、,.;:!?！？）】》”’]/.test(next)
        ) {
          best = candidate
          break
        }
      }
      if (best > 0) break
    }
    if (best > 0) cut = best
    pieces.push(text.slice(start, start + cut).trim())
    start += cut
  }
  pieces.push(text.slice(start).trim())
  return pieces.filter((piece) => piece.length > 0)
}

function right(rect: InlineRect): number {
  return rect.x + rect.width
}

function bottom(rect: InlineRect): number {
  return rect.y + rect.height
}

function overlapX(a: InlineRect, b: InlineRect): number {
  return Math.min(right(a), right(b)) - Math.max(a.x, b.x)
}

function intersectionArea(a: InlineRect, b: InlineRect): number {
  const w = overlapX(a, b)
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function union(rects: readonly InlineRect[]): InlineRect | undefined {
  if (rects.length === 0) return undefined
  const x = Math.min(...rects.map((rect) => rect.x))
  const y = Math.min(...rects.map((rect) => rect.y))
  const r = Math.max(...rects.map(right))
  const b = Math.max(...rects.map(bottom))
  return { x, y, width: r - x, height: b - y }
}

function scaleRect(rect: InlineRect, scale: number): InlineRect {
  return {
    x: rect.x * scale,
    y: rect.y * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  }
}

/**
 * Recorded drawing bounds arrive as page fractions. Decorative backgrounds
 * cover most of a page and must not block every paragraph; foreground figures,
 * rules and images remain fixed obstacles.
 */
export function graphicsToObstacles(
  graphics: ReadonlyArray<{ x: number; y: number; width: number; height: number }>,
  modelWidth: number,
  modelHeight: number,
): InlineRect[] {
  const pageArea = modelWidth * modelHeight
  return graphics.flatMap((box) => {
    if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return []
    const rect = {
      x: box.x * modelWidth,
      y: box.y * modelHeight,
      width: box.width * modelWidth,
      height: box.height * modelHeight,
    }
    if (rect.width < 0.5 || rect.height < 0.5) return []
    const areaRatio = (rect.width * rect.height) / pageArea
    if (areaRatio > 0.42) return []
    // Hairlines, footnotes rules, tick marks and tiny glyph/rule fragments are
    // decoration rather than a foreground object that a paragraph must avoid.
    if (areaRatio < 0.0015) return []
    return [rect]
  })
}

export function planInlineTranslation(input: {
  model: InlinePageModel
  translations: InlineTranslationMap
  /** Displayed page width / model.width (zoom and device independent). */
  scale: number
  includeReferences?: boolean
  graphics?: ReadonlyArray<{ x: number; y: number; width: number; height: number }>
  measure: InlineMeasure
}): InlinePlan {
  const { model, translations, scale, measure } = input
  const translationsById = new Map<string, string>()
  const pendingIds: string[] = []
  const fallbackIds: string[] = []
  const fallbackReasons: InlinePlan['fallbackReasons'] = {}
  const fallbackHeights: InlinePlan['fallbackHeights'] = {}
  const fallbackLaneHeights: InlinePlan['fallbackLaneHeights'] = {}
  for (const unit of model.units) {
    if (!unit.eligible || (unit.reference && input.includeReferences !== true)) continue
    const zh = translations[unit.id]?.trim()
    if (!zh) {
      pendingIds.push(unit.id)
      continue
    }
    translationsById.set(unit.id, zh)
  }

  const staticObstacles = model.units.flatMap((unit) => {
    // Translated units will be removed from the raster at their source boxes,
    // so only text that stays original is an obstacle.
    if (translationsById.has(unit.id)) return []
    return unit.boxes.map((rect) => scaleRect(rect, scale))
  })
  const graphicObstacles = graphicsToObstacles(input.graphics ?? [], model.width, model.height).map(
    (rect) => scaleRect(rect, scale),
  )
  const obstacles = [...staticObstacles, ...graphicObstacles]
  const placements: InlinePlacedUnit[] = []
  const placed: InlineRect[] = []

  const all = [...model.units]
  all.sort((a, b) => a.boxes[0]!.y - b.boxes[0]!.y || a.boxes[0]!.x - b.boxes[0]!.x)
  for (const unit of all) {
    const zh = translationsById.get(unit.id)
    if (zh === undefined) continue
    const source = union(unit.boxes.map((rect) => scaleRect(rect, scale)))
    if (source === undefined) {
      fallbackIds.push(unit.id)
      continue
    }
    const overlapsGraphic = unit.boxes.some((sourceBox) => {
      const box = scaleRect(sourceBox, scale)
      return graphicObstacles.some((obstacle) => {
        const area = intersectionArea(box, obstacle)
        return area > Math.min(8, box.width * box.height * 0.12)
      })
    })
    if (overlapsGraphic) {
      fallbackIds.push(unit.id)
      fallbackReasons[unit.id] = 'graphic'
      continue
    }
    const lanes =
      unit.columns !== undefined && unit.columns.length > 1
        ? unit.columns.map((column) => {
            const rect = union(column.boxes.map((box) => scaleRect(box, scale)))
            return rect === undefined
              ? undefined
              : {
                  share: column.share,
                  rect,
                  boxes: column.boxes.map((box) => scaleRect(box, scale)),
                }
          })
        : undefined
    if (lanes?.some((lane) => lane === undefined)) {
      fallbackIds.push(unit.id)
      fallbackReasons[unit.id] = 'fixed'
      fallbackHeights[unit.id] = []
      continue
    }
    const fragments =
      lanes === undefined
        ? [zh]
        : splitBetweenColumns(
            zh,
            lanes.map((lane) => (lane === undefined ? 0 : lane.share)),
          )
    if (lanes !== undefined && fragments.length !== lanes.length) {
      fallbackIds.push(unit.id)
      fallbackReasons[unit.id] = 'fixed'
      fallbackHeights[unit.id] = []
      continue
    }
    let accepted: InlinePlacedUnit[] | undefined
    let lastReason: InlinePlan['fallbackReasons'][string] = 'fixed'
    const attemptedHeights: number[] = []
    const attemptedLaneHeights: number[][] = []
    const gap = Math.max(1.5, unit.fontSize * scale * 0.22)
    for (const fontScale of [1, 0.95, 0.9]) {
      const fontSize = unit.fontSize * scale * fontScale
      const lineHeight = fontSize * unit.lineHeight
      const tempPlacements: InlinePlacedUnit[] = []
      const tempRects: InlineRect[] = []
      let totalHeight = 0
      const laneHeights: number[] = []
      let failed = false
      for (let laneIndex = 0; laneIndex < fragments.length; laneIndex += 1) {
        const lane = lanes?.[laneIndex]
        const x = lane?.rect.x ?? source.x
        let width = lane?.rect.width ?? source.width
        // A centered single-line title may use ordinary right-hand whitespace
        // in the same title band. It keeps its original left edge, so it can
        // never run into the title icon on the left.
        if (lanes === undefined && unit.kind === 'title' && unit.align === 'center') {
          const rightLimit = (model.width - Math.max(26, model.width * 0.065)) * scale
          width = Math.min(rightLimit - x, Math.max(width, model.width * scale * 0.72))
        }
        const piece = fragments[laneIndex]
        if (piece === undefined) {
          failed = true
          break
        }
        // fontScale is relative; the view applies the page's display scale
        // exactly once when measuring (never multiply scale into it here).
        const height = measure(unit, piece, fontScale, width / scale)
        totalHeight += height
        laneHeights.push(height)
        let y = lane?.rect.y ?? source.y
        // Move below previously placed translated paragraphs in the same lane.
        for (const other of [...placed, ...tempRects]) {
          if (overlapX({ x, y, width, height }, other) <= Math.max(1, scale)) continue
          const otherBottom = bottom(other)
          if (y >= otherBottom - 0.5) continue
          if (otherBottom + gap > y) y = otherBottom + gap
        }
        // Fixed source content is never moved. If growth reaches it, the
        // candidate cannot be accepted at this size.
        let collidesFixed = false
        for (const obstacle of obstacles) {
          if (overlapX({ x, y, width, height }, obstacle) <= Math.max(1, scale)) continue
          if (y + height <= obstacle.y + 0.5) continue
          if (y >= bottom(obstacle) - 0.5) continue
          collidesFixed = true
          break
        }
        if (collidesFixed) {
          lastReason = 'fixed'
          failed = true
          break
        }
        const rect = { x, y, width, height }
        const overlapsPlaced = [...placed, ...tempRects].some((other) => {
          const w = overlapX(rect, other)
          const h = Math.min(bottom(rect), bottom(other)) - Math.max(rect.y, other.y)
          return w > 1 && h > 0.75
        })
        if (overlapsPlaced) {
          lastReason = 'collision'
          failed = true
          break
        }
        tempRects.push(rect)
        tempPlacements.push({
          id: unit.id,
          piece: laneIndex,
          kind: unit.kind,
          text: piece,
          x,
          y,
          width,
          fontSize,
          lineHeight,
          fontWeight: unit.fontWeight,
          align:
            lanes === undefined &&
            unit.kind === 'title' &&
            unit.align === 'center' &&
            width > source.width + 1
              ? 'left'
              : unit.align,
          sourceBoxes: lane?.boxes ?? unit.boxes.map((box) => scaleRect(box, scale)),
        })
      }
      attemptedHeights.push(totalHeight)
      attemptedLaneHeights.push(laneHeights)
      if (failed) continue
      placed.push(...tempRects)
      accepted = tempPlacements
      break
    }
    if (accepted === undefined) {
      fallbackIds.push(unit.id)
      fallbackReasons[unit.id] = lastReason
      fallbackHeights[unit.id] = attemptedHeights
      fallbackLaneHeights[unit.id] = attemptedLaneHeights
      // Its original pixels stay on the page, so later translated paragraphs
      // must treat this unit as fixed too.
      for (const box of unit.boxes) obstacles.push(scaleRect(box, scale))
    } else placements.push(...accepted)
  }
  const originalHeight = model.height * scale
  const bottomMost = Math.max(originalHeight, ...placed.map((rect) => bottom(rect) + 4))
  return {
    placements,
    fallbackIds,
    fallbackReasons,
    fallbackHeights,
    fallbackLaneHeights,
    pendingIds,
    height: bottomMost,
  }
}
