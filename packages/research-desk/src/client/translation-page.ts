import * as React from 'react'
import type { ParsedPage, TextBlock } from '../shared/documents.js'
import type { TranslatedPage } from '../shared/translate.js'
import {
  analyzePageStructure,
  isHeadingBlock,
  isRunningHeaderOrFooter,
  type PageStructure,
  type TranslationUnitRole,
} from '../shared/translation-structure.js'
import type { HighlightEntry } from '../shared/vault.js'
import { sourceBlockGeometry } from './translation-fallback.js'
import {
  inkEraseRect,
  type LocalBoxes,
  layoutTranslationText,
  TRANSLATION_LINE_HEIGHT,
  type TranslationFailureReason,
  type TranslationGeometry,
  type TranslationLocatePath,
  type TranslationLocateResult,
} from './translation-layout.js'
import { highlightedRanges } from './translation-selection.js'

const h = React.createElement
// Chinese papers use 宋体 for body text and Times New Roman for Western text;
// headings use 黑体. The same stacks are used for measurement and painting.
const bodyFont = '"Times New Roman", "SimSun", "Songti SC", "Noto Serif CJK SC", serif'
const headingFont = '"SimHei", "Heiti SC", "Microsoft YaHei", sans-serif'
const titleFont = '"Times New Roman", "SimHei", "Heiti SC", sans-serif'
// Captions stay a little more compact than body text so long captions still fit
// under the figure; Times keeps Western symbols consistent with the body.
const captionFont = '"Times New Roman", "Microsoft YaHei", "PingFang SC", sans-serif'
const bodyTextStyle: React.CSSProperties = {
  fontFamily: bodyFont,
  lineHeight: TRANSLATION_LINE_HEIGHT,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'normal',
  wordBreak: 'normal',
  letterSpacing: 'normal',
  fontKerning: 'normal',
  textRendering: 'optimizeLegibility',
}
const inkTextStyle: React.CSSProperties = {
  ...bodyTextStyle,
  whiteSpace: 'pre',
  overflowWrap: 'normal',
  fontVariantLigatures: 'normal',
}
const captionPattern = /^\s*(?:fig(?:ure)?\.?|table)\s*\d+/i

const abstractPattern = /^\s*abstract\b/i
const sectionPattern =
  /^\s*(?:\d+(?:\.\d+)*[.)]?\s+\p{L}|(?:introduction|references|acknowledg[e]?ments?|keywords|index terms)\s*[:.]?\s*$)/iu

/** Smallest body font accepted by in-place trial layout, relative to the source font. */
export const MIN_BODY_FONT_RATIO = 0.8

export type TranslationBlockRole = TranslationUnitRole | 'header' | 'unknown'

export interface TranslationBlockReport {
  /** Stable source block (or unit) id. */
  id: string
  role: TranslationBlockRole
  hasTranslation: boolean
  /** Final placement of this block before the page-level decision. */
  outcome: 'placed' | 'failed' | 'retained' | 'missing'
  /** Id of the box that finally displays this block. */
  boxId?: string
  path?: TranslationLocatePath
  reason?: TranslationFailureReason
  reasons?: {
    primary?: TranslationFailureReason
    structured?: TranslationFailureReason
    fallback?: TranslationFailureReason
  }
  segments?: number
}

export interface TranslationLayoutReport {
  page: number
  blocks: TranslationBlockReport[]
  counts: { expected: number; placed: number; failed: number; retained: number; missing: number }
}

export interface TranslationLayoutResult {
  boxes: PositionedTranslation[]
  report: TranslationLayoutReport
}

export interface TranslationLocateHint {
  blockIds: readonly string[]
  primaryId: string
}

export type DetailedTranslationLocator = (
  text: string,
  hint: TranslationLocateHint,
) => TranslationLocateResult

