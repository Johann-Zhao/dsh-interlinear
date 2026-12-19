import * as React from 'react'
import type { ParsedPage, TextBlock } from '../shared/documents.js'
import type { TranslatedBlock, TranslatedPage } from '../shared/translate.js'
import type { HighlightEntry } from '../shared/vault.js'
import { sourceBlockGeometry } from './translation-fallback.js'
import {
  type LocalBoxes,
  layoutTranslationText,
  TRANSLATION_LINE_HEIGHT,
  type TranslationGeometry,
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

interface SourceTranslation {
  block: TranslatedBlock
  source: TextBlock
  sourceText: string
  title: boolean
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

export interface PositionedTranslation extends TranslationGeometry {
  id: string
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

export function positionTranslations(
  overlay: HTMLElement,
  page: ParsedPage,
  translated: TranslatedPage,
  locate: (text: string) => TranslationGeometry | undefined,
  abstractTop: number | undefined,
  validateGeometry?: (geometry: TranslationGeometry) => boolean,
  previous: readonly PositionedTranslation[] = [],
): PositionedTranslation[] {
  const pageHeight = overlay.clientHeight
  const context = overlay.ownerDocument.createElement('canvas').getContext('2d')
  if (pageHeight === 0 || context === null) return []
  const translatedById = new Map(translated.blocks.map((block) => [block.id, block]))
  const sourceFontSizes = new Map(page.lines.map((line) => [line.start, line.fontSize]))
  const titleFontFloor =
    Math.max(
      0,
      ...page.lines
        .filter((line) => line.rect.y > page.height * 0.65 && !/^\s*arxiv:/i.test(line.text))
        .map((line) => line.fontSize),
    ) * 0.85
  const sourceTop = (block: TextBlock) =>
    (1 - (block.rect.y + block.rect.height) / page.height) * pageHeight
  const captionTop =
    page.page === 1
      ? Math.min(...page.blocks.filter((source) => captionPattern.test(source.text)).map(sourceTop))
      : Infinity
  const firstBodyTop = Math.min(abstractTop ?? Infinity, captionTop)
  const groups: SourceTranslation[][] = []
  let chain: SourceTranslation[] | undefined
  for (const source of page.blocks) {
    const block = translatedById.get(source.id)
    if (block === undefined || block.zh.trim() === '' || /^\s*arxiv:/i.test(source.text)) {
      chain = undefined
      continue
    }
    const title =
      page.page === 1 &&
      source.headingLevel !== undefined &&
      sourceTop(source) < Math.min(firstBodyTop, pageHeight * 0.3) &&
      (sourceFontSizes.get(source.start) ?? 0) >= titleFontFloor &&
      !/@|\b(?:university|institute|department|laboratory)\b/i.test(source.text)
    const item = { block, source, title, sourceText: block.sourceText ?? source.text }
    const first = chain?.[0]
    const last = chain?.at(-1)
    const continuation =
      first !== undefined &&
      last !== undefined &&
      (first.title
        ? title
        : (captionPattern.test(first.sourceText) || abstractPattern.test(first.sourceText)) &&
          !title &&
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

  const result: PositionedTranslation[] = []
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
    const caption = captionContinuation || captionPattern.test(first.sourceText)
    let geometry = locate(sourceText)
    if (geometry === undefined) {
      const fallback = sourceBlockGeometry(
        page,
        items.map((item) => item.source.id),
        overlay.clientWidth,
        overlay.clientHeight,
      )
      if (fallback === undefined) return false
      if (validateGeometry !== undefined && !validateGeometry(fallback)) return false
      geometry = fallback
    }
    const bounds = geometry.bounds
    const lineHeight = geometry.lineHeight
    const centerY = bounds.top + bounds.height / 2
    if (centerY < pageHeight * 0.04 || centerY > pageHeight * 0.94) return false
    if (
      page.page === 1 &&
      !caption &&
      !first.title &&
      bounds.top < (abstractTop ?? captionTop) - 2 &&
      Number.isFinite(firstBodyTop)
    ) {
      return false
    }
    const heading =
      first.title ||
      (!caption &&
        items.length === 1 &&
        first.source.headingLevel !== undefined &&
        first.sourceText.length <= 160)
    const fontWeight = heading ? 700 : 400
    const roleFont = first.title
      ? titleFont
      : heading
        ? headingFont
        : caption
          ? captionFont
          : bodyFont
    const wantsIndent =
      !first.title &&
      !heading &&
      !caption &&
      !abstractPattern.test(first.sourceText) &&
      !/^\s*(?:keywords|index terms)\b/i.test(first.sourceText)
    const joined = joinTranslated(
      items.map((item) => item.block.zh),
      first.title,
    )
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
    if (prior !== undefined && !result.some((other) => intersects(other.bounds, bounds))) {
      accepted = reuseTranslationLayout(prior, bounds)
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
    if (accepted === undefined) return false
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
    })
    return true
  }
  try {
    for (const group of groups) {
      if (place(group) || group.length === 1) continue
      const caption = captionPattern.test(group[0]?.sourceText ?? '')
      for (const item of group) place([item], caption)
    }
  } finally {
    probe.remove()
  }
  return result
}
function intersects(a: LocalBoxes, b: LocalBoxes): boolean {
  return (
    a.left < b.left + b.width &&
    b.left < a.left + a.width &&
    a.top < b.top + b.height &&
    b.top < a.top + a.height
  )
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
      box.eraseRects.map((rect, index) =>
        h('div', {
          key: `${box.id}-${index}`,
          'aria-hidden': true,
          style: {
            position: 'absolute',
            left: rect.left - 0.35,
            top: rect.top - 0.35,
            width: rect.width + 0.7,
            height: rect.height + 0.7,
            background: '#fff',
          },
        }),
      ),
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

function dialogParagraphs(blocks: readonly TranslatedBlock[]): Array<{ id: string; text: string }> {
  const paragraphs: Array<{ id: string; text: string }> = []
  for (const block of blocks) {
    const text = block.zh.trim()
    if (text === '') continue
    const previous = paragraphs.at(-1)
    const source = block.sourceText ?? ''
    const startsSection =
      captionPattern.test(source) ||
      abstractPattern.test(source) ||
      /^\s*(?:keywords|index terms)\b/i.test(source) ||
      sectionPattern.test(source)
    // The Host splits one visual paragraph into several blocks. Joining the
    // fragments avoids a blank line after every comma in the reading dialog.
    if (previous !== undefined && !startsSection && !/[。！？!?…]$/u.test(previous.text)) {
      previous.text += text
      continue
    }
    paragraphs.push({ id: block.id, text })
  }
  return paragraphs
}

export function PageTranslationDialog({
  translated,
  onClose,
}: {
  translated: TranslatedPage
  onClose: () => void
}) {
  const dialog = React.useRef<HTMLDialogElement>(null)
  const missingCount = translated.missingBlockIds?.length ?? 0
  const paragraphs = dialogParagraphs(translated.blocks)
  React.useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return h(
    'dialog',
    {
      ref: dialog,
      'aria-label': `第 ${translated.page} 页译文`,
      onCancel: (event: React.SyntheticEvent) => {
        event.preventDefault()
        onClose()
      },
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === 'Escape') event.stopPropagation()
      },
      style: {
        width: 'min(680px, calc(100vw - 48px))',
        maxHeight: 'min(80vh, 900px)',
        boxSizing: 'border-box',
        border: '1px solid #d6d9de',
        borderRadius: 10,
        padding: 0,
        color: '#161b22',
        background: '#fff',
        boxShadow: '0 18px 48px rgba(15, 23, 42, 0.18)',
      },
    },
    h(
      'header',
      {
        style: {
          position: 'sticky',
          top: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '13px 20px',
          borderBottom: '1px solid #e1e4e8',
          background: '#f8fafc',
        },
      },
      h(
        'div',
        null,
        h(
          'strong',
          { style: { fontSize: 15, letterSpacing: '0.01em' } },
          `第 ${translated.page} 页译文`,
        ),
        missingCount > 0
          ? h(
              'div',
              { style: { fontSize: 12, marginTop: 3, color: '#57606a' } },
              `${missingCount} 段待翻译`,
            )
          : null,
      ),
      h(
        'button',
        {
          type: 'button',
          onClick: onClose,
          autoFocus: true,
          style: {
            padding: '5px 14px',
            borderRadius: 6,
            border: '1px solid #d0d7de',
            background: '#fff',
            color: '#24292f',
            cursor: 'pointer',
          },
        },
        '关闭',
      ),
    ),
    h(
      'div',
      {
        lang: 'zh-CN',
        style: {
          ...bodyTextStyle,
          maxWidth: '68ch',
          margin: '0 auto',
          padding: '18px 22px 26px',
          fontSize: 16,
          lineHeight: 1.85,
          letterSpacing: '0.012em',
          textAlign: 'justify',
        },
      },
      paragraphs.map((paragraph) =>
        h('p', { key: paragraph.id, style: { margin: '0 0 0.9em' } }, paragraph.text),
      ),
    ),
  )
}
