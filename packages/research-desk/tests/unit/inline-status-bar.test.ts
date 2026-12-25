import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { InlineToolbarModel } from '../../src/client/bilingual/toolbar-status'
import { type InlineStatusBarProps, inlineStatusBar } from '../../src/client/inline-status-bar'
import type { ReaderToolbarColors } from '../../src/client/reader-toolbar-controls'

const colors: ReaderToolbarColors = {
  fg: 'var(--fg)',
  muted: 'var(--muted)',
  border: 'var(--border)',
  surface: 'var(--surface)',
  accent: 'var(--accent)',
}

const STATUS_TITLE =
  '左页为原始 PDF；右页按原阅读顺序重排为可读中文，图、表和公式保留原页图形。点击「重译本页」会重新请求本页全部译文。'

const actionStyle = {
  padding: '3px 9px',
  borderRadius: 6,
  border: `1px solid ${colors.border}`,
  background: '#fff',
  color: '#24292f',
  cursor: 'pointer',
  fontSize: 12,
  whiteSpace: 'nowrap',
  flexShrink: 0,
}

const completeModel: InlineToolbarModel = {
  label: '右页已译 12/12 段 · 可读中文版式',
  tone: 'normal',
  busy: false,
  canStop: false,
  canRetry: false,
  canRedo: true,
}

const workingModel: InlineToolbarModel = {
  label: '正在翻译 2 段 · 已完成 8/12 段',
  tone: 'busy',
  busy: true,
  canStop: true,
  canRetry: true,
  retryLabel: '补译剩余 4 段',
  canRedo: true,
}

function barProps(overrides: Partial<InlineStatusBarProps> = {}): InlineStatusBarProps {
  return {
    inFocus: false,
    colors,
    currentPage: 3,
    model: workingModel,
    hasReferences: true,
    includeReferences: true,
    readingSwitch: { visible: true, activeSide: 'zh', onChooseSide: vi.fn() },
    onStop: vi.fn(),
    onToggleReferences: vi.fn(),
    onRetry: vi.fn(),
    onRedo: vi.fn(),
    ...overrides,
  }
}

function childrenOf(element: ReactElement): unknown[] {
  return element.props.children as unknown[]
}

function childAt(element: ReactElement, index: number): ReactElement | null {
  const child = childrenOf(element)[index]
  if (child === undefined) throw new Error(`missing child at index ${index}`)
  return child as ReactElement | null
}

function elementAt(element: ReactElement, index: number): ReactElement {
  const child = childAt(element, index)
  if (child === null) throw new Error(`expected an element at index ${index}`)
  return child
}

function childTypes(element: ReactElement): unknown[] {
  return childrenOf(element).map((child) => (child === null ? null : (child as ReactElement).type))
}

const readerRootStyle = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 10,
  flexWrap: 'nowrap',
  minHeight: 32,
  boxSizing: 'border-box',
  padding: '4px 8px',
  fontSize: 12,
  color: colors.muted,
}