export interface PositionTranslationsOptions {
  overlay: HTMLElement
  page: ParsedPage
  translated: TranslatedPage
  locate: DetailedTranslationLocator
  abstractTop?: number
  previous?: readonly PositionedTranslation[]
  /** Legacy callers may still provide an external geometry validator/fallback. */
  legacy?: {
    locate: (text: string) => TranslationGeometry | undefined
    validateGeometry?: (geometry: TranslationGeometry) => boolean
  }
}

export interface PositionedTranslation extends TranslationGeometry {
  id: string
  /** P1: parent parsed block id, used to keep old highlight anchors linked. */
  parentId?: string
  sourceIds: string[]
  lines: string[]
  source: string
  fontSize: number
  heading: boolean
  /** Page title: centered and visually stronger than a section heading. */
  title: boolean
  /** Figure/table caption: centered, serif, no first-line indent. */
  caption: boolean
  fontFamily: string
  /**
   * Joined Chinese input that produced `lines`. Used to carry an accepted
   * layout across zoom re-rasterization without measuring/wrapping it again.
   */
  translated?: string
}

/**
 * Scale a previously accepted wrap/font decision to new page geometry without
 * measuring again. Pure so regression tests can verify line breaks survive
 * arbitrary zoom ratios.
 */
export function reuseTranslationLayout(
  prior: PositionedTranslation | undefined,
  bounds: LocalBoxes,
): { fontSize: number; lines: string[] } | undefined {
  if (
    prior === undefined ||
    prior.bounds.width <= 0 ||
    prior.bounds.height <= 0 ||
    prior.fontSize <= 0 ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return undefined
  }
  const ratio = Math.min(bounds.width / prior.bounds.width, bounds.height / prior.bounds.height)
  if (!Number.isFinite(ratio) || ratio <= 0.05 || ratio >= 20) return undefined
  return { fontSize: prior.fontSize * ratio, lines: prior.lines }
}

/** Join title fragments without inventing a space between Chinese characters. */
function joinTranslated(parts: readonly string[], title: boolean): string {
  let joined = ''
  for (const part of parts) {
    const value = part.trim()
    if (value === '') continue
    if (joined === '') {
      joined = value
      continue
    }
    const needsSpace = title && /[A-Za-z0-9]$/u.test(joined) && /^[A-Za-z0-9]/u.test(value)
    joined += `${needsSpace ? ' ' : ''}${value}`
  }
  return title ? breakTitle(joined) : joined
}

/**
 * Chinese titles read badly when a two-character term is split across lines.
 * Prefer a natural connector near the middle (“…自学习 / 用于变异性自动化…”).
 */
function breakTitle(text: string): string {
  if (text.includes('\n') || [...text].length < 18) return text
  const connectors = /用于|面向|基于|通过|针对|结合|采用/gu
  const target = [...text].length / 2
  let best: { index: number; distance: number } | undefined
  for (const match of text.matchAll(connectors)) {
    const index = match.index ?? 0
    if (index < text.length * 0.25 || index > text.length * 0.8) continue
    const distance = Math.abs(index - target)
    if (best === undefined || distance < best.distance) best = { index, distance }
  }
  if (best === undefined) return text
  return `${text.slice(0, best.index).trimEnd()}\n${text.slice(best.index).trimStart()}`
}

interface SourceTranslation {
  block: { id: string; zh: string; sourceText?: string }
  source: TextBlock
  sourceText: string
  title: boolean
  role: TranslationBlockRole
  /** True when this item is a P1 structured unit rather than a whole legacy block. */
  unitBacked?: boolean
  parentId?: string
}

function continues(previous: SourceTranslation, next: SourceTranslation, centered: boolean) {
  const before = previous.source.rect
  const after = next.source.rect
  const gap = before.y - after.y - after.height
  const lineHeight = Math.min(before.height, after.height)
  const sharedWidth =
    Math.min(before.x + before.width, after.x + after.width) - Math.max(before.x, after.x)
  const aligned = centered
    ? Math.abs(before.x + before.width / 2 - after.x - after.width / 2) < lineHeight * 1.5
    : Math.abs(before.x - after.x) < lineHeight * 1.5
  return (
    lineHeight > 0 &&
    gap >= -lineHeight * 0.4 &&
    gap <= lineHeight * 0.9 &&
    aligned &&
    sharedWidth >= Math.min(before.width, after.width) * 0.55
  )
}

