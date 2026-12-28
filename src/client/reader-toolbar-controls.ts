import * as React from 'react'
import { MAX_ZOOM, MIN_ZOOM, nextZoomPreset } from './reader-zoom.js'

const h = React.createElement

/** Theme tokens owned by the workbench; passed in so the palette stays single-sourced. */
export interface ReaderToolbarColors {
  fg: string
  muted: string
  border: string
  surface: string
  accent: string
}

export interface ReaderZoomControlsProps {
  colors: ReaderToolbarColors
  currentPage: number
  pageCount: number
  thumbsOpen: boolean
  zoomLabel: number
  /** Latest committed zoom multiplier, read on click so fast presses step from it. */
  getZoom: () => number
  onToggleThumbs: () => void
  onApplyZoom: (zoom: number) => void
  onScheduleZoom: (zoom: number) => void
}

/**
 * R02: page navigation and zoom live in the single sticky reader bar so long
 * pages keep return / 对照 / AI / translation controls beside them.
 */
export function readerZoomControls(props: ReaderZoomControlsProps): React.ReactElement[] {
  const {
    colors,
    currentPage,
    pageCount,
    thumbsOpen,
    zoomLabel,
    getZoom,
    onToggleThumbs,
    onApplyZoom,
    onScheduleZoom,
  } = props
  return [
    h(
      'button',
      {
        key: 'page',
        type: 'button',
        'data-rd-page-jump': '1',
        onClick: onToggleThumbs,
        title: '打开页面缩略图列表',
        style: {
          padding: '3px 10px',
          borderRadius: 6,
          border: `1px solid ${colors.border}`,
          background: thumbsOpen ? colors.surface : 'transparent',
          color: colors.fg,
          cursor: 'pointer',
          fontSize: 12,
          whiteSpace: 'nowrap',
        },
      },
      `第 ${currentPage} / ${pageCount} 页 ${thumbsOpen ? '▴' : '▾'}`,
    ),
    h(
      'button',
      {
        key: 'zoom-out',
        type: 'button',
        'data-rd-zoom': 'out',
        onClick: () => onApplyZoom(nextZoomPreset(getZoom(), -1)),
        title: '缩小（Ctrl+-）',
        style: {
          padding: '3px 10px',
          borderRadius: 6,
          border: `1px solid ${colors.border}`,
          background: 'transparent',
          color: colors.fg,
          cursor: 'pointer',
        },
      },
      '−',
    ),
    h(
      'span',
      {
        key: 'zoom-label',
        'data-rd-zoom-label': '1',
        title: '缩放比例（相对适配宽度）；Ctrl+滚轮或拖动右侧滑块可连续缩放',
        style: { fontSize: 12, color: colors.muted, minWidth: 44, textAlign: 'center' },
      },
      `${zoomLabel}%`,
    ),
    h(
      'button',
      {
        key: 'zoom-in',
        type: 'button',
        'data-rd-zoom': 'in',
        onClick: () => onApplyZoom(nextZoomPreset(getZoom(), 1)),
        title: '放大（Ctrl++）',
        style: {
          padding: '3px 10px',
          borderRadius: 6,
          border: `1px solid ${colors.border}`,
          background: 'transparent',
          color: colors.fg,
          cursor: 'pointer',
        },
      },
      '+',
    ),
    h(
      'button',
      {
        key: 'zoom-fit',
        type: 'button',
        'data-rd-zoom': 'fit',
        onClick: () => onApplyZoom(1),
        title: '适配宽度并居中（Ctrl+0）',
        style: {
          padding: '3px 10px',
          borderRadius: 6,
          border: `1px solid ${colors.border}`,
          background: 'transparent',
          color: colors.muted,
          cursor: 'pointer',
          fontSize: 12,
        },
      },
      '适配',
    ),
    h('input', {
      key: 'zoom-slider',
      type: 'range',
      'data-rd-zoom-slider': '1',
      min: Math.round(MIN_ZOOM * 100),
      max: Math.round(MAX_ZOOM * 100),
      step: 1,
      value: zoomLabel,
      'aria-label': '缩放比例（拖动调整）',
      title: '拖动滑块缩放（50%–300%）',
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        onScheduleZoom(Number(event.target.value) / 100)
      },
      style: {
        width: 92,
        margin: 0,
        cursor: 'pointer',
        accentColor: colors.accent,
      },
    }),
  ]
}

export type InlineReadingSide = 'source' | 'zh'
export type InlineReadingPlacement = 'sticky' | 'inline'

export interface InlineReadingSwitchProps {
  /** Only narrow single-page bilingual reading shows the switch. */
  visible: boolean
  placement: InlineReadingPlacement
  activeSide: InlineReadingSide
  colors: ReaderToolbarColors
  onChooseSide: (side: InlineReadingSide) => void
}

/**
 * R03: in narrow bilingual reading only one page is shown at a time. The
 * switch sits in the sticky reader chrome during normal reading, and in the
 * sticky inline toolbar during focus reading (where that chrome is hidden).
 */
export function inlineReadingSwitch(props: InlineReadingSwitchProps): React.ReactElement | null {
  const { visible, colors, placement, activeSide, onChooseSide } = props
  if (!visible) return null
  const item = (side: InlineReadingSide, label: string): React.ReactElement => {
    const active = activeSide === side
    return h(
      'button',
      {
        key: side,
        type: 'button',
        'data-rd-inline-view': side,
        'data-rd-inline-view-placement': placement,
        'aria-pressed': active,
        onClick: () => onChooseSide(side),
        style: {
          border: 'none',
          borderRadius: 4,
          padding: '3px 9px',
          background: active ? colors.accent : 'transparent',
          color: active ? '#fff' : colors.fg,
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: active ? 600 : 400,
          whiteSpace: 'nowrap',
        },
      },
      label,
    )
  }
  return h(
    'div',
    {
      role: 'group',
      'aria-label': '对照显示内容',
      'data-rd-inline-view-switch': placement,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 2,
        borderRadius: 6,
        border: `1px solid ${colors.border}`,
        background: '#fff',
        flexShrink: 0,
      },
    },
    item('source', '原文'),
    item('zh', '中文'),
  )
}
