import * as React from 'react'
import { scrollThumbMetrics, scrollTopForThumb } from './reader-scroll.js'

const h = React.createElement

function isScrollable(element: HTMLElement | null | undefined): boolean {
  return (
    element !== null && element !== undefined && element.scrollHeight > element.clientHeight + 1
  )
}

/** Prefer the reader root; fall back to the nearest scrolling ancestor or document. */
function resolveScrollPane(
  preferred: HTMLElement | undefined,
  focus: boolean,
): HTMLElement | undefined {
  const start = preferred
  if (start !== undefined && isScrollable(start)) return start
  const queried =
    document.querySelector<HTMLElement>(
      focus ? '[data-rd-scroll-root="focus"]' : '[data-rd-scroll-root="page"]',
    ) ?? undefined
  if (queried !== undefined && isScrollable(queried)) return queried
  let ancestor: HTMLElement | null = preferred?.parentElement ?? null
  while (ancestor !== null) {
    if (isScrollable(ancestor)) return ancestor
    ancestor = ancestor.parentElement
  }
  const scrolling = document.scrollingElement
  if (scrolling !== null && scrolling instanceof HTMLElement && isScrollable(scrolling)) {
    return scrolling
  }
  return preferred ?? queried
}

export interface ReaderScrollRailProps {
  pane: HTMLElement | undefined
  /** Query the rendered reader root if the pane ref is not ready yet. */
  focus?: boolean
  rightOffset: number
  top?: number
  bottom?: number
}

/** Draggable rail for the continuous reader; it follows the active scroll pane. */
export function ReaderScrollRail(props: ReaderScrollRailProps): React.ReactElement | null {
  const { pane, rightOffset, top = 88, bottom = 16 } = props
  const trackRef = React.useRef<HTMLDivElement>(null)
  const thumbRef = React.useRef<HTMLDivElement>(null)
  const paneRef = React.useRef<HTMLElement>()
  const [dragging, setDragging] = React.useState(false)
  const [hover, setHover] = React.useState(false)
  const draggingRef = React.useRef(false)
  const dragOffsetRef = React.useRef(0)

  const update = React.useCallback(() => {
    const track = trackRef.current
    const thumb = thumbRef.current
    const activePane = paneRef.current
    if (track === null || thumb === null || activePane === undefined) return
    const rect = track.getBoundingClientRect()
    const metrics = scrollThumbMetrics({
      scrollTop: activePane.scrollTop,
      scrollHeight: activePane.scrollHeight,
      clientHeight: activePane.clientHeight,
      trackHeight: rect.height,
    })
    track.style.display = metrics.hidden ? 'none' : 'block'
    thumb.style.height = `${Math.max(40, metrics.thumbHeight)}px`
    thumb.style.top = `${metrics.thumbTop}px`
    track.setAttribute('aria-valuenow', String(Math.round(metrics.progress * 100)))
    track.setAttribute('aria-valuetext', `${Math.round(metrics.progress * 100)}%`)
  }, [])

  React.useEffect(() => {
    const activePane = resolveScrollPane(pane, props.focus === true)
    paneRef.current = activePane
    if (activePane === undefined) return
    update()
    activePane.addEventListener('scroll', update, { passive: true })
    window.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(activePane)
    const mutation = new MutationObserver(update)
    mutation.observe(activePane, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'width', 'height'],
    })
    const track = trackRef.current
    if (track !== null) observer.observe(track)
    window.addEventListener('resize', update)
    return () => {
      activePane.removeEventListener('scroll', update)
      window.removeEventListener('scroll', update)
      observer.disconnect()
      mutation.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [pane, props.focus, update, rightOffset, top, bottom])

  const scrollToPointer = React.useCallback(
    (clientY: number, useOffset: boolean) => {
      const track = trackRef.current
      const thumb = thumbRef.current
      const activePane = paneRef.current
      if (track === null || thumb === null || activePane === undefined) return
      const trackRect = track.getBoundingClientRect()
      const thumbHeight = thumb.getBoundingClientRect().height
      const local = clientY - trackRect.top
      const desiredTop = useOffset ? local - dragOffsetRef.current : local - thumbHeight / 2
      activePane.scrollTop = scrollTopForThumb({
        thumbTop: desiredTop,
        trackHeight: trackRect.height,
        scrollHeight: activePane.scrollHeight,
        clientHeight: activePane.clientHeight,
      })
      update()
    },
    [update],
  )

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (paneRef.current === undefined) return
    event.preventDefault()
    const thumb = thumbRef.current
    const target = event.target as HTMLElement
    const onThumb = thumb !== null && (target === thumb || thumb.contains(target))
    dragOffsetRef.current =
      onThumb && thumb !== null ? event.clientY - thumb.getBoundingClientRect().top : 0
    draggingRef.current = true
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
    scrollToPointer(event.clientY, onThumb)
  }

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    event.preventDefault()
    scrollToPointer(event.clientY, true)
  }

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    draggingRef.current = false
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const activePane = paneRef.current
    if (activePane === undefined) return
    const step = Math.max(120, activePane.clientHeight * 0.85)
    let next: number | undefined
    if (event.key === 'ArrowDown') next = activePane.scrollTop + 60
    else if (event.key === 'ArrowUp') next = activePane.scrollTop - 60
    else if (event.key === 'PageDown' || event.key === ' ') next = activePane.scrollTop + step
    else if (event.key === 'PageUp') next = activePane.scrollTop - step
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = activePane.scrollHeight
    if (next === undefined) return
    event.preventDefault()
    activePane.scrollTop = next
    update()
  }

  return h(
    'div',
    {
      'data-rd-scroll-rail': '1',
      ref: trackRef,
      role: 'scrollbar',
      tabIndex: 0,
      'aria-label': '阅读滚动条',
      'aria-orientation': 'vertical',
      'aria-valuemin': 0,
      'aria-valuemax': 100,
      title: '拖动快速滚动',
      onPointerDown,
      onPointerMove,
      onPointerUp: finishDrag,
      onPointerCancel: finishDrag,
      onKeyDown,
      onMouseEnter: () => setHover(true),
      onMouseLeave: () => setHover(false),
      style: {
        position: 'fixed',
        right: rightOffset,
        top,
        bottom,
        width: 12,
        display: 'none',
        zIndex: 62,
        touchAction: 'none',
        cursor: 'pointer',
        opacity: dragging || hover ? 1 : 0.72,
        transition: 'opacity 0.15s ease, right 0.2s ease',
        borderRadius: 6,
        background: 'rgba(15, 23, 42, 0.05)',
      },
    },
    h('div', {
      ref: thumbRef,
      'aria-hidden': true,
      style: {
        position: 'absolute',
        left: 3,
        top: 0,
        height: 40,
        width: 6,
        minHeight: 40,
        borderRadius: 3,
        background: dragging ? 'rgba(15, 23, 42, 0.62)' : 'rgba(15, 23, 42, 0.36)',
        boxShadow: '0 0 0 1px rgba(255,255,255,0.55)',
        transition: dragging ? 'none' : 'background 0.15s ease',
      },
    }),
  )
}

