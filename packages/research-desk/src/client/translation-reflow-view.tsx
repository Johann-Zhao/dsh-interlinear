/**
 * "图文阅读" rendering surface (docs/25).
 *
 * Right-hand Chinese column for the side-by-side view and the whole face for
 * the Chinese single-page view. It has NO inner scroll container: the reader's
 * one outer scroll area owns scrolling and the page grows naturally with the
 * translated text. Regions are cropped from the already rendered original page
 * canvas, so figures keep their vector/raster source without extra model calls.
 */
import * as React from 'react'
import type { HighlightEntry } from '../shared/vault.js'
import { HighlightedText } from './translation-reading.js'
import type { ReflowContent, ReflowRegionEntry } from './translation-reflow.js'
import type { TranslationReadingUnit } from './translation-state.js'

const h = React.createElement

const bodyFont = '"Times New Roman", "SimSun", "Songti SC", "Noto Serif CJK SC", serif'
const headingFont = '"SimSun", "Songti SC", "Noto Serif CJK SC", "Microsoft YaHei", serif'
const titleFont = '"Times New Roman", "SimHei", "Heiti SC", "Microsoft YaHei", sans-serif'
const captionFont = '"Times New Roman", "Microsoft YaHei", "PingFang SC", sans-serif'

export interface ReflowTranslationProps {
  page: number
  content: ReflowContent
  /** Page size at PDF scale 1 (used for the image placeholder aspect ratio). */
  pageWidth: number
  pageHeight: number
  highlights?: readonly HighlightEntry[]
  /** 1 = standard (16px body); the toolbar offers a few steps around it. */
  fontScale?: number
  getPageCanvas: (page: number) => HTMLCanvasElement | undefined
  /** Bumped whenever the reader finished re-rasterizing a page canvas. */
  renderVersion: number
  onRetryUnit?: (unitId: string) => void
  onLocateOriginal?: (unitId: string) => void
  onRead?: () => void
  /** Reports the natural (untransformed) height so the page row can grow. */
  onHeight?: (height: number) => void
}

interface UnitTypography {
  fontFamily: string
  fontWeight: number
  fontSize: number
  lineHeight: number
  margin: string
  textAlign: 'left' | 'center'
  color: string
  textIndent?: string
}

function typographyFor(role: TranslationReadingUnit['role'], scale: number): UnitTypography {
  switch (role) {
    case 'title':
      return {
        fontFamily: titleFont,
        fontWeight: 700,
        fontSize: 23 * scale,
        lineHeight: 1.38,
        margin: '2px 0 14px',
        textAlign: 'center',
        color: '#111827',
      }
    case 'heading':
      return {
        fontFamily: headingFont,
        fontWeight: 700,
        fontSize: 19 * scale,
        lineHeight: 1.5,
        margin: '22px 0 8px',
        textAlign: 'left',
        color: '#111827',
      }
    case 'caption':
      return {
        fontFamily: captionFont,
        fontWeight: 400,
        fontSize: 14 * scale,
        lineHeight: 1.7,
        margin: '8px 0 18px',
        textAlign: 'left',
        color: '#3b4450',
      }
    case 'list':
      return {
        fontFamily: bodyFont,
        fontWeight: 400,
        fontSize: 16 * scale,
        lineHeight: 1.72,
        margin: '0 0 9px',
        textAlign: 'left',
        color: '#161b22',
        textIndent: '0',
      }
    case 'abstract':
    case 'keywords':
      return {
        fontFamily: bodyFont,
        fontWeight: 400,
        fontSize: 16 * scale,
        lineHeight: 1.72,
        margin: '0 0 12px',
        textAlign: 'left',
        color: '#161b22',
      }
    default:
      return {
        fontFamily: bodyFont,
        fontWeight: 400,
        fontSize: 16 * scale,
        lineHeight: 1.72,
        margin: '0 0 12px',
        textAlign: 'left',
        color: '#161b22',
      }
  }
}