function intersects(a: LocalBoxes, b: LocalBoxes): boolean {
  return (
    a.left < b.left + b.width &&
    b.left < a.left + a.width &&
    a.top < b.top + b.height &&
    b.top < a.top + a.height
  )
}

interface RoleContext {
  page: ParsedPage
  overlayWidth: number
  overlayHeight: number
  structure: PageStructure
  titleFontFloor: number
  firstBodyTop: number
  titleLimit: number
  captionTop: number
  abstractTop: number | undefined
  lineSize: Map<number, number>
}

function sourceTop(block: TextBlock, page: ParsedPage, overlayHeight: number): number {
  return (1 - (block.rect.y + block.rect.height) / page.height) * overlayHeight
}

/** Source role used for layout, reporting and continuous-reading typography. */
export function classifySourceRole(
  source: TextBlock,
  sourceText: string,
  role: RoleContext,
): TranslationBlockRole {
  const { page, structure, overlayHeight } = role
  if (isRunningHeaderOrFooter(page, source, structure)) return 'header'
  const top = sourceTop(source, page, overlayHeight)
  const title =
    page.page === 1 &&
    source.headingLevel !== undefined &&
    top < Math.min(role.firstBodyTop, overlayHeight * 0.3) &&
    (role.lineSize.get(source.start) ?? 0) >= role.titleFontFloor &&
    !/@|\b(?:university|institute|department|laboratory)\b/i.test(source.text)
  if (title) return 'title'
  if (captionPattern.test(sourceText)) return 'caption'
  if (isHeadingBlock(page, source, structure)) return 'heading'
  if (
    source.headingLevel !== undefined &&
    sourceText.length <= 160 &&
    source.text.trim() === sourceText.trim()
  ) {
    // The Host parser's heading guess uses an unweighted median font size; on
    // figure-heavy pages every abstract line can be tagged headingLevel 2.
    // Trust level 1, or level 2 only when the line is visibly larger than the
    // structural body size (e.g. "Attention Visualizations").
    const startSize = role.lineSize.get(source.start) ?? 0
    if (source.headingLevel === 1 || startSize >= structure.bodySize * 1.15) return 'heading'
  }
  if (
    /^\s*[•·▪◦●‣–—-]\s+/u.test(sourceText) ||
    /^\s*(?:\(?\d{1,2}\)|[a-z]\)|[A-Z]\))\s+/u.test(sourceText)
  ) {
    return 'list'
  }
  if (/^\s*\d{1,2}[.)]\s+\p{Lu}/u.test(sourceText)) {
    // "1. Carefully read..." is a list item when indented from the column's
    // left edge; "2. Related Works" sits at the column edge and is a heading.
    const lineIndex = page.lines.findIndex((line) => line.start === source.start)
    const layout = lineIndex >= 0 ? structure.lines[lineIndex] : undefined
    if (layout !== undefined && source.rect.x - layout.columnLeft > structure.bodySize * 0.6) {
      return 'list'
    }
  }
  return 'body'
}

function emptyReport(page: ParsedPage, translated: TranslatedPage): TranslationLayoutReport {
  const blocks: TranslationBlockReport[] = []
  if (translated.units !== undefined) {
    for (const unit of translated.units) {
      const hasTranslation = (unit.zh ?? '').trim() !== ''
      blocks.push({
        id: unit.id,
        role: unit.role as TranslationBlockRole,
        hasTranslation,
        outcome: hasTranslation ? 'failed' : 'missing',
        ...(hasTranslation ? { reason: 'text-layer-not-ready' as const } : {}),
      })
    }
  } else {
    const translatedById = new Map(translated.blocks.map((block) => [block.id, block]))
    const missing = new Set(translated.missingBlockIds ?? [])
    for (const source of page.blocks) {
      const block = translatedById.get(source.id)
      if (block === undefined && !missing.has(source.id)) continue
      const hasTranslation = block !== undefined && block.zh.trim() !== ''
      blocks.push({
        id: source.id,
        role: captionPattern.test(block?.sourceText ?? source.text) ? 'caption' : 'body',
        hasTranslation,
        outcome: hasTranslation ? 'failed' : 'missing',
        ...(hasTranslation ? { reason: 'text-layer-not-ready' as const } : {}),
      })
    }
  }
  return {
    page: page.page,
    blocks,
    counts: {
      expected: blocks.length,
      placed: 0,
      failed: blocks.filter((block) => block.outcome === 'failed').length,
      retained: 0,
      missing: blocks.filter((block) => block.outcome === 'missing').length,
    },
  }
}

