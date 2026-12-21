/**
 * Pure source-role classification shared by the original in-place layout and
 * the DOM-free reflow ("图文阅读") content list. It never touches the DOM, so
 * a cached translation can be laid out before the text layer is measured.
 */
import type { ParsedPage, TextBlock } from '../shared/documents.js'
import {
  analyzePageStructure,
  isHeadingBlock,
  isRunningHeaderOrFooter,
  type PageStructure,
  type TranslationUnitRole,
} from '../shared/translation-structure.js'

export type TranslationBlockRole = TranslationUnitRole | 'header' | 'unknown'
export const captionPattern = /^\s*(?:fig(?:ure)?\.?|table)\s*\d+/i

export interface RoleContext {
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

export function sourceTop(block: TextBlock, page: ParsedPage, overlayHeight: number): number {
  return (1 - (block.rect.y + block.rect.height) / page.height) * overlayHeight
}

/** Source role used for layout, reporting and reading typography. */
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

/**
 * Build the role context for one page. Without an overlay the page's own PDF
 * units are used, so `sourceTop` returns a top-origin PDF coordinate.
 */
export function buildRoleContext(
  page: ParsedPage,
  options: { overlayHeight?: number; overlayWidth?: number; abstractTop?: number } = {},
): RoleContext {
  const structure = analyzePageStructure(page)
  const overlayHeight = options.overlayHeight ?? page.height
  const overlayWidth = options.overlayWidth ?? page.width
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
            .map((source) => sourceTop(source, page, overlayHeight)),
        )
      : Number.POSITIVE_INFINITY
  const firstBodyTop = Math.min(options.abstractTop ?? Number.POSITIVE_INFINITY, captionTop)
  return {
    page,
    overlayWidth,
    overlayHeight,
    structure,
    titleFontFloor,
    firstBodyTop,
    titleLimit: Math.min(firstBodyTop, overlayHeight * 0.3),
    captionTop,
    abstractTop: options.abstractTop,
    lineSize,
  }
}

/** Classify every parsed block of a page without needing a measured text layer. */
export function classifyPageRoles(page: ParsedPage): Map<string, TranslationBlockRole> {
  const context = buildRoleContext(page)
  const roles = new Map<string, TranslationBlockRole>()
  for (const block of page.blocks)
    roles.set(block.id, classifySourceRole(block, block.text, context))
  return roles
}