const actionStyle: React.CSSProperties = {
  padding: '2px 9px',
  borderRadius: 5,
  border: '1px solid #d0d7de',
  background: '#fff',
  color: '#24292f',
  cursor: 'pointer',
  fontSize: 12,
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

function PendingUnit({
  unit,
  page,
  scale,
  onRetryUnit,
}: {
  unit: TranslationReadingUnit
  page: number
  scale: number
  onRetryUnit?: (unitId: string) => void
}) {
  const preview = unit.sourceText.replace(/\s+/g, ' ').trim()
  return h(
    'div',
    {
      'data-rd-reflow-pending': unit.id,
      'data-rd-pending-id': unit.id,
      'data-rd-unit-id': unit.id,
      'data-rd-ink-page': page,
      style: {
        margin: '0 0 12px',
        padding: '8px 12px',
        border: '1px dashed #cbd5e1',
        borderRadius: 6,
        color: '#64748b',
        fontSize: 13 * Math.min(scale, 1.1),
        lineHeight: 1.6,
        background: '#f8fafc',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
      },
    },
    h(
      'span',
      { style: { minWidth: 0, overflowWrap: 'anywhere' } },
      preview === '' ? '待译' : `待译 · ${preview.slice(0, 96)}${preview.length > 96 ? '…' : ''}`,
    ),
    onRetryUnit === undefined
      ? null
      : h(
          'button',
          {
            type: 'button',
            'data-rd-retry-unit': unit.id,
            onClick: () => onRetryUnit(unit.id),
            title: '只补译这一段，已完成的译文不会重译',
            style: actionStyle,
          },
          '补译本段',
        ),
  )
}

function ReflowUnit({
  unit,
  page,
  pageHighlights,
  scale,
  onRetryUnit,
  onLocateOriginal,
}: {
  unit: TranslationReadingUnit
  page: number
  pageHighlights: readonly HighlightEntry[]
  scale: number
  onRetryUnit?: (unitId: string) => void
  onLocateOriginal?: (unitId: string) => void
}) {
  const text = unit.zh?.trim() ?? ''
  if (text === '' || unit.state === 'pending') {
    return h(PendingUnit, {
      unit,
      page,
      scale,
      ...(onRetryUnit === undefined ? {} : { onRetryUnit }),
    })
  }
  const typography = typographyFor(unit.role, scale)
  return h(
    'div',
    {
      'data-rd-unit-id': unit.id,
      'data-rd-unit-role': unit.role,
      style: {
        margin: typography.margin,
        textAlign: typography.textAlign,
        ...(typography.textIndent === undefined ? {} : { textIndent: typography.textIndent }),
        position: 'relative',
      },
    },
    h(
      'div',
      {
        'data-rd-ink': '1',
        'data-rd-ink-id': unit.id,
        'data-rd-ink-page': page,
        'data-rd-role': unit.role,
        'data-rd-stale': unit.stale ? '1' : undefined,
        lang: 'zh-CN',
        title:
          onLocateOriginal === undefined
            ? unit.sourceText
            : `${unit.sourceText}\n（双击定位左侧原文）`,
        onDoubleClick: onLocateOriginal === undefined ? undefined : () => onLocateOriginal(unit.id),
        style: {
          fontFamily: typography.fontFamily,
          fontWeight: typography.fontWeight,
          fontSize: typography.fontSize,
          lineHeight: typography.lineHeight,
          color: typography.color,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          wordBreak: 'normal',
          fontKerning: 'normal',
          lineBreak: 'strict',
          textAlign: typography.textAlign,
          userSelect: 'text',
          pointerEvents: 'auto',
        },
      },
      h(HighlightedText, { unit, text, highlights: pageHighlights }),
    ),
    unit.stale
      ? h(
          'span',
          {
            style: {
              display: 'inline-block',
              marginTop: 2,
              padding: '0 6px',
              borderRadius: 4,
              border: '1px solid #e2d5c3',
              fontSize: 11,
              lineHeight: '17px',
              color: '#8a4b08',
              background: '#fffaf2',
              userSelect: 'none',
            },
          },
          '沿用旧译，待更新',
        )
      : null,
  )
}

function ZoomCanvas({
  source,
  label,
  onClose,
}: {
  source: HTMLCanvasElement
  label: string
  onClose: () => void
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const naturalWidth = Math.max(
    1,
    Math.round(source.width / Math.max(1, window.devicePixelRatio || 1)),
  )
  const displayWidth = Math.min(
    Math.max(320, window.innerWidth - 72),
    Math.max(Math.round(naturalWidth * 1.9), 520),
  )
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    canvas.width = source.width
    canvas.height = source.height
    canvas.getContext('2d')?.drawImage(source, 0, 0)
  }, [source])
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return h(
    'div',
    {
      'data-rd-reflow-zoom': '1',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': `${label} 放大查看`,
      onClick: onClose,
      style: {
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(15, 23, 42, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 18,
        boxSizing: 'border-box',
        cursor: 'zoom-out',
      },
    },
    h(
      'div',
      {
        onClick: (event: React.MouseEvent) => event.stopPropagation(),
        style: {
          background: '#fff',
          borderRadius: 10,
          boxShadow: '0 24px 64px rgba(15, 23, 42, 0.35)',
          maxWidth: '92vw',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          cursor: 'default',
        },
      },
      h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 16,
            padding: '8px 14px',
            borderBottom: '1px solid #e5e7eb',
            fontSize: 13,
            color: '#24292f',
            background: '#f8fafc',
          },
        },
        h('span', null, `${label} · 放大查看`),
        h(
          'button',
          { type: 'button', onClick: onClose, style: actionStyle, autoFocus: true },
          '关闭',
        ),
      ),
      h(
        'div',
        { style: { overflow: 'auto', maxHeight: 'calc(92vh - 44px)', background: '#fff' } },
        h('canvas', {
          ref: canvasRef,
          style: { display: 'block', width: displayWidth, maxWidth: 'none', height: 'auto' },
        }),
      ),
    ),
  )
}

