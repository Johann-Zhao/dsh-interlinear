import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ReaderTopbar, type ReaderTopbarProps } from '../../src/client/reader-topbar.js'

const h = React.createElement

function makeProps(overrides: Partial<ReaderTopbarProps> = {}): ReaderTopbarProps {
  return {
    inFocus: false,
    focusReading: false,
    colors: {
      fg: '#111',
      muted: '#666',
      border: '#ddd',
      surface: '#f4f4f4',
      accent: '#06f',
    },
    readerPaneWidth: 1280,
    title: 'Sample Paper',
    pageCount: 8,
    currentPage: 3,
    topbarRef: React.createRef<HTMLDivElement>(),
    zoomControls: h('span', { 'data-test-zoom': '1' }, 'ZOOM'),
    inlineMode: false,
    narrowInline: false,
    inlineReadingSide: 'zh',
    onChooseInlineReadingSide: vi.fn(),
    chatOpen: false,
    readerMenuOpen: false,
    menuRef: React.createRef<HTMLDivElement>(),
    menuTriggerRef: React.createRef<HTMLButtonElement>(),
    menuPlacement: { left: 40, top: 72 },
    toolsOpen: false,
    inlineToolbar: null,
    onBack: vi.fn(),
    onToggleFocus: vi.fn(),
    onToggleInlineMode: vi.fn(),
    onToggleChat: vi.fn(),
    onToggleReaderMenu: vi.fn(),
    onToggleToolsMenu: vi.fn(),
    onPreviewNote: vi.fn(),
    ...overrides,
  }
}

type ElementLike = { type?: unknown; props?: Record<string, unknown>; children?: unknown }

function collectButtons(node: unknown, found: ElementLike[] = []): ElementLike[] {
  if (Array.isArray(node)) {
    for (const child of node) collectButtons(child, found)
    return found
  }
  if (node === null || typeof node !== 'object') return found
  const element = node as ElementLike
  if (element.type === 'button') found.push(element)
  const props = element.props
  if (props !== undefined) collectButtons(props.children, found)
  return found
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object') return ''
  return textOf((node as ElementLike).props?.children)
}

describe('R9 extracted ReaderTopbar', () => {
  it('renders the normal sticky reader bar with every primary control and inline slot', () => {
    const html = renderToStaticMarkup(
      h(ReaderTopbar, {
        ...makeProps({
          inlineMode: true,
          inlineToolbar: h('span', { 'data-test-inline': '1' }, 'INLINE'),
        }),
      }),
    )
    expect(html).toContain('data-rd-reader-topbar="reader"')
    expect(html).toContain('data-rd-reader-back="1"')
    expect(html).toContain('阅读：Sample Paper')
    expect(html).toContain('data-test-zoom="1"')
    expect(html).toContain('专注阅读')
    expect(html).toContain('退出对照')
    expect(html).toContain('问 AI')
    expect(html).toContain('笔记与摘要 ▾')
    expect(html).toContain('data-rd-sticky-inline="1"')
    expect(html).toContain('data-test-inline="1"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('退出专注阅读')
    expect(html).not.toContain('role="menu"')
  })

  it('renders focus chrome with exit/AI/inline only and keeps the menu fixed below the bar', () => {
    const focus = renderToStaticMarkup(
      h(ReaderTopbar, {
        ...makeProps({ inFocus: true, focusReading: true, inlineMode: true }),
      }),
    )
    expect(focus).toContain('data-rd-reader-topbar="focus"')
    expect(focus).toContain('退出专注阅读')
    expect(focus).toContain('退出对照')
    expect(focus).toContain('问 AI')
    expect(focus).toContain('data-rd-sticky-inline="focus"')
    expect(focus).not.toContain('data-rd-reader-back')
    expect(focus).not.toContain('data-test-zoom')
    expect(focus).not.toContain('笔记与摘要')
    expect(focus).not.toContain('>专注阅读<')

    const menu = renderToStaticMarkup(
      h(ReaderTopbar, {
        ...makeProps({ readerMenuOpen: true, toolsOpen: true }),
      }),
    )
    expect(menu).toContain('role="menu"')
    expect(menu).toContain('aria-label="笔记与摘要"')
    expect(menu).toContain('position:fixed')
    expect(menu).toContain('left:40px')
    expect(menu).toContain('top:72px')
    expect(menu).toContain('收起笔记与摘要')
    expect(menu).toContain('预览笔记（只读 Markdown）')
    expect(menu).toContain('aria-expanded="true"')
  })

  it('routes every topbar/menu action through its callback prop', () => {
    const props = makeProps({ readerMenuOpen: true, inlineMode: false })
    const tree = ReaderTopbar(props) as unknown
    const buttons = collectButtons(tree)
    const byText = (label: string): ElementLike => {
      const button = buttons.find((item) => textOf(item.props?.children).includes(label))
      if (button === undefined) throw new Error(`button not found: ${label}`)
      return button
    }
    const click = (label: string): void => {
      ;(byText(label).props?.onClick as (() => void) | undefined)?.()
    }
    click('← 论文库')
    expect(props.onBack).toHaveBeenCalledTimes(1)
    click('专注阅读')
    expect(props.onToggleFocus).toHaveBeenLastCalledWith(true)
    click('中英对照')
    expect(props.onToggleInlineMode).toHaveBeenCalledTimes(1)
    click('问 AI')
    expect(props.onToggleChat).toHaveBeenCalledTimes(1)
    click('笔记与摘要')
    expect(props.onToggleReaderMenu).toHaveBeenCalledTimes(1)
    click('展开笔记与摘要')
    expect(props.onToggleToolsMenu).toHaveBeenCalledTimes(1)
    click('预览笔记')
    expect(props.onPreviewNote).toHaveBeenCalledTimes(1)

    const focusProps = makeProps({ inFocus: true, focusReading: true })
    const focusButtons = collectButtons(ReaderTopbar(focusProps) as unknown)
    const exit = focusButtons.find((item) => textOf(item.props?.children).includes('退出专注阅读'))
    ;(exit?.props?.onClick as (() => void) | undefined)?.()
    expect(focusProps.onToggleFocus).toHaveBeenLastCalledWith(false)
  })
})
