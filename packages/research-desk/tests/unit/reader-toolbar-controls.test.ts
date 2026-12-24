import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import {
  type InlineReadingPlacement,
  type InlineReadingSide,
  type InlineReadingSwitchProps,
  inlineReadingSwitch,
  type ReaderToolbarColors,
  type ReaderZoomControlsProps,
  readerZoomControls,
} from '../../src/client/reader-toolbar-controls'

const colors: ReaderToolbarColors = {
  fg: 'var(--fg)',
  muted: 'var(--muted)',
  border: 'var(--border)',
  surface: 'var(--surface)',
  accent: 'var(--accent)',
}

function zoomProps(overrides: Partial<ReaderZoomControlsProps> = {}): ReaderZoomControlsProps {
  return {
    colors,
    currentPage: 3,
    pageCount: 12,
    thumbsOpen: false,
    zoomLabel: 100,
    getZoom: () => 1,
    onToggleThumbs: vi.fn(),
    onApplyZoom: vi.fn(),
    onScheduleZoom: vi.fn(),
    ...overrides,
  }
}

function switchProps(overrides: Partial<InlineReadingSwitchProps> = {}): InlineReadingSwitchProps {
  return {
    visible: true,
    placement: 'sticky',
    activeSide: 'zh',
    colors,
    onChooseSide: vi.fn(),
    ...overrides,
  }
}

function elementAt(elements: ReactElement[], index: number): ReactElement {
  const element = elements[index]
  if (element === undefined) throw new Error(`missing element at index ${index}`)
  return element
}

describe('reader zoom controls', () => {
  it('keeps the original control order, labels, attributes and styles', () => {
    const controls = readerZoomControls(
      zoomProps({ currentPage: 3, pageCount: 12, zoomLabel: 125, thumbsOpen: false }),
    )
    expect(controls.map((control) => [control.type, control.key])).toEqual([
      ['button', 'page'],
      ['button', 'zoom-out'],
      ['span', 'zoom-label'],
      ['button', 'zoom-in'],
      ['button', 'zoom-fit'],
      ['input', 'zoom-slider'],
    ])
    const border = `1px solid ${colors.border}`
    const page = elementAt(controls, 0)
    expect(page.props).toMatchObject({
      type: 'button',
      'data-rd-page-jump': '1',
      title: '打开页面缩略图列表',
      style: {
        padding: '3px 10px',
        borderRadius: 6,
        border,
        background: 'transparent',
        color: colors.fg,
        cursor: 'pointer',
        fontSize: 12,
        whiteSpace: 'nowrap',
      },
    })
    expect(page.props.children).toBe('第 3 / 12 页 ▾')

    const zoomOut = elementAt(controls, 1)
    expect(zoomOut.props).toMatchObject({
      type: 'button',
      'data-rd-zoom': 'out',
      title: '缩小（Ctrl+-）',
      style: {
        padding: '3px 10px',
        borderRadius: 6,
        border,
        background: 'transparent',
        color: colors.fg,
        cursor: 'pointer',
      },
    })
    expect(zoomOut.props.children).toBe('−')

    const label = elementAt(controls, 2)
    expect(label.props).toMatchObject({
      'data-rd-zoom-label': '1',
      title: '缩放比例（相对适配宽度）；Ctrl+滚轮或拖动右侧滑块可连续缩放',
      style: { fontSize: 12, color: colors.muted, minWidth: 44, textAlign: 'center' },
    })
    expect(label.props.children).toBe('125%')

    const zoomIn = elementAt(controls, 3)
    expect(zoomIn.props).toMatchObject({
      type: 'button',
      'data-rd-zoom': 'in',
      title: '放大（Ctrl++）',
      style: {
        padding: '3px 10px',
        borderRadius: 6,
        border,
        background: 'transparent',
        color: colors.fg,
        cursor: 'pointer',
      },
    })
    expect(zoomIn.props.children).toBe('+')

    const fit = elementAt(controls, 4)
    expect(fit.props).toMatchObject({
      type: 'button',
      'data-rd-zoom': 'fit',
      title: '适配宽度并居中（Ctrl+0）',
      style: {
        padding: '3px 10px',
        borderRadius: 6,
        border,
        background: 'transparent',
        color: colors.muted,
        cursor: 'pointer',
        fontSize: 12,
      },
    })
    expect(fit.props.children).toBe('适配')

    const slider = elementAt(controls, 5)
    expect(slider.props).toMatchObject({
      type: 'range',
      'data-rd-zoom-slider': '1',
      min: 50,
      max: 300,
      step: 1,
      value: 125,
      'aria-label': '缩放比例（拖动调整）',
      title: '拖动滑块缩放（50%–300%）',
      style: { width: 92, margin: 0, cursor: 'pointer', accentColor: colors.accent },
    })
  })

  it('marks the thumbnail toggle as raised while the page list is open', () => {
    const closed = elementAt(readerZoomControls(zoomProps({ thumbsOpen: false })), 0)
    expect(closed.props.children).toBe('第 3 / 12 页 ▾')
    expect(closed.props.style.background).toBe('transparent')

    const open = elementAt(
      readerZoomControls(zoomProps({ thumbsOpen: true, currentPage: 1, pageCount: 4 })),
      0,
    )
    expect(open.props.children).toBe('第 1 / 4 页 ▴')
    expect(open.props.style.background).toBe(colors.surface)
  })

  it('reads the live zoom multiplier on every press and forwards zoom requests', () => {
    const onToggleThumbs = vi.fn()
    const onApplyZoom = vi.fn()
    const onScheduleZoom = vi.fn()
    let currentZoom = 1
    const controls = readerZoomControls(
      zoomProps({
        getZoom: () => currentZoom,
        onToggleThumbs,
        onApplyZoom,
        onScheduleZoom,
      }),
    )
    elementAt(controls, 0).props.onClick()
    expect(onToggleThumbs).toHaveBeenCalledTimes(1)

    elementAt(controls, 1).props.onClick()
    expect(onApplyZoom).toHaveBeenLastCalledWith(0.75)
    currentZoom = 1.5
    elementAt(controls, 1).props.onClick()
    expect(onApplyZoom).toHaveBeenLastCalledWith(1.25)
    elementAt(controls, 3).props.onClick()
    expect(onApplyZoom).toHaveBeenLastCalledWith(1.75)
    elementAt(controls, 4).props.onClick()
    expect(onApplyZoom).toHaveBeenLastCalledWith(1)

    elementAt(controls, 5).props.onChange({ target: { value: '175' } })
    expect(onScheduleZoom).toHaveBeenCalledWith(1.75)
  })
})

