import * as React from 'react'
import type { TranslatedBlock, TranslatedPage } from '../shared/translate.js'
import type { HighlightEntry } from '../shared/vault.js'
import { highlightedRanges } from './translation-selection.js'
import {
  continuousSelectionBoxes,
  type TranslationPageAnalysis,
  type TranslationReadingUnit,
} from './translation-state.js'

const h = React.createElement

const bodyFont = '"Times New Roman", "SimSun", "Songti SC", "Noto Serif CJK SC", serif'
const headingFont = '"SimHei", "Heiti SC", "Microsoft YaHei", sans-serif'
const titleFont = '"Times New Roman", "SimHei", "Heiti SC", sans-serif'
const captionFont = '"Times New Roman", "Microsoft YaHei", "PingFang SC", sans-serif'

const captionPattern = /^\s*(?:fig(?:ure)?\.?|table)\s*\d+/i
const abstractPattern = /^\s*abstract\b/i
const sectionPattern =
  /^\s*(?:\d+(?:\.\d+)*[.)]?\s+\p{L}|(?:introduction|references|acknowledg[e]?ments?|keywords|index terms)\s*[:.]?\s*$)/iu

/** Parsed continuous scroll per paper:page so toggling single page keeps the paragraph. */
const scrollMemory = new Map<string, number>()

/**
 * Right-hand Chinese page face used by the side-by-side reader.
 *
 * The translated bitmap canvas stays mounted for bitmap copying / zoom, but
 * it must not participate in normal flow: a visibility-hidden 100%-height
 * canvas used to push the continuous reading panel a full page down, where the
 * fixed-height, overflow-hidden page frame clipped it to blank paper. The
 * canvas is therefore absolutely positioned and the mode content owns the flow.
 */
export function TranslatedRightPage({
  page,
  mode,
  rendered,
  left,
  width,
  height,
  transform,
  canvasRef,
  children,
  autoHeight = false,
}: {
  page: number
  mode: TranslationPageAnalysis['mode']
  rendered: boolean
  left: number
  width: number
  height: number
  transform?: string
  canvasRef?: React.Ref<HTMLCanvasElement>
  children?: React.ReactNode
  /** Reflow ("图文阅读") pages grow with their Chinese column instead of clipping at page height. */
  autoHeight?: boolean
}) {
  const showCanvas = mode === 'in-place' || mode === 'original'
  return h(
    'div',
    {
      'data-rd-translated-face': page,
      'data-rd-translation-mode': mode,
      'data-rd-auto-height': autoHeight ? '1' : undefined,
      style: {
        position: 'absolute',
        left,
        top: 0,
        width,
        height: autoHeight ? 'auto' : height,
        minHeight: autoHeight ? height : undefined,
        transform,
        transformOrigin: 'top left',
        background: '#fff',
        boxShadow: '0 1px 4px rgba(0,0,0,0.18)',
        overflow: 'hidden',
      },
    },
    h('canvas', {
      'data-rd-translated': page,
      'aria-label': `第 ${page} 页译文底图`,
      ref: canvasRef,
      style: {
        position: 'absolute',
        inset: 0,
        display: 'block',
        width: '100%',
        height: '100%',
        visibility: showCanvas && rendered ? 'visible' : 'hidden',
      },
    }),
    children,
  )
}

function readScroll(key: string): number {
  return scrollMemory.get(key) ?? 0
}

function writeScroll(key: string, value: number): void {
  scrollMemory.set(key, value)
}