function failureReasons(result: TranslationLocateResult): TranslationBlockReport['reasons'] {
  return {
    ...(result.primary === undefined ? {} : { primary: result.primary }),
    ...(result.structured === undefined ? {} : { structured: result.structured }),
    ...(result.fallback === undefined ? {} : { fallback: result.fallback }),
  }
}

/**
 * Place translated blocks in place and return a per-block layout report.
 *
 * `positionTranslations` (the historical array-returning entry) delegates
 * here; the reader uses this report to decide between in-place ink and a
 * continuous Chinese page.
 */
export function positionTranslationsWithReport(
  options: PositionTranslationsOptions,
): TranslationLayoutResult {
  const { overlay, page, translated, locate, abstractTop, previous = [], legacy } = options
  const pageHeight = overlay.clientHeight
  const overlayWidth = overlay.clientWidth
  const context = overlay.ownerDocument.createElement('canvas').getContext('2d')
  if (pageHeight === 0 || context === null) {
    return { boxes: [], report: emptyReport(page, translated) }
  }
  const structure = analyzePageStructure(page)
  const translatedById = new Map(translated.blocks.map((block) => [block.id, block]))
  const missingSet = new Set(translated.missingBlockIds ?? [])
  const lineSize = new Map(page.lines.map((line) => [line.start, line.fontSize]))
  const titleFontFloor =
    Math.max(
      0,
      ...page.lines
        .filter((line) => line.rect.y > page.height * 0.65 && !/^\s*arxiv:/i.test(line.text))
        .map((line) => line.fontSize),
    ) * 0.85
  const captionTop =
    page.page === 1
      ? Math.min(
          ...page.blocks
            .filter((source) => captionPattern.test(source.text))
            .map((source) => sourceTop(source, page, pageHeight)),
        )
      : Number.POSITIVE_INFINITY
  const firstBodyTop = Math.min(abstractTop ?? Number.POSITIVE_INFINITY, captionTop)
  const roleContext: RoleContext = {
    page,
    overlayWidth,
    overlayHeight: pageHeight,
    structure,
    titleFontFloor,
    firstBodyTop,
    titleLimit: Math.min(firstBodyTop, pageHeight * 0.3),
    captionTop,
    abstractTop,
    lineSize,
  }

  const reports = new Map<string, TranslationBlockReport>()
  const order: string[] = []
  const groups: SourceTranslation[][] = []
  /** P1: every structured unit is an independent layout box (heading, paragraph, list, caption). */
  if (translated.units !== undefined) {
    for (const unit of translated.units) {
      const role = unit.role as TranslationBlockRole
      const zh = (unit.zh ?? '').trim()
      order.push(unit.id)
      reports.set(unit.id, {
        id: unit.id,
        role,
        hasTranslation: zh !== '',
        outcome: zh === '' ? 'missing' : 'failed',
      })
      if (zh === '') continue
      const parent = page.blocks.find((block) => block.id === unit.parentId)
      const slice = page.text.slice(unit.start, unit.end).trim()
      const sourceText =
        unit.sourceText ??
        (slice !== '' ? slice : (parent?.text ?? page.text.slice(unit.start, unit.end)))
      const source: TextBlock = parent ?? {
        id: unit.parentId,
        page: page.page,
        start: unit.start,
        end: unit.end,
        text: sourceText,
        rect: { x: 0, y: 0, width: 0, height: 0 },
      }
      groups.push([
        {
          block: {
            id: unit.id,
            zh: unit.zh ?? '',
            ...(unit.sourceText === undefined ? {} : { sourceText: unit.sourceText }),
          },
          source,
          sourceText,
          title: role === 'title',
          role,
          unitBacked: true,
          parentId: unit.parentId,
        },
      ])
    }
    for (const id of translated.missingUnitIds ?? []) {
      if (reports.has(id)) continue
      order.push(id)
      reports.set(id, { id, role: 'unknown', hasTranslation: false, outcome: 'missing' })
    }
  } else {
    for (const source of page.blocks) {
      const block = translatedById.get(source.id)
      const isMissing = missingSet.has(source.id)
      if (block === undefined && !isMissing) continue
      order.push(source.id)
      const sourceText = block?.sourceText ?? source.text
      const role = classifySourceRole(source, sourceText, roleContext)
      const hasTranslation = block !== undefined && block.zh.trim() !== ''
      if (role === 'header') {
        reports.set(source.id, {
          id: source.id,
          role,
          hasTranslation,
          outcome: 'retained',
        })
      } else if (hasTranslation) {
        reports.set(source.id, { id: source.id, role, hasTranslation: true, outcome: 'failed' })
      } else {
        reports.set(source.id, { id: source.id, role, hasTranslation: false, outcome: 'missing' })
      }
    }
    for (const block of translated.blocks) {
      if (reports.has(block.id)) continue
      order.push(block.id)
      reports.set(block.id, {
        id: block.id,
        role: 'unknown',
        hasTranslation: block.zh.trim() !== '',
        outcome: block.zh.trim() === '' ? 'missing' : 'failed',
        reason: 'text-missing',
      })
    }
    for (const id of missingSet) {
      if (reports.has(id)) continue
      order.push(id)
      reports.set(id, { id, role: 'unknown', hasTranslation: false, outcome: 'missing' })
    }
    let chain: SourceTranslation[] | undefined
    for (const source of page.blocks) {
      const block = translatedById.get(source.id)
      const entry = reports.get(source.id)
      if (
        block === undefined ||
        block.zh.trim() === '' ||
        entry === undefined ||
        entry.role === 'header' ||
        /^\s*arxiv:/i.test(source.text)
      ) {
        chain = undefined
        continue
      }
      const item: SourceTranslation = {
        block,
        source,
        sourceText: block.sourceText ?? source.text,
        title: entry.role === 'title',
        role: entry.role,
      }
      const first = chain?.[0]
      const last = chain?.at(-1)
      const continuation =
        first !== undefined &&
        last !== undefined &&
        (first.title
          ? item.title
          : (captionPattern.test(first.sourceText) || abstractPattern.test(first.sourceText)) &&
            !item.title &&
            !captionPattern.test(item.sourceText) &&
            !abstractPattern.test(item.sourceText) &&
            !sectionPattern.test(item.sourceText)) &&
        continues(last, item, first.title)
      if (continuation && chain !== undefined) {
        chain.push(item)
      } else {
        chain = [item]
        groups.push(chain)
      }
    }
  }

  const result: PositionedTranslation[] = []
  const fail = (
    items: readonly SourceTranslation[],
    reason: TranslationFailureReason,
    reasons?: TranslationBlockReport['reasons'],
    loc?: TranslationLocateResult,
  ): void => {
    for (const item of items) {
      const entry = reports.get(item.block.id)
      if (entry === undefined) continue
      // A retry of a split group may have already placed this block; never
      // downgrade a placed block because another grouping attempt failed.
      if (entry.outcome === 'placed') continue
      entry.outcome = 'failed'
      entry.reason = reason
      if (reasons !== undefined && Object.keys(reasons).length > 0) entry.reasons = reasons
      if (loc?.path === undefined && loc?.segments !== undefined) entry.segments = loc.segments
    }
  }

  const probe = overlay.ownerDocument.createElement('div')
  const probeText = overlay.ownerDocument.createElement('div')
  Object.assign(probe.style, {
    ...inkTextStyle,
    position: 'fixed',
    visibility: 'hidden',
    inset: '0 auto auto 0',
    boxSizing: 'border-box',
  })
  probe.appendChild(probeText)
  overlay.ownerDocument.body.appendChild(probe)
  const place = (items: SourceTranslation[], captionContinuation = false): boolean => {
    const first = items[0]
    if (first === undefined) return false
    const sourceText = items.map((item) => item.sourceText).join('\n')
    const blockIds = items.map((item) => item.block.id)
    const caption =
      captionContinuation || first.role === 'caption' || captionPattern.test(first.sourceText)
    const located: TranslationLocateResult = locate(sourceText, {
      blockIds,
      primaryId: first.block.id,
    })
    let geometry = located.geometry
    let path: TranslationLocatePath | undefined =
      located.path ?? (geometry === undefined ? undefined : 'direct')
    let reasons = failureReasons(located)
    const segments = located.segments
    if (geometry === undefined && legacy !== undefined) {
      const directLegacy = legacy.locate(sourceText)
      let fallback: TranslationGeometry | undefined
      if (directLegacy !== undefined) fallback = directLegacy
      else {
        const fromLines = sourceBlockGeometry(page, blockIds, overlayWidth, pageHeight)
        if (
          fromLines !== undefined &&
          (legacy.validateGeometry === undefined || legacy.validateGeometry(fromLines))
        ) {
          fallback = fromLines
        }
      }
      if (fallback !== undefined) {
        geometry = fallback
        path = directLegacy === undefined ? 'region' : 'direct'
        reasons = {}
      }
    }
    if (geometry === undefined) {
      fail(items, located.reason ?? 'text-missing', reasons, located)
      return false
    }
    const bounds = geometry.bounds
    const lineHeight = geometry.lineHeight
    const centerY = bounds.top + bounds.height / 2
    if (centerY < pageHeight * 0.04 || centerY > pageHeight * 0.94) {
      fail(items, 'off-page', reasons, located)
      return false
    }
    if (
      page.page === 1 &&
      !caption &&
      !first.title &&
      bounds.top < (abstractTop ?? captionTop) - 2 &&
      Number.isFinite(firstBodyTop)
    ) {
      fail(items, 'bounds-outside', reasons, located)
      return false
    }
    const heading =
      first.title ||
      (!caption &&
        (first.role === 'heading' ||
          (!first.unitBacked &&
            items.length === 1 &&
            first.source.headingLevel !== undefined &&
            first.sourceText.length <= 160 &&
            first.role !== 'list')))
    const fontWeight = heading ? 700 : 400
    const roleFont = first.title
      ? titleFont
      : heading
        ? headingFont
        : caption
          ? captionFont
          : bodyFont
    const wantsIndent =
      first.role === 'body' &&
      !first.title &&
      !heading &&
      !caption &&
      !abstractPattern.test(first.sourceText) &&
      !/^\s*(?:keywords|index terms)\b/i.test(first.sourceText)
    const sourceFontSize = geometry.sourceFontSize ?? lineHeight
    const minSize =
      first.title || heading || caption
        ? undefined
        : Math.max(0, sourceFontSize) * MIN_BODY_FONT_RATIO
    const joined = joinTranslated(
      items.map((item) => item.block.zh),
      first.title,
    )
    if (result.some((other) => intersects(other.bounds, bounds))) {
      fail(items, 'box-collision', reasons, located)
      return false
    }
    let accepted: { fontSize: number; lines: string[] } | undefined
    // Zooming changes the pixel size of the measured font, not the intended
    // Chinese line breaks. If this exact group was laid out before, reuse its
    // accepted lines and scale the font with the source geometry. Positions
    // still come from the new overlay; only the fragile wrap/fit decision is
    // preserved. Newly translated blocks (no matching prior) are measured once.
    const prior = previous.find(
      (candidate) =>
        candidate.translated === joined &&
        candidate.source === sourceText &&
        candidate.heading === heading &&
        candidate.title === first.title &&
        candidate.caption === caption &&
        candidate.fontFamily === roleFont &&
        candidate.sourceIds.length === items.length &&
        candidate.sourceIds.every((id, index) => id === items[index]?.block.id),
    )
    if (prior !== undefined) {
      accepted = reuseTranslationLayout(prior, bounds)
      if (accepted !== undefined && minSize !== undefined && accepted.fontSize < minSize - 0.01) {
        accepted = undefined
      }
    }
    if (accepted === undefined) {
      for (const attempt of [
        { indent: wantsIndent, scale: 1 },
        { indent: false, scale: 1 },
        { indent: false, scale: 0.85 },
        { indent: false, scale: 0.7 },
      ]) {
        const text = `${attempt.indent ? '\u3000\u3000' : ''}${joined}`
        const preferred = lineHeight * (heading ? 1.03 : 0.98) * attempt.scale
        const layout = layoutTranslationText(
          text,
          { width: bounds.width - 0.5, height: bounds.height - 0.1 },
          preferred,
          (value, size) => {
            context.font = `${fontWeight} ${size}px ${roleFont}`
            return context.measureText(value).width
          },
          first.title,
          minSize,
        )
        if (layout === undefined) continue
        probe.style.width = `${bounds.width}px`
        probe.style.fontSize = `${layout.fontSize}px`
        probe.style.fontWeight = String(fontWeight)
        probe.style.fontFamily = roleFont
        probeText.textContent = layout.lines.join('\n')
        const range = probe.ownerDocument.createRange()
        range.selectNodeContents(probeText)
        const probeBounds = probeText.getBoundingClientRect()
        const textBounds = range.getBoundingClientRect()
        if (
          probeBounds.height > bounds.height + Math.max(2, lineHeight * 0.45) ||
          textBounds.right > probeBounds.right + 2 ||
          result.some((other) => intersects(other.bounds, bounds))
        ) {
          continue
        }
        accepted = layout
        break
      }
    }
    if (accepted === undefined) {
      fail(items, 'fit-failed', reasons, located)
      return false
    }
    result.push({
      ...geometry,
      ...accepted,
      id: first.block.id,
      sourceIds: items.map((item) => item.block.id),
      source: sourceText,
      heading,
      title: first.title,
      caption,
      fontFamily: roleFont,
      translated: joined,
      ...(first.parentId === undefined ? {} : { parentId: first.parentId }),
    })
    for (const item of items) {
      const entry = reports.get(item.block.id)
      if (entry === undefined || entry.role === 'header') continue
      entry.outcome = 'placed'
      entry.hasTranslation = true
      entry.boxId = first.block.id
      entry.path = path
      entry.reason = undefined
      if (reasons !== undefined && Object.keys(reasons).length > 0) entry.reasons = reasons
      if (segments !== undefined) entry.segments = segments
    }
    return true
  }
  try {
    for (const group of groups) {
      if (place(group) || group.length === 1) continue
      const caption =
        group[0]?.role === 'caption' || captionPattern.test(group[0]?.sourceText ?? '')
      for (const item of group) place([item], caption)
    }
  } finally {
    probe.remove()
  }
  const blocks = order.flatMap((id) => {
    const entry = reports.get(id)
    return entry === undefined ? [] : [entry]
  })
  const expectedBlocks = blocks.filter((block) => block.role !== 'header')
  return {
    boxes: result,
    report: {
      page: page.page,
      blocks,
      counts: {
        expected: expectedBlocks.length,
        placed: expectedBlocks.filter((block) => block.outcome === 'placed').length,
        failed: expectedBlocks.filter((block) => block.outcome === 'failed').length,
        retained: blocks.length - expectedBlocks.length,
        missing: expectedBlocks.filter((block) => block.outcome === 'missing').length,
      },
    },
  }
}

