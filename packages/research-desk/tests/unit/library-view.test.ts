import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTHOR_PREVIEW_COUNT,
  countVisibleLibraryItems,
  formatAuthorList,
  formatSummaryState,
  formatVaultSource,
  LibraryView,
  type LibraryViewProps,
} from '../../src/client/library-view'
import type { LibraryItem, VaultInfo, VaultSource } from '../../src/shared/vault'

interface FakeElement {
  type: unknown
  props: Record<string, unknown>
  children: unknown[]
}

type SetState<T> = (next: T | ((previous: T) => T)) => void

// A tiny stateful React stand-in. react-dom is not a dependency of this
// package, and these tests only need the returned element tree plus enough
// useState behaviour to exercise the author expand/collapse toggle.
const mockReact = vi.hoisted(() => {
  const slots: unknown[] = []
  let cursor = 0

  const createElement = (
    type: unknown,
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): FakeElement => ({
    type,
    props: props ?? {},
    children: children
      .flat(Number.POSITIVE_INFINITY)
      .filter((child) => child !== null && child !== undefined && typeof child !== 'boolean'),
  })

  const useState = <T>(initial: T): [T, SetState<T>] => {
    const index = cursor
    cursor += 1
    if (index >= slots.length) slots.push(initial)
    const setState: SetState<T> = (next) => {
      const previous = slots[index] as T
      slots[index] = typeof next === 'function' ? (next as (value: T) => T)(previous) : next
    }
    return [slots[index] as T, setState]
  }

  return {
    createElement,
    useState,
    resetRender: () => {
      cursor = 0
    },
    resetState: () => {
      cursor = 0
      slots.length = 0
    },
  }
})