export function HighlightedText({
  unit,
  text,
  highlights,
}: {
  unit: TranslationReadingUnit
  text: string
  highlights: readonly HighlightEntry[]
}) {
  if (highlights.length === 0) return h(React.Fragment, null, text)
  const box = {
    id: unit.id,
    ...(unit.parentId === undefined ? {} : { parentId: unit.parentId }),
    sourceIds: unit.sourceIds ?? [unit.id],
    source: unit.sourceText,
    translated: text,
    lines: [text],
    bounds: { left: 0, top: 0, width: 0, height: 0 },
    eraseRects: [],
    lineHeight: 1,
    fontSize: 1,
    heading: unit.role === 'heading' || unit.role === 'title',
    title: unit.role === 'title',
    caption: unit.role === 'caption',
    fontFamily: '',
  }
  const ranges = highlightedRanges(box, highlights)
  if (ranges.length === 0) return h(React.Fragment, null, text)
  const parts: React.ReactNode[] = []
  let cursor = 0
  for (const range of ranges) {
    const from = Math.max(0, range.start)
    const to = Math.min(text.length, range.end)
    if (to <= from) continue
    if (from > cursor) parts.push(text.slice(cursor, from))
    parts.push(
      h(
        'span',
        { key: `${unit.id}-hl-${from}`, style: { backgroundColor: 'rgba(250, 204, 21, 0.38)' } },
        text.slice(from, to),
      ),
    )
    cursor = to
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return h(React.Fragment, null, ...parts)
}

interface UnitStyle {
  fontFamily: string
  fontWeight: number
  fontSize: number
  lineHeight: number
  margin: string
  textIndent?: string
  textAlign: 'left' | 'center' | 'justify'
  color?: string
}

function styleFor(role: TranslationReadingUnit['role']): UnitStyle {
  switch (role) {
    case 'title':
      return {
        fontFamily: titleFont,
        fontWeight: 700,
        fontSize: 22,
        lineHeight: 1.45,
        margin: '4px 0 20px',
        textAlign: 'center',
      }
    case 'heading':
      return {
        fontFamily: headingFont,
        fontWeight: 700,
        fontSize: 18,
        lineHeight: 1.5,
        margin: '24px 0 10px',
        textAlign: 'left',
      }
    case 'caption':
      return {
        fontFamily: captionFont,
        fontWeight: 400,
        fontSize: 13.5,
        lineHeight: 1.7,
        margin: '8px 0 18px',
        textAlign: 'left',
        color: '#3b4450',
      }
    case 'list':
      return {
        fontFamily: bodyFont,
        fontWeight: 400,
        fontSize: 15.5,
        lineHeight: 1.85,
        margin: '0 0 10px',
        textAlign: 'left',
      }
    case 'abstract':
    case 'keywords':
      return {
        fontFamily: bodyFont,
        fontWeight: 400,
        fontSize: 15,
        lineHeight: 1.8,
        margin: '0 0 12px',
        textAlign: 'justify',
      }
    default:
      return {
        fontFamily: bodyFont,
        fontWeight: 400,
        fontSize: 15.5,
        lineHeight: 1.9,
        margin: '0 0 13px',
        textIndent: '2em',
        textAlign: 'justify',
      }
  }
}

/**
 * Continuous Chinese reading surface used by both the side-by-side right page
 * and the Chinese single-page view. It owns an inner scroll container so a
 * long page never changes the outer page anchors; scrolling at either edge
 * chains back to the outer reader (default overscroll behaviour).
 */
export function ContinuousTranslation({
  page,
  analysis,
  highlights = [],
  paperId,
  onRetryLayout,
  onRetryMissing,
  onLocateOriginal,
  onShowOriginal,
  onOpenFull,
  onRead,
}: {
  page: number
  analysis: TranslationPageAnalysis
  highlights?: readonly HighlightEntry[]
  paperId: string
  onRetryLayout?: () => void
  onRetryMissing?: () => void
  onLocateOriginal?: () => void
  onShowOriginal?: () => void
  onOpenFull?: () => void
  onRead?: () => void
}) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null)
  const scrollKey = `${paperId}:${page}`
  const pageHighlights = highlights.filter((highlight) => highlight.page === page)
  const boxes = React.useMemo(
    () => new Set(continuousSelectionBoxes(analysis).map((box) => box.id)),
    [analysis],
  )

  React.useLayoutEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const saved = readScroll(scrollKey)
    if (saved > 0) element.scrollTop = saved
  }, [scrollKey])

  const pending = analysis.pendingIds.length
  const stale = analysis.staleIds.length
  const isControlTarget = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    target.closest('button, a, input, textarea, select, label, [role="button"]') !== null
  const inHeader = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('[data-rd-continuous-header]') !== null
  const isScrollKey = (key: string): boolean =>
    key === 'ArrowDown' ||
    key === 'ArrowUp' ||
    key === 'PageDown' ||
    key === 'PageUp' ||
    key === 'Home' ||
    key === 'End' ||
    key === ' ' ||
    key === 'Spacebar'
  const headerText =
    pending > 0
      ? `译文分批生成中 · 还有 ${pending} 段待译${stale > 0 ? '（沿用旧译文，待更新）' : ''}`
      : analysis.degraded
        ? '已切换为连续译文 · 原位排版未达标'
        : '连续译文'
  const bannerColor = analysis.degraded && pending === 0 ? '#8a4b08' : '#57606a'
  return h(
    'div',
    {
      ref: scrollRef,
      'data-rd-continuous': page,
      'data-rd-continuous-mode': analysis.degraded
        ? 'degraded'
        : pending > 0
          ? 'partial'
          : 'continuous',
      tabIndex: 0,
      role: 'region',
      'aria-label': `第 ${page} 页连续中文译文`,
      onScroll: (event: React.UIEvent<HTMLDivElement>) => {
        writeScroll(scrollKey, event.currentTarget.scrollTop)
      },
      // Only lock the page to continuous Chinese for actual reading/selection
      // interactions in the body or navigation keys — never because a toolbar
      // button (e.g. "重试原位排版", "打开完整译文") was clicked.
      onWheel: (event: React.WheelEvent<HTMLDivElement>) => {
        if (isControlTarget(event.target)) return
        onRead?.()
      },
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
        if (isControlTarget(event.target) || inHeader(event.target)) return
        onRead?.()
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (isControlTarget(event.target) || inHeader(event.target)) return
        if (isScrollKey(event.key)) onRead?.()
      },
      onTouchMove: (event: React.TouchEvent<HTMLDivElement>) => {
        if (isControlTarget(event.target)) return
        onRead?.()
      },
      style: {
        position: 'relative',
        width: '100%',
        height: '100%',
        overflowY: 'auto',
        overflowX: 'hidden',
        background: '#fff',
        color: '#161b22',
        outlineOffset: -2,
        boxSizing: 'border-box',
      },
    },
    h(
      'div',
      {
        'data-rd-continuous-header': '1',
        style: {
          position: 'sticky',
          top: 0,
          zIndex: 2,
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
          padding: '8px 14px',
          fontSize: 12,
          lineHeight: 1.5,
          color: bannerColor,
          background: 'rgba(248, 250, 252, 0.97)',
          borderBottom: '1px solid #e5e7eb',
        },
      },
      h(
        'span',
        { style: { flex: '1 1 160px', minWidth: 0 } },
        headerText,
        analysis.degraded && analysis.detail !== undefined
          ? h('span', { style: { display: 'block', color: '#8a4b08' } }, `原因：${analysis.detail}`)
          : null,
      ),
      analysis.degraded && onRetryLayout !== undefined
        ? h(
            'button',
            {
              type: 'button',
              onClick: onRetryLayout,
              title: '只重新检测排版，不调用模型翻译',
              style: actionStyle,
            },
            '重试原位排版',
          )
        : null,
      pending > 0 && onRetryMissing !== undefined
        ? h(
            'button',
            {
              type: 'button',
              onClick: onRetryMissing,
              title: '只补译缺失段，已完成的译文不会重译',
              style: actionStyle,
            },
            '重试缺失段',
          )
        : null,
      onLocateOriginal !== undefined
        ? h('button', { type: 'button', onClick: onLocateOriginal, style: actionStyle }, '定位原图')
        : null,
      onShowOriginal !== undefined
        ? h(
            'button',
            { type: 'button', onClick: onShowOriginal, style: actionStyle },
            '临时查看原页',
          )
        : null,
      onOpenFull !== undefined
        ? h('button', { type: 'button', onClick: onOpenFull, style: actionStyle }, '打开完整译文')
        : null,
    ),
    h(
      'div',
      {
        'data-rd-continuous-body': '1',
        lang: 'zh-CN',
        style: {
          padding: '16px 22px 44px',
          boxSizing: 'border-box',
          maxWidth: 760,
          margin: '0 auto',
        },
      },
      analysis.units.length === 0 && pending === 0
        ? h('p', { style: { color: '#57606a', fontSize: 14 } }, '本页暂无连续译文内容。')
        : null,
      analysis.units.map((unit) => {
        const style = styleFor(unit.role)
        const text = unit.zh?.trim() ?? ''
        if (text === '' || !boxes.has(unit.id)) {
          return h(
            'div',
            {
              key: unit.id,
              'data-rd-pending-id': unit.id,
              style: {
                margin: '0 0 12px',
                padding: '8px 12px',
                border: '1px dashed #cbd5e1',
                borderRadius: 6,
                color: '#64748b',
                fontSize: 13,
                background: '#f8fafc',
              },
            },
            `待译${unit.sourceText.trim() === '' ? '' : ` · ${unit.sourceText.trim().slice(0, 90)}${unit.sourceText.trim().length > 90 ? '…' : ''}`}`,
          )
        }
        return h(
          'div',
          {
            key: unit.id,
            'data-rd-ink': '1',
            'data-rd-ink-id': unit.id,
            'data-rd-ink-page': page,
            'data-rd-role': unit.role,
            'data-rd-stale': unit.stale ? '1' : undefined,
            lang: 'zh-CN',
            title: unit.sourceText,
            style: {
              ...style,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'break-word',
              wordBreak: 'normal',
              fontKerning: 'normal',
              position: 'relative',
              userSelect: 'text',
              pointerEvents: 'auto',
            },
          },
          h(HighlightedText, { unit, text, highlights: pageHighlights }),
          unit.stale
            ? h(
                'span',
                {
                  style: {
                    display: 'inline-block',
                    marginLeft: 8,
                    padding: '0 6px',
                    borderRadius: 4,
                    border: '1px solid #d6d9de',
                    fontSize: 11,
                    lineHeight: '18px',
                    color: '#8a4b08',
                    textIndent: 0,
                    verticalAlign: 'middle',
                  },
                },
                '沿用旧译文，待更新',
              )
            : null,
        )
      }),
    ),
  )
}