export interface FloatingReaderToolsProps {
  visible: boolean
  open: boolean
  page: number
  pageCount: number
  translateMode: boolean
  rightOffset: number
  onToggle: () => void
  onJumpPage: (page: number) => void
  onToggleTranslate: () => void
  onAskAI: () => void
}

/**
 * The top toolbar scrolls with the paper. This edge bubble keeps only the three
 * high-frequency controls reachable: page jump, Chinese toggle and Ask AI.
 */
export function FloatingReaderTools(props: FloatingReaderToolsProps): React.ReactElement | null {
  const { visible, open, page, pageCount, translateMode, rightOffset } = props
  if (!visible) return null
  const buttonStyle: React.CSSProperties = {
    border: '1px solid #d0d7de',
    borderRadius: 7,
    background: '#fff',
    color: '#24292f',
    cursor: 'pointer',
    fontSize: 12,
    padding: '6px 10px',
    textAlign: 'center',
  }
  return h(
    'div',
    {
      'data-rd-reader-tools': '1',
      style: {
        position: 'fixed',
        right: rightOffset,
        top: '50%',
        transform: 'translateY(-50%)',
        zIndex: 68,
        transition: 'right 0.2s ease',
      },
    },
    open
      ? h(
          'div',
          {
            style: {
              width: 224,
              borderRadius: 12,
              border: '1px solid #d0d7de',
              background: 'rgba(255,255,255,0.98)',
              boxShadow: '0 12px 32px rgba(15,23,42,0.22)',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              fontSize: 12,
              color: '#24292f',
            },
          },
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              },
            },
            h('strong', { style: { fontSize: 12 } }, '阅读工具'),
            h(
              'button',
              {
                type: 'button',
                onClick: props.onToggle,
                'aria-label': '收起阅读工具',
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: '#57606a',
                  cursor: 'pointer',
                  fontSize: 15,
                  lineHeight: 1,
                  padding: 2,
                },
              },
              '×',
            ),
          ),
          h(
            'label',
            { style: { display: 'flex', alignItems: 'center', gap: 6 } },
            h('span', { style: { flexShrink: 0, color: '#57606a' } }, '页码'),
            h(
              'select',
              {
                'aria-label': '跳转到页面',
                value: page,
                disabled: pageCount <= 1,
                onChange: (event: React.ChangeEvent<HTMLSelectElement>) => {
                  props.onJumpPage(Number(event.target.value))
                },
                style: {
                  flex: 1,
                  minWidth: 0,
                  padding: '5px 6px',
                  borderRadius: 6,
                  border: '1px solid #d0d7de',
                  background: '#fff',
                  color: '#24292f',
                  fontSize: 12,
                },
              },
              ...Array.from({ length: pageCount }, (_, index) =>
                h(
                  'option',
                  { key: index + 1, value: index + 1 },
                  `第 ${index + 1} / ${pageCount} 页`,
                ),
              ),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: props.onToggleTranslate,
              style: {
                ...buttonStyle,
                background: translateMode ? '#111827' : '#fff',
                color: translateMode ? '#fff' : '#24292f',
                fontWeight: translateMode ? 600 : 400,
              },
            },
            translateMode ? '退出中文对照' : '中文对照',
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: props.onAskAI,
              style: buttonStyle,
            },
            '问 AI',
          ),
        )
      : h(
          'button',
          {
            type: 'button',
            onClick: props.onToggle,
            'aria-label': '展开阅读工具',
            title: '阅读工具：页码 / 中文对照 / 问 AI',
            style: {
              width: 38,
              minHeight: 64,
              borderRadius: 10,
              border: '1px solid #d0d7de',
              background: 'rgba(255,255,255,0.97)',
              boxShadow: '0 6px 20px rgba(15,23,42,0.2)',
              color: '#24292f',
              cursor: 'pointer',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              padding: '6px 2px',
            },
          },
          h('span', { 'aria-hidden': true, style: { fontSize: 16, lineHeight: 1 } }, '⋯'),
          h('span', { style: { fontSize: 9, lineHeight: 1, color: '#57606a' } }, `${page}`),
        ),
  )
}