function ReflowRegion({
  entry,
  page,
  pageWidth,
  pageHeight,
  pageHighlights,
  scale,
  getPageCanvas,
  renderVersion,
  onRetryUnit,
  onLocateOriginal,
}: {
  entry: ReflowRegionEntry
  page: number
  pageWidth: number
  pageHeight: number
  pageHighlights: readonly HighlightEntry[]
  scale: number
  getPageCanvas: (page: number) => HTMLCanvasElement | undefined
  renderVersion: number
  onRetryUnit?: (unitId: string) => void
  onLocateOriginal?: (unitId: string) => void
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const [ready, setReady] = React.useState(false)
  const [zoomOpen, setZoomOpen] = React.useState(false)
  const region = entry.region
  const { x, y, width, height } = region
  // Draw whenever the reader re-rasterized the source page (zoom) or the region
  // itself changed. Crop pixels straight from the original page canvas.
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const source = getPageCanvas(page)
    if (source === undefined || source.width === 0 || source.height === 0) {
      setReady(false)
      return
    }
    const sx = Math.max(0, Math.min(source.width - 1, Math.round(x * source.width)))
    const sy = Math.max(0, Math.min(source.height - 1, Math.round(y * source.height)))
    const sw = Math.max(1, Math.min(source.width - sx, Math.round(width * source.width)))
    const sh = Math.max(1, Math.min(source.height - sy, Math.round(height * source.height)))
    if (canvas.width !== sw) canvas.width = sw
    if (canvas.height !== sh) canvas.height = sh
    const context = canvas.getContext('2d')
    if (context === null) return
    context.clearRect(0, 0, sw, sh)
    context.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh)
    setReady(true)
  }, [page, x, y, width, height, renderVersion, getPageCanvas])

  const aspect = `${Math.max(1, pageWidth * width)} / ${Math.max(1, pageHeight * height)}`
  const caption =
    entry.caption === undefined
      ? null
      : h(ReflowUnit, {
          unit: { ...entry.caption, role: 'caption' },
          page,
          pageHighlights,
          scale,
          ...(onRetryUnit === undefined ? {} : { onRetryUnit }),
          ...(onLocateOriginal === undefined ? {} : { onLocateOriginal }),
        })
  const showLabel = entry.kind === 'original'
  return h(
    'figure',
    {
      'data-rd-reflow-region': entry.id,
      'data-rd-region-kind': entry.kind,
      'data-rd-region-label': entry.label,
      style: { margin: '10px 0 16px', padding: 0 },
    },
    entry.captionPosition === 'above' ? caption : null,
    showLabel
      ? h(
          'div',
          {
            style: {
              fontSize: 12 * Math.min(scale, 1.1),
              color: '#8a8f98',
              margin: '2px 0 4px',
              userSelect: 'none',
            },
          },
          entry.label,
        )
      : null,
    h(
      'div',
      {
        'data-rd-reflow-figure': entry.id,
        style: {
          position: 'relative',
          width: '100%',
          aspectRatio: aspect,
          background: '#fff',
          border: '1px solid #e8eaed',
          borderRadius: 4,
          overflow: 'hidden',
          boxSizing: 'border-box',
        },
      },
      h('canvas', {
        ref: canvasRef,
        role: 'img',
        'aria-label': `${entry.label} 原图`,
        title: '点击放大查看',
        'data-rd-reflow-canvas': entry.id,
        onClick: () => setZoomOpen(true),
        style: {
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          display: 'block',
          cursor: 'zoom-in',
          opacity: ready ? 1 : 0,
        },
      }),
      ready
        ? null
        : h(
            'div',
            {
              'data-rd-reflow-loading': entry.id,
              style: {
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#94a3b8',
                fontSize: 12,
                background: '#fbfcfd',
                pointerEvents: 'none',
              },
            },
            `${entry.label} · 原图载入中…`,
          ),
      zoomOpen && ready
        ? h(ZoomCanvas, {
            source: canvasRef.current as HTMLCanvasElement,
            label: entry.label,
            onClose: () => setZoomOpen(false),
          })
        : null,
    ),
    entry.captionPosition === 'below' ? caption : null,
  )
}