const actionStyle: React.CSSProperties = {
  padding: '3px 9px',
  borderRadius: 5,
  border: '1px solid #d0d7de',
  background: '#fff',
  color: '#24292f',
  cursor: 'pointer',
  fontSize: 12,
  whiteSpace: 'nowrap',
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
  const missingCount = new Set(translated.missingBlockIds ?? []).size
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
          fontFamily: bodyFont,
          maxWidth: '68ch',
          margin: '0 auto',
          padding: '18px 22px 26px',
          fontSize: 16,
          lineHeight: 1.85,
          letterSpacing: '0.012em',
          textAlign: 'justify',
          maxHeight: 'calc(80vh - 64px)',
          overflowY: 'auto',
          boxSizing: 'border-box',
        },
      },
      paragraphs.map((paragraph) =>
        h(
          'p',
          { key: paragraph.id, style: { margin: '0 0 0.9em', whiteSpace: 'pre-wrap' } },
          paragraph.text,
        ),
      ),
    ),
  )
}

export interface TranslationAsideNote {
  id: string
  index: number
  role: TranslationReadingUnit['role']
  zh: string
  sourceText: string
  parentId?: string
  stale?: boolean
}

/**
 * 原版对照 conflicts (docs/25): a numbered, expanded-by-default list of the
 * Chinese translations for blocks that failed the strict in-place check. The
 * page keeps its original pixels at those spots; a numbered marker on the page
 * and the matching note scroll to each other. Rendered either beside the page
 * (wide panes) or directly under it (narrow panes).
 */