vi.mock('react', () => ({
  createElement: mockReact.createElement,
  useState: mockReact.useState,
}))

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`)
  return value
}

function childElements(element: FakeElement): FakeElement[] {
  return element.children.filter(
    (child): child is FakeElement => typeof child === 'object' && child !== null && 'type' in child,
  )
}

function elementsOf(node: unknown): FakeElement[] {
  if (Array.isArray(node)) return node.flatMap((entry) => elementsOf(entry))
  if (node === null || typeof node !== 'object') return []
  const element = node as FakeElement
  return [element, ...element.children.flatMap((child) => elementsOf(child))]
}

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map((entry) => textOf(entry)).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node === null || typeof node !== 'object') return ''
  return textOf((node as FakeElement).children)
}

function byTag(root: FakeElement, tag: string): FakeElement[] {
  return elementsOf(root).filter((element) => element.type === tag)
}

function buttonByText(root: FakeElement, label: string): FakeElement | undefined {
  return elementsOf(root).find((element) => element.type === 'button' && textOf(element) === label)
}

function makeItem(
  overrides: Partial<LibraryItem> & Pick<LibraryItem, 'id' | 'title'>,
): LibraryItem {
  return {
    authors: [],
    tags: [],
    status: '待读',
    summary: 'none',
    file: `/vault/papers/${overrides.id}/${overrides.id}.md`,
    highlightCount: 0,
    hasSummary: false,
    ...overrides,
  }
}

function makeProps(overrides: Partial<LibraryViewProps> = {}): LibraryViewProps {
  return {
    items: [],
    counts: { all: 0, pending: 0, reading: 0, read: 0, withSummary: 0, withHighlights: 0 },
    collection: 'all',
    onCollection: vi.fn(),
    search: '',
    onSearchChange: vi.fn(),
    onSearchSubmit: vi.fn(),
    sort: 'added',
    onSort: vi.fn(),
    order: 'desc',
    onToggleOrder: vi.fn(),
    onTag: vi.fn(),
    onSelect: vi.fn(),
    onOpen: vi.fn(),
    dragging: false,
    onDragOver: vi.fn(),
    onDragLeave: vi.fn(),
    onDropFiles: vi.fn(),
    onPickFile: vi.fn(),
    fileInputRef: { current: null },
    onFilesPicked: vi.fn(),
    importProgress: '',
    libraryStatus: '',
    onRefresh: vi.fn(),
    pdfPath: '',
    onPdfPathChange: vi.fn(),
    onImportPath: vi.fn(),
    onImportFolder: vi.fn(),
    vaultStatus: '',
    onOpenObsidian: vi.fn(),
    ...overrides,
  }
}

function vaultInfo(source: VaultSource, paperCount = 9): VaultInfo {
  return {
    vaultRoot: 'C:/vault',
    researchRoot: 'C:/vault/Research',
    source,
    candidates: [],
    papers: Array.from({ length: paperCount }, (_, index) => ({
      id: `paper-${index}`,
      title: `Paper ${index}`,
      authors: [],
      tags: [],
      status: '待读' as const,
      summary: 'none' as const,
      file: `C:/vault/papers/paper-${index}/paper-${index}.md`,
    })),
  }
}

function renderLibrary(props: LibraryViewProps): FakeElement {
  mockReact.resetRender()
  return LibraryView(props) as unknown as FakeElement
}

function rightDetail(root: FakeElement): FakeElement {
  const asides = byTag(root, 'aside')
  expect(asides).toHaveLength(2)
  const detail = childElements(must(asides[1], 'right detail aside'))[0]
  return must(detail, 'selected detail body')
}

function tableFooter(root: FakeElement): FakeElement {
  const footer = elementsOf(root).find(
    (element) =>
      element.type === 'div' &&
      childElements(element).length > 0 &&
      childElements(element).every((child) => child.type === 'span') &&
      childElements(element).some((child) => /^共 \d+ 篇$/.test(textOf(child))),
  )
  return must(footer, 'table footer')
}

beforeEach(() => {
  mockReact.resetState()
})

describe('library footer scope helpers', () => {
  it('counts summary/highlight only in the supplied (filtered) rows', () => {
    const robotRows = [
      { hasSummary: false, highlightCount: 2 },
      { hasSummary: false, highlightCount: 0 },
      { hasSummary: false, highlightCount: 1 },
    ]
    expect(countVisibleLibraryItems(robotRows)).toEqual({
      total: 3,
      withSummary: 0,
      withHighlights: 2,
    })
  })

  it('handles an empty result and ignores zero-highlight rows', () => {
    expect(countVisibleLibraryItems([])).toEqual({ total: 0, withSummary: 0, withHighlights: 0 })
    expect(
      countVisibleLibraryItems([
        { hasSummary: true, highlightCount: 0 },
        { hasSummary: true, highlightCount: 1 },
      ]),
    ).toEqual({ total: 2, withSummary: 2, withHighlights: 1 })
  })
})

describe('library user-facing labels', () => {
  it('maps raw summary states to plain Chinese', () => {
    expect(formatSummaryState('none')).toBe('还没有摘要')
    expect(formatSummaryState('ai')).toBe('AI 草稿')
    expect(formatSummaryState('edited')).toBe('你已修改')
    expect(formatSummaryState('ai', false)).toBe('还没有摘要')
    expect(formatSummaryState(undefined)).toBe('还没有摘要')
  })

  it('maps every technical vault source to plain Chinese', () => {
    expect(formatVaultSource('config')).toBe('已从配置找到 Obsidian 库')
    expect(formatVaultSource('setting')).toBe('已从设置找到 Obsidian 库')
    expect(formatVaultSource('obsidian-open')).toBe('已连接 Obsidian 库')
    expect(formatVaultSource('obsidian-first')).toBe('已发现 Obsidian 库')
    expect(formatVaultSource('fallback')).toBe('本地归档库（未连接 Obsidian）')
  })

  it('collapses long author lists to the first three names and expands to all', () => {
    expect(AUTHOR_PREVIEW_COUNT).toBe(3)
    const authors = Array.from({ length: 24 }, (_, index) => `Author ${index + 1}`)
    expect(formatAuthorList(authors)).toBe('Author 1, Author 2, Author 3')
    expect(formatAuthorList(authors, true)).toBe(authors.join(', '))
    expect(formatAuthorList(['Solo'])).toBe('Solo')
    expect(formatAuthorList([])).toBe('')
  })
})

describe('LibraryView', () => {
  it('computes footer summary/highlight counts from shown rows, not global counts', () => {
    const rows = [
      makeItem({ id: 'robot-1', title: 'Fast-RUA', highlightCount: 2 }),
      makeItem({ id: 'robot-2', title: 'Towards Agentic Robots' }),
      makeItem({
        id: 'robot-3',
        title: 'Cognitive Empowerment for Human-robots',
        highlightCount: 1,
      }),
    ]
    const root = renderLibrary(
      makeProps({
        items: rows,
        search: 'robot',
        counts: { all: 9, pending: 8, reading: 1, read: 0, withSummary: 2, withHighlights: 5 },
      }),
    )

    const footer = tableFooter(root)
    expect(childElements(footer).map((child) => textOf(child))).toEqual([
      '共 3 篇',
      '有摘要 0',
      '有高亮 2',
    ])
    const wholeText = textOf(root)
    expect(wholeText).not.toContain('有摘要 2')
    expect(wholeText).not.toContain('有高亮 5')
    // Left navigation still exposes global smart-collection totals.
    const leftAside = must(byTag(root, 'aside')[0], 'left aside')
    expect(textOf(leftAside)).toContain('全部文献9')
    expect(textOf(leftAside)).toContain('有摘要2')
    expect(textOf(leftAside)).toContain('有高亮5')
  })

  it('puts open actions under the title, collapses 24 authors and hides the path by default', () => {
    const authors = Array.from({ length: 24 }, (_, index) => `Author ${index + 1}`)
    const gap = makeItem({
      id: 'gap',
      title: '虚实共生驱动的锻造压力机健康管理研究与应用',
      authors,
      year: 2024,
      tags: ['phm', 'digital-twin'],
      status: '待读',
      summary: 'none',
      hasSummary: false,
      file: 'C:\\vault\\Research\\Papers\\gap\\gap.md',
      highlightCount: 3,
      lastPage: 4,
      pageCount: 13,
    })
    const props = makeProps({ items: [gap], selectedId: 'gap' })
    const root = renderLibrary(props)
    const detail = rightDetail(root)
    const blocks = childElements(detail)

    // Title first, primary/secondary actions immediately after it.
    expect(textOf(must(blocks[0], 'title block'))).toBe(gap.title)
    const actions = must(blocks[1], 'actions block')
    expect(actions.type).toBe('div')
    const actionButtons = childElements(actions)
    expect(actionButtons.map((button) => textOf(button))).toEqual(['打开阅读', '在 Obsidian 打开'])
    const primaryStyle = actionButtons[0]?.props.style as Record<string, unknown>
    expect(primaryStyle.background).toBe('#1f2328')
    expect(primaryStyle.color).toBe('#fff')
    const secondaryStyle = actionButtons[1]?.props.style as Record<string, unknown>
    expect(secondaryStyle.background).toBe('transparent')
    expect(String(secondaryStyle.border)).toContain('1px solid')

    // Authors: first three names + expand toggle, never the remaining names.
    const authorBlock = must(blocks[2], 'authors block')
    const collapsedAuthors = textOf(authorBlock)
    expect(collapsedAuthors).toContain('作者：Author 1, Author 2, Author 3')
    expect(collapsedAuthors).toContain('等 24 位 · 展开全部')
    expect(collapsedAuthors).not.toContain('Author 4')
    const expandButton = must(
      buttonByText(authorBlock, '等 24 位 · 展开全部'),
      'expand authors button',
    )
    expect(expandButton.props['aria-expanded']).toBe(false)

    // Human-readable metadata is kept; raw path is absent from the main detail text.
    const visibleText = textOf(blocks.filter((block) => block.type !== 'details'))
    expect(visibleText).toContain('年份：2024')
    expect(visibleText).toContain('标签：phm / digital-twin')
    expect(visibleText).toContain('状态：待读 · 还没有摘要')
    expect(visibleText).toContain('高亮 3 条 · 进度 4/13')
    expect(visibleText).not.toContain('摘要：none')
    expect(visibleText).not.toContain(gap.file)

    const fileDetails = must(
      blocks.find((block) => block.type === 'details'),
      'file location details',
    )
    expect(fileDetails.props.open).toBeUndefined()
    expect(textOf(must(childElements(fileDetails)[0], 'file summary'))).toBe('文件位置')
    expect(textOf(fileDetails)).toContain(gap.file)

    // No duplicate open buttons: each action exists exactly once in the detail pane.
    expect(byTag(detail, 'button').filter((button) => textOf(button) === '打开阅读')).toHaveLength(
      1,
    )
    expect(
      byTag(detail, 'button').filter((button) => textOf(button) === '在 Obsidian 打开'),
    ).toHaveLength(1)

    // Expanding shows all authors and a collapse toggle; collapsing hides them again.
    ;(expandButton.props.onClick as () => void)()
    const expandedRoot = renderLibrary(props)
    const expandedAuthors = must(
      childElements(rightDetail(expandedRoot))[2],
      'expanded authors block',
    )
    expect(textOf(expandedAuthors)).toContain(`作者：${authors.join(', ')}`)
    expect(textOf(expandedAuthors)).toContain('收起作者')
    expect(textOf(expandedAuthors)).not.toContain('展开全部')
    const collapseButton = must(
      buttonByText(expandedAuthors, '收起作者'),
      'collapse authors button',
    )
    expect(collapseButton.props['aria-expanded']).toBe(true)

    ;(collapseButton.props.onClick as () => void)()
    const collapsedRoot = renderLibrary(props)
    const recollapsedAuthors = must(
      childElements(rightDetail(collapsedRoot))[2],
      'recollapsed authors block',
    )
    expect(textOf(recollapsedAuthors)).toContain('作者：Author 1, Author 2, Author 3')
    expect(textOf(recollapsedAuthors)).toContain('等 24 位 · 展开全部')
    expect(textOf(recollapsedAuthors)).not.toContain('Author 4')
  })

  it('renders AI drafts and hand-edited summaries in user language', () => {
    const aiDraft = makeItem({
      id: 'ai-draft',
      title: 'AI Drafted Paper',
      authors: ['Ada', 'Grace', 'Alan', 'Edsger'],
      summary: 'ai',
      hasSummary: true,
    })
    const root = renderLibrary(makeProps({ items: [aiDraft], selectedId: 'ai-draft' }))
    const detail = rightDetail(root)
    expect(textOf(detail)).toContain('状态：待读 · AI 草稿')
    expect(textOf(detail)).not.toContain('摘要：ai')
    // Four authors still get the collapsed preview and toggle.
    expect(textOf(detail)).toContain('作者：Ada, Grace, Alan')
    expect(textOf(detail)).toContain('等 4 位 · 展开全部')
    expect(textOf(detail)).not.toContain('Edsger')
  })

  it('maps the vault source label to Chinese and keeps vaultStatus', () => {
    const root = renderLibrary(
      makeProps({ vault: vaultInfo('obsidian-open', 9), vaultStatus: '已监听库变化' }),
    )
    const leftAside = must(byTag(root, 'aside')[0], 'left aside')
    const leftText = textOf(leftAside)
    expect(leftText).toContain('已连接 Obsidian 库 · 9 篇')
    expect(leftText).not.toContain('obsidian-open')
    expect(leftText).toContain('已监听库变化')
  })

  it('keeps import capabilities behind compact disclosures and removes duplicate hints', () => {
    const onRefresh = vi.fn()
    const onImportPath = vi.fn()
    const onImportFolder = vi.fn()
    const onPickFile = vi.fn()
    const root = renderLibrary(makeProps({ onRefresh, onImportPath, onImportFolder, onPickFile }))
    const sectionChildren = childElements(root)
    const toolbar = must(sectionChildren[0], 'toolbar')
    const toolbarButtons = childElements(toolbar).filter((child) => child.type === 'button')
    const toolbarLabels = toolbarButtons.map((button) => textOf(button))
    expect(toolbarLabels).toContain('导入 PDF')
    expect(toolbarLabels).not.toContain('刷新')
    expect(toolbarLabels).not.toContain('按路径导入')
    expect(toolbarLabels).not.toContain('导入文件夹')

    const primaryImport = must(buttonByText(toolbar, '导入 PDF'), 'primary import button')
    ;(primaryImport.props.onClick as () => void)()
    expect(onPickFile).toHaveBeenCalledTimes(1)

    const toolbarDetails = childElements(toolbar).filter((child) => child.type === 'details')
    expect(toolbarDetails).toHaveLength(1)
    const moreDetails = must(toolbarDetails[0], 'more details')
    expect(moreDetails.props.open).toBeUndefined()
    expect(textOf(must(childElements(moreDetails)[0], 'more summary'))).toBe('更多')
    const refreshButton = must(buttonByText(moreDetails, '刷新'), 'refresh button')
    ;(refreshButton.props.onClick as () => void)()
    expect(onRefresh).toHaveBeenCalledTimes(1)

    const topLevelDetails = sectionChildren.filter((child) => child.type === 'details')
    expect(topLevelDetails).toHaveLength(1)
    const pathDetails = must(topLevelDetails[0], 'path import details')
    expect(pathDetails.props.open).toBeUndefined()
    expect(textOf(must(childElements(pathDetails)[0], 'path summary'))).toBe('按路径 / 文件夹导入')
    const pathInput = must(byTag(pathDetails, 'input')[0], 'path input')
    expect(pathInput.props.placeholder).toBe('粘贴 PDF 或文件夹路径')
    expect(pathInput.props.value).toBe('')
    const importByPath = must(buttonByText(pathDetails, '按路径导入'), 'import-by-path button')
    ;(importByPath.props.onClick as () => void)()
    expect(onImportPath).toHaveBeenCalledTimes(1)
    const importFolder = must(buttonByText(pathDetails, '导入文件夹'), 'import-folder button')
    ;(importFolder.props.onClick as () => void)()
    expect(onImportFolder).toHaveBeenCalledTimes(1)

    const allText = textOf(root)
    expect(allText).not.toContain('路径兜底')
    expect(allText).not.toContain('也可以直接把 PDF 拖进这里')
  })
})