/**
 * Natural-flow Chinese reading column. Rendered inside `TranslatedRightPage`
 * (side-by-side) or the Chinese single-page face; never creates its own
 * scroll container.
 */
export function ReflowTranslation({
  page,
  content,
  pageWidth,
  pageHeight,
  highlights = [],
  fontScale = 1,
  getPageCanvas,
  renderVersion,
  onRetryUnit,
  onLocateOriginal,
  onRead,
  onHeight,
}: ReflowTranslationProps) {
  const rootRef = React.useRef<HTMLDivElement | null>(null)
  const pageHighlights = React.useMemo(
    () => highlights.filter((highlight) => highlight.page === page),
    [highlights, page],
  )
  React.useLayoutEffect(() => {
    const element = rootRef.current
    if (element === null || onHeight === undefined) return
    const report = (): void => {
      const height = element.offsetHeight
      if (height > 0) onHeight(height)
    }
    report()
    const observer = new ResizeObserver(() => report())
    observer.observe(element)
    return () => observer.disconnect()
  }, [onHeight])
  return h(
    'div',
    {
      ref: rootRef,
      'data-rd-reflow': page,
      lang: 'zh-CN',
      onPointerDown: () => onRead?.(),
      onWheel: () => onRead?.(),
      style: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '20px 26px 38px',
        background: '#fff',
        color: '#161b22',
        textRendering: 'optimizeLegibility',
        userSelect: 'text',
      },
    },
    content.entries.length === 0
      ? h(
          'p',
          { style: { color: '#57606a', fontSize: 14, margin: 0 } },
          '本页暂无可重排的译文内容。',
        )
      : null,
    content.entries.map((entry) =>
      entry.kind === 'text'
        ? h(ReflowUnit, {
            key: entry.unit.id,
            unit: entry.unit,
            page,
            pageHighlights,
            scale: fontScale,
            ...(onRetryUnit === undefined ? {} : { onRetryUnit }),
            ...(onLocateOriginal === undefined ? {} : { onLocateOriginal }),
          })
        : h(ReflowRegion, {
            key: entry.id,
            entry,
            page,
            pageWidth,
            pageHeight,
            pageHighlights,
            scale: fontScale,
            getPageCanvas,
            renderVersion,
            ...(onRetryUnit === undefined ? {} : { onRetryUnit }),
            ...(onLocateOriginal === undefined ? {} : { onLocateOriginal }),
          }),
    ),
  )
}
