/**
 * The only full-page translation surface.
 *
 * The original PDF canvas stays underneath. A transparent patch canvas copies
 * text-free background pixels only inside accepted source boxes, and real HTML
 * Chinese text is placed over them. No alternate page, second column,
 * continuous article or reflow mode exists here.
 */
import * as React from 'react'
import type { InlineSourceUnit, InlineTranslationResult } from '../shared/translate.js'
import { type InlinePlan, planInlineTranslation } from './inline/layout.js'
import { type InlineLayoutUnit, type InlinePageModel, inlineSourceUnits } from './inline/model.js'

const h = React.createElement

export interface InlinePageStatus {
  page: number
  translated: number
  pending: number
  fallback: number
  cached: boolean
  error?: string
}

export interface InlineTranslationViewProps {
  paperId: string
  page: number
  active: boolean
  bytes?: Uint8Array
  renderedScale: number
  renderedWidth: number
  renderedHeight: number
  includeReferences: boolean
  forceToken: number
  graphics?: ReadonlyArray<{ x: number; y: number; width: number; height: number }>
  rpc: <T>(endpoint: string, payload?: Record<string, unknown>) => Promise<T | undefined>
  extract: (input: { bytes: Uint8Array; pageNumber: number }) => Promise<InlinePageModel>
  renderTextless: (input: {
    bytes: Uint8Array
    pageNumber: number
    scale: number
    canvas: HTMLCanvasElement
    signal?: AbortSignal
  }) => Promise<{ width: number; height: number }>
  onHeight: (page: number, height: number) => void
  onStatus: (status: InlinePageStatus) => void
}