export function TranslationAsideNotes({
  page,
  notes,
  highlights = [],
  margin,
  top,
  left,
  width,
  maxHeight,
  onHeight,
}: {
  page: number
  notes: readonly TranslationAsideNote[]
  highlights?: readonly HighlightEntry[]
  margin: boolean
  top: number
  left: number
  width: number
  maxHeight?: number
  onHeight?: (height: number) => void
}) {
  const innerRef = React.useRef<HTMLDivElement | null>(null)
  React.useLayoutEffect(() => {
    const element = innerRef.current
    if (element === null || onHeight === undefined) return
    const report = (): void => {
      const height = element.offsetHeight
      if (height > 0) onHeight(height)
    }
    report()
    const observer = new ResizeObserver(() => report())
    observer.observe(element)
    return () => observer.disconnect()
  }, [onHeight, notes])
  const pageHighlights = React.useMemo(
    () => highlights.filter((highlight) => highlight.page === page),
    [highlights, page],
  )
  const roleLabel: Record<string, string> = {
    title: '标题',
    heading: '小标题',
    caption: '图注',
    list: '列表',
    body: '正文',
    abstract: '摘要',
    keywords: '关键词',
  }
  return h(
    'aside',
    {
      'data-rd-aside-notes': page,
      'aria-label': `第 ${page} 页冲突区旁注`,
      style: {
        position: 'absolute',
        left,
        top,
        width,
        maxHeight: margin ? maxHeight : undefined,
        overflowY: margin ? 'auto' : 'visible',
        overflowX: 'hidden',
        zIndex: 7,
        boxSizing: 'border-box',
      },
    },
    h(
      'div',
      { ref: innerRef, style: { display: 'flex', flexDirection: 'column', gap: 8 } },
      h(
        'div',
        {
          style: {
            fontSize: 11,
            color: '#8a4b08',
            fontWeight: 600,
            padding: '2px 2px 0',
            userSelect: 'none',
          },
        },
        `冲突区译文 · ${notes.length} 条（默认展开）`,
      ),
      ...notes.map((note) => {
        const unit: TranslationReadingUnit = {
          id: note.id,
          ...(note.parentId === undefined ? {} : { parentId: note.parentId }),
          role: note.role,
          zh: note.zh,
          sourceText: note.sourceText,
          state: note.stale === true ? 'stale' : 'translated',
          stale: note.stale === true,
        }
        return h(
          'div',
          {
            key: note.id,
            'data-rd-note-id': note.id,
            style: {
              border: '1px solid #e0b47a',
              borderRadius: 8,
              padding: '7px 9px',
              background: '#fffaf2',
              boxSizing: 'border-box',
              minWidth: 0,
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                marginBottom: 4,
                fontSize: 11,
                color: '#8a4b08',
                userSelect: 'none',
              },
            },
            h(
              'button',
              {
                type: 'button',
                'data-rd-note-locate': note.id,
                title: '在页面上定位对应的冲突区域',
                onClick: () => {
                  document
                    .querySelector(`[data-rd-note-marker="${note.id}"]`)
                    ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
                },
                style: {
                  width: 20,
                  height: 20,
                  borderRadius: 999,
                  border: '1px solid #d97706',
                  background: '#fff7e6',
                  color: '#9a4a00',
                  cursor: 'pointer',
                  fontWeight: 700,
                  fontSize: 11,
                  padding: 0,
                  lineHeight: '18px',
                  flexShrink: 0,
                },
              },
              String(note.index),
            ),
            h('span', null, roleLabel[note.role] ?? '原文'),
            note.stale === true ? h('span', { style: { marginLeft: 'auto' } }, '沿用旧译') : null,
          ),
          h(
            'div',
            {
              'data-rd-ink': '1',
              'data-rd-ink-id': note.id,
              'data-rd-ink-page': page,
              'data-rd-role': note.role,
              lang: 'zh-CN',
              title: note.sourceText,
              style: {
                fontFamily: bodyFont,
                fontSize: 14,
                lineHeight: 1.68,
                color: '#24292f',
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                lineBreak: 'strict',
                userSelect: 'text',
              },
            },
            h(HighlightedText, { unit, text: note.zh, highlights: pageHighlights }),
          ),
        )
      }),
    ),
  )
}