describe('inline reading switch', () => {
  it('is absent unless narrow single-page bilingual reading is active', () => {
    expect(inlineReadingSwitch(switchProps({ visible: false, placement: 'sticky' }))).toBeNull()
    expect(inlineReadingSwitch(switchProps({ visible: false, placement: 'inline' }))).toBeNull()
  })

  it.each<InlineReadingPlacement>(['sticky', 'inline'])(
    'renders 原文/中文 in the %s placement and reports the pressed side',
    (placement) => {
      const onChooseSide = vi.fn()
      const group = inlineReadingSwitch(switchProps({ placement, activeSide: 'zh', onChooseSide }))
      if (group === null) throw new Error('expected the inline reading switch')
      expect(group.type).toBe('div')
      expect(group.props).toMatchObject({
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
      })
      const children: ReactElement[] = group.props.children
      expect(children.map((child) => [child.type, child.key])).toEqual([
        ['button', 'source'],
        ['button', 'zh'],
      ])

      const source = elementAt(children, 0)
      expect(source.props).toMatchObject({
        type: 'button',
        'data-rd-inline-view': 'source',
        'data-rd-inline-view-placement': placement,
        'aria-pressed': false,
        style: {
          border: 'none',
          borderRadius: 4,
          padding: '3px 9px',
          background: 'transparent',
          color: colors.fg,
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 400,
          whiteSpace: 'nowrap',
        },
      })
      expect(source.props.children).toBe('原文')

      const zh = elementAt(children, 1)
      expect(zh.props).toMatchObject({
        type: 'button',
        'data-rd-inline-view': 'zh',
        'data-rd-inline-view-placement': placement,
        'aria-pressed': true,
        style: {
          border: 'none',
          borderRadius: 4,
          padding: '3px 9px',
          background: colors.accent,
          color: '#fff',
          cursor: 'pointer',
          fontSize: 12,
          fontWeight: 600,
          whiteSpace: 'nowrap',
        },
      })
      expect(zh.props.children).toBe('中文')

      source.props.onClick()
      expect(onChooseSide).toHaveBeenLastCalledWith('source')
      zh.props.onClick()
      expect(onChooseSide).toHaveBeenLastCalledWith('zh')
    },
  )

  it('moves the pressed state to 原文 when the source side is active', () => {
    const activeSide: InlineReadingSide = 'source'
    const group = inlineReadingSwitch(switchProps({ activeSide, placement: 'sticky' }))
    if (group === null) throw new Error('expected the inline reading switch')
    const children: ReactElement[] = group.props.children
    const source = elementAt(children, 0)
    const zh = elementAt(children, 1)
    expect(source.props['aria-pressed']).toBe(true)
    expect(source.props.style).toMatchObject({
      background: colors.accent,
      color: '#fff',
      fontWeight: 600,
    })
    expect(zh.props['aria-pressed']).toBe(false)
    expect(zh.props.style).toMatchObject({
      background: 'transparent',
      color: colors.fg,
      fontWeight: 400,
    })
  })
})