/** R02: the status text stays on one line (ellipsis → title) so progress never changes bar height. */
const statusBaseStyle = {
  fontWeight: 600,
  minWidth: 0,
  flex: '0 1 auto',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

describe('inline translation status bar', () => {
  it('pins reader-mode node order, labels, attributes and styles', () => {
    const bar = inlineStatusBar(barProps())
    expect(bar.type).toBe('div')
    expect(bar.props['data-rd-inline-toolbar']).toBe('reader')
    expect(bar.props.style).toEqual(readerRootStyle)
    expect(childTypes(bar)).toEqual(['span', null, 'button', 'label', 'button', 'button'])

    const status = elementAt(bar, 0)
    expect(status.type).toBe('span')
    expect(status.props).toMatchObject({
      'data-rd-inline-status': 3,
      title: STATUS_TITLE,
      'aria-live': 'polite',
      'aria-busy': true,
    })
    expect(status.props.style).toEqual({
      color: '#1f4f99',
      fontWeight: 600,
      minWidth: 0,
      flex: '0 1 auto',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    })
    expect(status.props.children).toBe('正在翻译 2 段 · 已完成 8/12 段')

    // Outside focus reading the narrow-reading switch stays hidden even when narrow mode allows it.
    expect(childAt(bar, 1)).toBeNull()

    const stop = elementAt(bar, 2)
    expect(stop.type).toBe('button')
    expect(stop.props).toMatchObject({
      type: 'button',
      'data-rd-inline-stop': 3,
      title: '停止继续发送本页批次；已经通过的译文会保留',
    })
    expect(stop.props.style).toEqual(actionStyle)
    expect(stop.props.children).toBe('停止')

    const references = elementAt(bar, 3)
    expect(references.type).toBe('label')
    expect(references.props.style).toEqual({
      cursor: 'pointer',
      whiteSpace: 'nowrap',
      flexShrink: 0,
    })
    const referenceChildren = childrenOf(references)
    expect(referenceChildren).toHaveLength(2)
    const checkbox = referenceChildren[0] as ReactElement
    expect(checkbox.type).toBe('input')
    expect(checkbox.props).toMatchObject({ type: 'checkbox', checked: true })
    expect(checkbox.props.style).toEqual({ marginRight: 4 })
    expect(referenceChildren[1]).toBe('也翻译参考文献正文')

    const retry = elementAt(bar, 4)
    expect(retry.type).toBe('button')
    expect(retry.props).toMatchObject({
      type: 'button',
      'data-rd-inline-retry': 3,
      title: '只补译尚未完成的段落；已通过检查的译文不会重发',
    })
    expect(retry.props.style).toEqual(actionStyle)
    expect(retry.props.children).toBe('补译剩余 4 段')

    const redo = elementAt(bar, 5)
    expect(redo.type).toBe('button')
    expect(redo.props).toMatchObject({
      type: 'button',
      'data-rd-inline-redo': 3,
      title: '只重新翻译本页；其他页与缩放不会受影响',
    })
    expect(redo.props.style).toEqual(actionStyle)
    expect(redo.props.children).toBe('重译本页')
  })

  it('omits optional controls and hides the focus switch when narrow reading is inactive', () => {
    const emptyModel: InlineToolbarModel = {
      label: '本页没有可译正文（可能是扫描图片）',
      tone: 'muted',
      busy: false,
      canStop: false,
      canRetry: false,
      canRedo: false,
    }
    const readerBar = inlineStatusBar(
      barProps({ model: emptyModel, hasReferences: false, includeReferences: true }),
    )
    expect(childTypes(readerBar)).toEqual(['span', null, null, null, null, null])
    const status = elementAt(readerBar, 0)
    expect(status.props).toMatchObject({
      'data-rd-inline-status': 3,
      title: STATUS_TITLE,
      'aria-live': 'polite',
      style: { color: colors.muted, fontWeight: 600 },
    })
    expect(status.props['aria-busy']).toBeUndefined()
    expect(status.props.children).toBe('本页没有可译正文（可能是扫描图片）')

    const focusBar = inlineStatusBar(
      barProps({
        inFocus: true,
        model: emptyModel,
        hasReferences: false,
        includeReferences: true,
        readingSwitch: { visible: false, activeSide: 'zh', onChooseSide: vi.fn() },
      }),
    )
    expect(childTypes(focusBar)).toEqual(['span', null, null, null, null, null])
  })

  it('maps tone to status colour and derives aria-busy only from the model flag', () => {
    const cases: {
      tone: InlineToolbarModel['tone']
      busy: boolean
      color: string
      ariaBusy: true | undefined
    }[] = [
      { tone: 'normal', busy: false, color: '#1a7f37', ariaBusy: undefined },
      { tone: 'busy', busy: true, color: '#1f4f99', ariaBusy: true },
      // A queued or freshly refreshing page is on the busy tone but has no request in flight yet.
      { tone: 'busy', busy: false, color: '#1f4f99', ariaBusy: undefined },
      { tone: 'error', busy: false, color: '#b42318', ariaBusy: undefined },
      { tone: 'muted', busy: false, color: colors.muted, ariaBusy: undefined },
    ]
    for (const item of cases) {
      const bar = inlineStatusBar(
        barProps({ model: { ...completeModel, tone: item.tone, busy: item.busy } }),
      )
      const status = elementAt(bar, 0)
      expect(status.props.style).toEqual({ ...statusBaseStyle, color: item.color })
      expect(status.props['aria-busy']).toBe(item.ariaBusy)
    }
  })

  it('uses model.detail for the status and retry tooltips', () => {
    const failedModel: InlineToolbarModel = {
      label: '重译失败 · 已保留旧稿 12/12 段',
      tone: 'error',
      busy: false,
      canStop: false,
      canRetry: true,
      retryLabel: '重试重译',
      canRedo: false,
      detail: '模拟翻译服务暂不可用',
    }
    const bar = inlineStatusBar(
      barProps({ model: failedModel, currentPage: 7, hasReferences: false }),
    )
    const status = elementAt(bar, 0)
    expect(status.props).toMatchObject({
      'data-rd-inline-status': 7,
      title: '模拟翻译服务暂不可用',
      'aria-live': 'polite',
    })
    expect(status.props.style).toEqual({ ...statusBaseStyle, color: '#b42318' })
    expect(status.props['aria-busy']).toBeUndefined()
    expect(status.props.children).toBe('重译失败 · 已保留旧稿 12/12 段')

    expect(childAt(bar, 2)).toBeNull()
    expect(childAt(bar, 3)).toBeNull()
    const retry = elementAt(bar, 4)
    expect(retry.props).toMatchObject({
      'data-rd-inline-retry': 7,
      title: '模拟翻译服务暂不可用',
    })
    expect(retry.props.children).toBe('重试重译')
    expect(childAt(bar, 5)).toBeNull()
  })

  it('renders the focus bar as a non-sticky stable row for the sticky focus header', () => {
    const onChooseSide = vi.fn()
    const bar = inlineStatusBar(
      barProps({
        inFocus: true,
        currentPage: 5,
        model: completeModel,
        readingSwitch: { visible: true, activeSide: 'source', onChooseSide },
      }),
    )
    expect(bar.props['data-rd-inline-toolbar']).toBe('focus')
    expect(bar.props.style).toEqual({
      ...readerRootStyle,
      padding: '4px 12px 8px',
      background: 'var(--dsw-alias-bg-base, #fff)',
      borderBottom: `1px solid ${colors.border}`,
    })

    const group = elementAt(bar, 1)
    expect(group.type).toBe('div')
    expect(group.props).toMatchObject({
      role: 'group',
      'aria-label': '对照显示内容',
      'data-rd-inline-view-switch': 'inline',
    })
    expect(group.props.style).toEqual({
      display: 'inline-flex',
      alignItems: 'center',
      gap: 2,
      padding: 2,
      borderRadius: 6,
      border: `1px solid ${colors.border}`,
      background: '#fff',
      flexShrink: 0,
    })
    const source = elementAt(group, 0)
    const zh = elementAt(group, 1)
    expect([source.props['data-rd-inline-view'], zh.props['data-rd-inline-view']]).toEqual([
      'source',
      'zh',
    ])
    expect([
      source.props['data-rd-inline-view-placement'],
      zh.props['data-rd-inline-view-placement'],
    ]).toEqual(['inline', 'inline'])
    expect([source.props['aria-pressed'], zh.props['aria-pressed']]).toEqual([true, false])
    expect([source.props.children, zh.props.children]).toEqual(['原文', '中文'])
    source.props.onClick()
    zh.props.onClick()
    expect(onChooseSide.mock.calls).toEqual([['source'], ['zh']])
  })

  it('wires stop, references, retry and redo to their own callbacks', () => {
    const onStop = vi.fn()
    const onToggleReferences = vi.fn()
    const onRetry = vi.fn()
    const onRedo = vi.fn()
    const bar = inlineStatusBar(
      barProps({
        inFocus: true,
        currentPage: 9,
        includeReferences: false,
        onStop,
        onToggleReferences,
        onRetry,
        onRedo,
      }),
    )
    const stop = elementAt(bar, 2)
    const references = elementAt(bar, 3)
    const checkbox = elementAt(references, 0)
    const retry = elementAt(bar, 4)
    const redo = elementAt(bar, 5)
    expect(checkbox.props.checked).toBe(false)
    expect(stop.props.onClick).toBe(onStop)
    expect(checkbox.props.onChange).toBe(onToggleReferences)
    expect(retry.props.onClick).toBe(onRetry)
    expect(redo.props.onClick).toBe(onRedo)

    const changeEvent = { target: { checked: true } }
    stop.props.onClick({})
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onToggleReferences).not.toHaveBeenCalled()
    expect(onRetry).not.toHaveBeenCalled()
    expect(onRedo).not.toHaveBeenCalled()

    checkbox.props.onChange(changeEvent)
    expect(onToggleReferences).toHaveBeenCalledTimes(1)
    expect(onToggleReferences.mock.calls[0]?.[0]).toBe(changeEvent)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onRetry).not.toHaveBeenCalled()
    expect(onRedo).not.toHaveBeenCalled()

    retry.props.onClick({})
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onRedo).not.toHaveBeenCalled()

    redo.props.onClick({})
    expect(onRedo).toHaveBeenCalledTimes(1)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onToggleReferences).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('falls back to the default retry label and renders retry and redo independently', () => {
    const retryOnlyBar = inlineStatusBar(
      barProps({ model: { ...completeModel, canRetry: true, canRedo: false } }),
    )
    const defaultRetry = elementAt(retryOnlyBar, 4)
    expect(defaultRetry.props.title).toBe('只补译尚未完成的段落；已通过检查的译文不会重发')
    expect(defaultRetry.props.children).toBe('补译剩余未完成段落')
    expect(childAt(retryOnlyBar, 5)).toBeNull()

    const redoOnlyBar = inlineStatusBar(barProps({ model: completeModel }))
    expect(childAt(redoOnlyBar, 2)).toBeNull()
    expect(childAt(redoOnlyBar, 4)).toBeNull()
    const redo = elementAt(redoOnlyBar, 5)
    expect(redo.props.children).toBe('重译本页')
  })
})
