/**
 * Right-hand face of the bilingual view. It renders the same PDF page at the
 * same scale and puts the in-place Chinese layer over that copy. The left face
 * remains the ordinary, selectable original; nothing is shown as a single
 * replaced paper or a separately typeset Chinese article.
 */
import * as React from 'react'
import type { InlinePageModel } from './inline/model.js'
import { type InlinePageStatus, InlineTranslationView } from './inline-view.js'

const h = React.createElement

export interface TranslatedPageFaceProps {
  paperId: string
  page: number
  /** Translate only the page currently under the reading position. */
  active: boolean
  bytes: Uint8Array
  scale: number
  width: number
  height: number
  includeReferences: boolean
  forceToken: number
  graphics?: ReadonlyArray<{ x: number; y: number; width: number; height: number }>
  rpc: <T>(endpoint: string, payload?: Record<string, unknown>) => Promise<T | undefined>
  renderPage: (options: {
    bytes: Uint8Array
    pageNumber: number
    scale: number
    canvas: HTMLCanvasElement
    overlay: HTMLElement
    signal?: AbortSignal
  }) => Promise<unknown>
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

export function TranslatedPageFace(props: TranslatedPageFaceProps): React.ReactNode {
  const { paperId, page, active, bytes, scale, width, height } = props
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null)
  const overlayRef = React.useRef<HTMLDivElement | null>(null)
  const [rendered, setRendered] = React.useState(false)
  const [translatedHeight, setTranslatedHeight] = React.useState(height)

  React.useEffect(() => setTranslatedHeight(height), [height])

  // Render at the exact scale of the visible left page. The right page keeps
  // its full original raster underneath; only this face's translated text is
  // typeset in place by InlineTranslationView.
  React.useEffect(() => {
    const canvas = canvasRef.current
    const overlay = overlayRef.current
    if (canvas === null || overlay === null) return
    const controller = new AbortController()
    setRendered(false)
    void props
      .renderPage({
        bytes,
        pageNumber: page,
        scale,
        canvas,
        overlay,
        signal: controller.signal,
      })
      .then(() => {
        if (!controller.signal.aborted) setRendered(true)
      })
      .catch((error: unknown) => {
        if ((error as { name?: string } | undefined)?.name !== 'AbortError') {
          console.warn('[research-desk] translated page render failed', error)
        }
      })
    return () => controller.abort()
  }, [bytes, page, scale, width, height, props.renderPage])

  React.useEffect(
    () => () => {
      props.onHeight(page, 0)
    },
    [page, props.onHeight],
  )

  return h(
    'div',
    {
      'data-rd-bilingual-page': page,
      style: {
        position: 'absolute',
        left: 0,
        top: 0,
        width,
        height: Math.max(height, translatedHeight),
        background: '#fff',
        boxShadow: '0 1px 4px rgba(0,0,0,0.18)',
        overflow: 'visible',
      },
    },
    h('canvas', {
      ref: canvasRef,
      'data-rd-translated-canvas': page,
      'aria-hidden': true,
      style: { display: 'block', width, height, pointerEvents: 'none' },
    }),
    h('div', {
      ref: overlayRef,
      'aria-hidden': true,
      style: {
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        visibility: 'hidden',
        pointerEvents: 'none',
      },
    }),
    rendered
      ? h(InlineTranslationView, {
          paperId,
          page,
          active,
          bytes,
          renderedScale: scale,
          renderedWidth: width,
          renderedHeight: height,
          includeReferences: props.includeReferences,
          forceToken: props.forceToken,
          ...(props.graphics === undefined ? {} : { graphics: props.graphics }),
          rpc: props.rpc,
          extract: props.extract,
          renderTextless: props.renderTextless,
          onHeight: (targetPage: number, nextHeight: number) => {
            setTranslatedHeight(Math.max(height, nextHeight))
            props.onHeight(targetPage, nextHeight)
          },
          onStatus: props.onStatus,
        })
      : null,
  )
}