const CJK_FONT =
  '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function InlineTranslationView(props: InlineTranslationViewProps): React.ReactNode {
  const {
    paperId,
    page,
    active,
    bytes,
    renderedScale,
    renderedWidth,
    renderedHeight,
    includeReferences,
    forceToken,
  } = props
  const cleanRef = React.useRef<HTMLCanvasElement | null>(null)
  const patchRef = React.useRef<HTMLCanvasElement | null>(null)
  const measureRef = React.useRef<HTMLDivElement | null>(null)
  const [model, setModel] = React.useState<InlinePageModel>()
  const [translations, setTranslations] = React.useState<Record<string, string>>({})
  const [plan, setPlan] = React.useState<InlinePlan>()
  const [cleanVersion, setCleanVersion] = React.useState(0)
  const [error, setError] = React.useState<string>()
  const [cached, setCached] = React.useState(false)
  const [openFallback, setOpenFallback] = React.useState<string>()
  const lastReportedRef = React.useRef('')
  const lastHeightRef = React.useRef(0)

  // Extract once per paper/page. Zoom and layout changes never re-extract or
  // alter ids, so cached translations stay valid.
  React.useEffect(() => {
    if (!active || bytes === undefined) return
    let cancelled = false
    setModel(undefined)
    setTranslations({})
    setPlan(undefined)
    setError(undefined)
    setCached(false)
    setOpenFallback(undefined)
    void props
      .extract({ bytes, pageNumber: page })
      .then((result) => {
        if (!cancelled) setModel(result)
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(messageOf(failure))
      })
    return () => {
      cancelled = true
    }
  }, [active, bytes, page, paperId])

  // Request current page only when its reader surface is actually rendered.
  React.useEffect(() => {
    if (!active || model === undefined) return
    let cancelled = false
    const units: InlineSourceUnit[] = inlineSourceUnits(model, includeReferences)
    if (units.length === 0) {
      setTranslations({})
      return
    }
    void props
      .rpc<InlineTranslationResult>('translate.inline', {
        id: paperId,
        page,
        extractionVersion: model.version,
        includeReferences,
        units,
        ...(forceToken > 0 ? { force: true } : {}),
      })
      .then((result) => {
        if (cancelled || result === undefined) return
        const next: Record<string, string> = {}
        for (const unit of result.units) {
          if (typeof unit.zh === 'string' && unit.zh.trim()) next[unit.id] = unit.zh
        }
        setTranslations(next)
        setCached(result.cached)
        setError(undefined)
      })
      .catch((failure: unknown) => {
        if (cancelled) return
        setTranslations({})
        setCached(false)
        setError(messageOf(failure))
      })
    return () => {
      cancelled = true
    }
  }, [active, model, includeReferences, forceToken, page, paperId, props.rpc])

  // Paint the hidden text-free background at the same scale as the visible
  // original. This is independent from translation results: a slow model never
  // hides the original page.
  React.useEffect(() => {
    if (!active || model === undefined || bytes === undefined || renderedWidth <= 0) return
    const canvas = cleanRef.current
    if (canvas === null) return
    const controller = new AbortController()
    void props
      .renderTextless({
        bytes,
        pageNumber: page,
        scale: renderedScale,
        canvas,
        signal: controller.signal,
      })
      .then(() => {
        if (!controller.signal.aborted) setCleanVersion((value) => value + 1)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted && (failure as { name?: string })?.name !== 'AbortError') {
          setError(messageOf(failure))
        }
      })
    return () => controller.abort()
  }, [active, model, bytes, page, renderedScale, renderedWidth, props.renderTextless])

  // Layout is pure except for real DOM text measurement. No line break or
  // font decision is reused from another zoom: the browser lays out Chinese
  // again at the new size and the source PDF is never re-read for geometry.
  React.useLayoutEffect(() => {
    if (!active || model === undefined || cleanVersion === 0) return
    const measure = measureRef.current
    if (measure === null) return
    const scale = renderedWidth / model.width
    const measureText = (
      unit: InlineLayoutUnit,
      text: string,
      fontScale: number,
      widthOverride?: number,
    ): number => {
      const boxes = unit.boxes
      const x = Math.min(...boxes.map((box) => box.x)) * scale
      const right =
        widthOverride === undefined
          ? Math.max(...boxes.map((box) => box.x + box.width)) * scale
          : x + widthOverride * scale
      const fontSize = unit.fontSize * scale * fontScale
      measure.style.width = `${Math.max(1, right - x)}px`
      measure.style.fontSize = `${fontSize}px`
      measure.style.fontWeight = String(unit.fontWeight)
      measure.style.lineHeight = `${fontSize * unit.lineHeight}px`
      measure.textContent = text
      return measure.offsetHeight
    }
    const next = planInlineTranslation({
      model,
      translations,
      scale,
      includeReferences,
      measure: measureText,
      ...(props.graphics === undefined ? {} : { graphics: props.graphics }),
    })
    setPlan(next)
  }, [active, model, translations, cleanVersion, renderedWidth, includeReferences, props.graphics])

  // Copy background only inside accepted source line boxes. Every other pixel
  // of the visible original canvas remains untouched.
  React.useLayoutEffect(() => {
    const canvas = patchRef.current
    const cleanCanvas = cleanRef.current
    if (canvas === null || cleanCanvas === null) return
    const pixelWidth = cleanCanvas.width
    const pixelHeight = cleanCanvas.height
    if (pixelWidth === 0 || pixelHeight === 0) return
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    const context = canvas.getContext('2d')
    if (context === null) return
    context.clearRect(0, 0, pixelWidth, pixelHeight)
    if (!active || plan === undefined) return
    const ratioX = pixelWidth / renderedWidth
    const ratioY = pixelHeight / renderedHeight
    for (const placement of plan.placements) {
      for (const box of placement.sourceBoxes) {
        const sx = Math.max(0, Math.floor(box.x * ratioX))
        const sy = Math.max(0, Math.floor(box.y * ratioY))
        const sw = Math.min(pixelWidth - sx, Math.ceil(box.width * ratioX) + 1)
        const sh = Math.min(pixelHeight - sy, Math.ceil(box.height * ratioY) + 1)
        if (sw <= 0 || sh <= 0) continue
        context.drawImage(cleanCanvas, sx, sy, sw, sh, sx, sy, sw, sh)
      }
    }
  }, [active, plan, cleanVersion, renderedWidth, renderedHeight])

  React.useEffect(() => {
    if (!active || plan === undefined) return
    if (lastHeightRef.current !== plan.height) {
      lastHeightRef.current = plan.height
      props.onHeight(page, plan.height)
    }
  }, [active, plan, page, props.onHeight])

  React.useEffect(
    () => () => {
      if (lastHeightRef.current !== 0) {
        lastHeightRef.current = 0
        props.onHeight(page, 0)
      }
    },
    [page, props.onHeight],
  )

  const eligibleCount =
    model === undefined
      ? 0
      : model.units.filter((unit) => unit.eligible && (includeReferences || !unit.reference)).length
  React.useEffect(() => {
    if (!active || model === undefined || plan === undefined) return
    const translatedIds = new Set(plan.placements.map((placement) => placement.id))
    const fallbackIds = new Set(plan.fallbackIds)
    const status: InlinePageStatus = {
      page,
      translated: translatedIds.size,
      pending: Math.max(0, eligibleCount - [...new Set([...translatedIds, ...fallbackIds])].length),
      fallback: fallbackIds.size,
      cached,
      ...(error === undefined ? {} : { error }),
    }
    const serialized = JSON.stringify(status)
    if (serialized !== lastReportedRef.current) {
      lastReportedRef.current = serialized
      props.onStatus(status)
    }
  }, [active, model, plan, eligibleCount, cached, error, page, props.onStatus])

  if (!active) return null
  const unitById = new Map(model?.units.map((unit) => [unit.id, unit]) ?? [])
  const fallbackIds = plan?.fallbackIds ?? []
  const scale = model === undefined ? 0 : renderedWidth / model.width

  return h(
    'div',
    {
      'data-rd-inline': page,
      'data-rd-inline-state':
        plan === undefined ? (error === undefined ? 'reading' : 'error') : 'laid-out',
      'data-rd-inline-fallback-reasons': JSON.stringify(plan?.fallbackReasons ?? {}),
      'data-rd-inline-fallback-heights': JSON.stringify(plan?.fallbackHeights ?? {}),
      'data-rd-inline-fallback-lanes': JSON.stringify(plan?.fallbackLaneHeights ?? {}),
      style: {
        position: 'absolute',
        inset: 0,
        height: Math.max(renderedHeight, plan?.height ?? 0),
        pointerEvents: 'none',
        zIndex: 6,
        overflow: 'visible',
      },
    },
    h('canvas', {
      ref: cleanRef,
      'data-rd-inline-clean': page,
      'aria-hidden': true,
      style: { display: 'none' },
    }),
    h('canvas', {
      ref: patchRef,
      'data-rd-inline-patches': page,
      'aria-hidden': true,
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: renderedWidth,
        height: renderedHeight,
        pointerEvents: 'none',
      },
    }),
    h('div', {
      ref: measureRef,
      'data-rd-inline-measure': page,
      'aria-hidden': true,
      style: {
        position: 'absolute',
        left: -100000,
        top: 0,
        visibility: 'hidden',
        pointerEvents: 'none',
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
        wordBreak: 'normal',
        fontFamily: CJK_FONT,
        boxSizing: 'border-box',
      },
    }),
    ...(plan?.placements.map((placement) =>
      h(
        'div',
        {
          key: `${placement.id}-${placement.piece}`,
          'data-rd-inline-unit': placement.id,
          'data-rd-inline-piece': placement.piece,
          lang: 'zh-CN',
          style: {
            position: 'absolute',
            left: placement.x,
            top: placement.y,
            width: placement.width,
            boxSizing: 'border-box',
            color: '#111827',
            fontFamily: CJK_FONT,
            fontSize: placement.fontSize,
            lineHeight: `${placement.lineHeight}px`,
            fontWeight: placement.fontWeight,
            textAlign: placement.align,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            wordBreak: 'normal',
            textIndent: 0,
            textJustify: 'none',
            textRendering: 'optimizeLegibility',
            pointerEvents: 'auto',
            userSelect: 'text',
          },
        },
        placement.text,
      ),
    ) ?? []),
    ...fallbackIds.map((id) => {
      const unit = unitById.get(id)
      const zh = translations[id]
      if (unit === undefined || zh === undefined || scale <= 0) return null
      const boxes = unit.boxes.map((box) => ({
        x: box.x * scale,
        y: box.y * scale,
        width: box.width * scale,
        height: box.height * scale,
      }))
      const last = boxes.at(-1)
      if (last === undefined) return null
      const open = openFallback === id
      return h(
        React.Fragment,
        { key: `fallback-${id}` },
        h(
          'button',
          {
            type: 'button',
            'data-rd-inline-fallback': id,
            title: '本段保持原文；点击查看中文',
            onClick: () => setOpenFallback((current) => (current === id ? undefined : id)),
            style: {
              position: 'absolute',
              left: last.x + last.width,
              top: last.y,
              padding: '0 4px',
              border: '1px solid #cbd5e1',
              borderRadius: 4,
              background: '#f8fafc',
              color: '#475569',
              fontSize: Math.max(9, Math.min(11, unit.fontSize * scale * 0.85)),
              lineHeight: 1.35,
              cursor: 'pointer',
              pointerEvents: 'auto',
            },
          },
          '译',
        ),
        open
          ? h(
              'div',
              {
                role: 'dialog',
                'aria-label': '本段中文译文',
                'data-rd-inline-fallback-card': id,
                style: {
                  position: 'absolute',
                  left: Math.max(
                    0,
                    Math.min(last.x, renderedWidth - Math.min(360, renderedWidth - 16)),
                  ),
                  top: last.y + last.height + 4,
                  width: Math.min(360, renderedWidth - 16),
                  padding: '8px 10px',
                  border: '1px solid #cbd5e1',
                  borderRadius: 8,
                  background: '#fff',
                  color: '#111827',
                  boxShadow: '0 4px 16px rgba(15,23,42,.18)',
                  fontFamily: CJK_FONT,
                  fontSize: Math.max(12, Math.min(16, unit.fontSize * scale)),
                  lineHeight: 1.55,
                  pointerEvents: 'auto',
                  zIndex: 12,
                },
              },
              zh,
            )
          : null,
      )
    }),
  )
}