/**
 * Historical positional API: returns only accepted boxes. New reader code uses
 * `positionTranslationsWithReport`; highlights and older callers keep working.
 */
export function positionTranslations(
  overlay: HTMLElement,
  page: ParsedPage,
  translated: TranslatedPage,
  locate: (text: string) => TranslationGeometry | undefined,
  abstractTop?: number,
  validateGeometry?: (geometry: TranslationGeometry) => boolean,
  previous: readonly PositionedTranslation[] = [],
): PositionedTranslation[] {
  return positionTranslationsWithReport({
    overlay,
    page,
    translated,
    abstractTop,
    previous,
    locate: (text) => {
      const geometry = locate(text)
      return geometry === undefined ? { reason: 'text-missing' } : { geometry, path: 'direct' }
    },
    legacy: {
      locate,
      ...(validateGeometry === undefined ? {} : { validateGeometry }),
    },
  }).boxes
}

export function TranslationInk({
  boxes,
  page,
  highlights = [],
}: {
  boxes: PositionedTranslation[]
  page: number
  highlights?: readonly HighlightEntry[]
}) {
  return h(
    'div',
    { style: { position: 'absolute', inset: 0, zIndex: 3, pointerEvents: 'none' } },
    boxes.flatMap((box) =>
      box.eraseRects.map((rect, index) => {
        // Final strips already include every margin (adaptive text/graphic
        // gaps + paint padding). Only legacy/pre-final strips need the old
        // fixed expansion, so nothing is ever expanded twice.
        const painted = inkEraseRect(rect, box.eraseRectsAreFinal === true)
        return h('div', {
          key: `${box.id}-${index}`,
          'aria-hidden': true,
          'data-rd-erase': '1',
          style: {
            position: 'absolute',
            left: painted.left,
            top: painted.top,
            width: painted.width,
            height: painted.height,
            background: '#fff',
          },
        })
      }),
    ),
    boxes.map((box) => {
      const lastLine = box.lines.length - 1
      const ranges = highlightedRanges(
        box,
        highlights.filter((highlight) => highlight.page === page),
      )
      let lineOffset = 0
      return h(
        'div',
        {
          key: box.id,
          title: box.source,
          lang: 'zh-CN',
          'data-rd-ink': '1',
          'data-rd-ink-id': box.id,
          'data-rd-ink-page': page,
          style: {
            ...inkTextStyle,
            position: 'absolute',
            left: box.bounds.left,
            top: box.bounds.top,
            width: box.bounds.width,
            color: '#000',
            fontFamily: box.fontFamily,
            fontSize: box.fontSize,
            fontWeight: box.heading ? 700 : 400,
            textAlign: box.title || box.caption ? 'center' : 'left',
            hyphens: 'none',
            pointerEvents: 'auto',
            userSelect: 'text',
          },
        },
        box.lines.map((line, index) => {
          const lineStart = lineOffset
          lineOffset += line.length
          const lineEnd = lineStart + line.length
          const parts: React.ReactNode[] = []
          let cursor = 0
          for (const range of ranges) {
            const from = Math.max(range.start, lineStart) - lineStart
            const to = Math.min(range.end, lineEnd) - lineStart
            if (to <= from) continue
            if (from > cursor) parts.push(line.slice(cursor, from))
            parts.push(
              h(
                'span',
                {
                  key: `${box.id}-${index}-${from}`,
                  style: { backgroundColor: 'rgba(250, 204, 21, 0.32)' },
                },
                line.slice(from, to),
              ),
            )
            cursor = to
          }
          if (cursor < line.length) parts.push(line.slice(cursor))
          return h(
            'div',
            {
              key: `${box.id}-line-${index}`,
              style: {
                whiteSpace: 'pre',
                // Even right edges for body text; the last line stays natural.
                textAlign:
                  box.title || box.caption ? 'center' : index === lastLine ? 'left' : 'justify',
                textAlignLast:
                  box.title || box.caption ? 'center' : index === lastLine ? 'left' : 'justify',
              },
            },
            ...parts,
          )
        }),
      )
    }),
  )
}
