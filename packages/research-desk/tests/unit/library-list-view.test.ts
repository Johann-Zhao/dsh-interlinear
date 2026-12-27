import { type ComponentProps, createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { libraryListEmptyCopy, planLibraryFooter } from '../../src/client/library/layout.js'
import { ListEmpty, ListFooter, ListHeader, ListPane } from '../../src/client/library/list-view.js'
import { createDefaultQueryState, type LibraryQueryState } from '../../src/client/library/query.js'
import type {
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../src/shared/workspace.js'

type ElementLike = { type?: unknown; props?: Record<string, unknown>; ref?: unknown }

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object') return ''
  return textOf((node as ElementLike).props?.children)
}

function findAll(node: unknown, predicate: (element: ElementLike) => boolean): ElementLike[] {
  const found: ElementLike[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child)
      return
    }
    if (value === null || typeof value !== 'object') return
    const element = value as ElementLike
    if (predicate(element)) found.push(element)
    if (element.props?.children !== undefined) visit(element.props.children)
  }
  visit(node)
  return found
}

function paper(id = 'p1', title = 'Paper One'): WorkspaceDetail {
  return {
    id,
    title,
    authors: ['Ada'],
    aliases: [],
    tags: ['ml'],
    projects: [],
    status: '待读',
    lastPage: 1,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: `C:\\vault\\Research\\Papers\\${id}\\${id}.md`,
    noteRelativePath: `Research/Papers/${id}/${id}.md`,
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: { title },
  }
}

function result(overrides: Partial<WorkspacePageResult> = {}): WorkspacePageResult {
  return {
    items: [paper()],
    totalMatched: 123,
    totalAll: 150,
    facets: {
      status: { 待读: 100, 在读: 20, 已读: 30 },
      flags: { 'with-highlights': 10, 'with-summary': 20, 'needs-info': 5 },
      tags: [],
      projects: [],
    },
    nextCursor: 'offset:50',
    snapshotId: 'snap',
    issues: [],
    projects: [],
    vault: {
      root: 'C:\\vault',
      researchRoot: 'C:\\vault\\Research',
      source: 'config',
      checkedAt: '2026-12-27T00:00:00.000Z',
    },
    ...overrides,
  }
}

function query(overrides: Partial<LibraryQueryState> = {}): LibraryQueryState {
  return {
    ...createDefaultQueryState(),
    draftQ: '草稿',
    q: 'tensor',
    statuses: ['在读', '待读'],
    flags: ['with-summary'],
    tags: ['ml'],
    projects: ['Research/Projects/agents'],
    ...overrides,
  }
}

function headerProps(overrides: Partial<ComponentProps<typeof ListHeader>> = {}) {
  return {
    state: 'ready' as const,
    result: result(),
    query: query(),
    layout: { wide: true },
    drawerOpen: false,
    hasConnection: true,
    filterButtonRef: createRef<HTMLButtonElement>(),
    filterChips: createElement('span', { 'data-chips': 'yes' }, 'CHIPS'),
    onToggleDrawer: vi.fn(),
    onSortChange: vi.fn(),
    onToggleOrder: vi.fn(),
    ...overrides,
  }
}

function paneProps(overrides: Partial<ComponentProps<typeof ListPane>> = {}) {
  return {
    session: {
      result: result() as WorkspacePageResult | null,
      items: [paper() as WorkspacePaper],
      query: { ...query(), cursor: 'offset:50' },
      selection: { focusedId: 'p1', selectedIds: ['p1'], anchorId: 'p1' },
    },
    ui: {
      queryLoading: false,
      queryError: null as string | null,
      importBusy: false,
      loadingMore: false,
      narrowDetailOpen: false,
      drawerOpen: false,
      rowMenu: null as { paperId: string } | null,
      batchReport: null as readonly unknown[] | null,
    },
    layout: { compact: false, narrow: false, wide: true },
    hasConnection: true,
    scrollRef: createRef<HTMLDivElement>(),
    filterButtonRef: createRef<HTMLButtonElement>(),
    filterChips: createElement('span', { 'data-chips': 'yes' }, 'CHIPS'),
    onToggleDrawer: vi.fn(),
    onSortChange: vi.fn(),
    onToggleOrder: vi.fn(),
    onListScroll: vi.fn(),
    onLoadMore: vi.fn(),
    onRetryLoad: vi.fn(),
    onOpenImport: vi.fn(),
    onPickFiles: vi.fn(),
    onClearCriteria: vi.fn(),
    onRowClick: vi.fn(),
    onRowOpen: vi.fn(),
    onRowKeyDown: vi.fn(),
    onRowContextMenu: vi.fn(),
    onRowMenuButton: vi.fn(),
    renderInlineBatch: vi.fn(() => createElement('div', { 'data-inline': 'yes' }, 'INLINE_BATCH')),
    renderBatchReport: vi.fn(() => createElement('div', { 'data-report': 'yes' }, 'REPORT_SLOT')),
    ...overrides,
  }
}

describe('R12 ListHeader pure view', () => {
  it('renders counts, sort controls, filter button/chips and forwards events by refs', () => {
    const props = headerProps({ drawerOpen: true, layout: { wide: false } })
    const html = renderToStaticMarkup(createElement(ListHeader, props))
    expect(html).toContain('>论文</h2>')
    expect(html).toContain('匹配 123 篇')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-controls="lib-filter-drawer"')
    expect(html).toContain('筛选（6）')
    expect(html).toContain('aria-label="排序方式"')
    expect(html).toContain('aria-label="切换排序方向（当前降序）"')
    expect(html).toContain('降序 ↓')
    expect(html).toContain('data-chips="yes"')
    expect(html).toContain('CHIPS')
    const tree = ListHeader(props)
    const filter = findAll(
      tree,
      (element) =>
        element.type === 'button' && textOf(element.props?.children).includes('筛选（6）'),
    )[0]!
    expect(filter.ref).toBe(props.filterButtonRef)
    ;(filter.props?.onClick as (() => void) | undefined)?.()
    expect(props.onToggleDrawer).toHaveBeenCalledTimes(1)
    const select = findAll(tree, (element) => element.type === 'select')[0]!
    expect(select.props?.value).toBe(props.query.sort)
    expect(select.props?.disabled).toBe(false)
    ;(select.props?.onChange as ((event: { target: { value: string } }) => void) | undefined)?.({
      target: { value: 'title' },
    })
    expect(props.onSortChange).toHaveBeenCalledWith('title')
    const order = findAll(
      tree,
      (element) => element.type === 'button' && textOf(element.props?.children) === '降序 ↓',
    )[0]!
    ;(order.props?.onClick as (() => void) | undefined)?.()
    expect(props.onToggleOrder).toHaveBeenCalledTimes(1)
  })

  it('hides narrow filter trigger when wide, disables connection-dependent controls, and preserves state copy', () => {
    const wide = renderToStaticMarkup(createElement(ListHeader, headerProps()))
    expect(wide).not.toContain('lib-filter-drawer')
    expect(wide).toContain('aria-label="切换排序方向（当前降序）"')

    for (const [state, expected] of [
      ['no-connection', '尚未连接服务'],
      ['error', '读取失败'],
      ['loading', '正在读取…'],
    ] as const) {
      const text = renderToStaticMarkup(
        createElement(
          ListHeader,
          headerProps({
            state,
            result: null,
            hasConnection: false,
            query: query({ order: 'desc' }),
          }),
        ),
      )
      expect(text).toContain(`>${expected}</span>`)
      expect(text).toContain('降序 ↓')
      expect(text.match(/disabled=""/g)).toHaveLength(2)
    }
  })
})

describe('R12 ListEmpty/ListFooter pure views', () => {
  it('routes every empty-state action and keeps disabled semantics', () => {
    const base = {
      state: 'no-connection' as const,
      ui: { queryLoading: false, queryError: null, importBusy: false },
      compact: true,
      hasConnection: true,
      onRetryLoad: vi.fn(),
      onOpenImport: vi.fn(),
      onPickFiles: vi.fn(),
      onClearCriteria: vi.fn(),
    }
    const noConnection = renderToStaticMarkup(createElement(ListEmpty, base))
    expect(noConnection).toContain('尚未连接工作台服务')
    expect(noConnection).toContain('连接恢复后会自动读取。')
    expect(noConnection).toContain('padding:22px 12px')
    expect(noConnection).not.toContain('<button')
    expect(renderToStaticMarkup(createElement(ListEmpty, { ...base, state: 'ready' }))).toBe('')
    const loading = renderToStaticMarkup(
      createElement(ListEmpty, { ...base, state: 'loading', compact: false }),
    )
    expect(loading).toContain('role="status"')
    expect(loading).toContain('aria-live="polite"')
    expect(loading).toContain('正在读取论文库…')
    expect(loading).toContain('padding:28px 18px')

    const errorProps = {
      ...base,
      state: 'error' as const,
      ui: { queryLoading: false, queryError: '模拟读取错误', importBusy: false },
    }
    const errorHtml = renderToStaticMarkup(createElement(ListEmpty, errorProps))
    expect(errorHtml).toContain(libraryListEmptyCopy('error', '模拟读取错误').title)
    expect(errorHtml).toContain('模拟读取错误')
    const retry = findAll(
      ListEmpty(errorProps),
      (element) => element.type === 'button' && textOf(element.props?.children) === '重试',
    )[0]!
    ;(retry.props?.onClick as (() => void) | undefined)?.()
    expect(errorProps.onRetryLoad).toHaveBeenCalledTimes(1)
    const disabledRetry = findAll(
      ListEmpty({ ...errorProps, hasConnection: false }),
      (element) => element.type === 'button',
    )[0]!
    expect(disabledRetry.props?.disabled).toBe(true)

    const emptyProps = { ...base, state: 'empty-library' as const }
    const emptyButtons = findAll(ListEmpty(emptyProps), (element) => element.type === 'button')
    expect(emptyButtons.map((button) => textOf(button.props?.children))).toEqual([
      '导入论文',
      '选择 PDF 文件…',
    ])
    ;(emptyButtons[0]?.props?.onClick as (() => void) | undefined)?.()
    ;(emptyButtons[1]?.props?.onClick as (() => void) | undefined)?.()
    expect(emptyProps.onOpenImport).toHaveBeenCalledTimes(1)
    expect(emptyProps.onPickFiles).toHaveBeenCalledTimes(1)
    const importBusy = renderToStaticMarkup(
      createElement(ListEmpty, {
        ...emptyProps,
        ui: { ...emptyProps.ui, importBusy: true },
      }),
    )
    expect(importBusy.match(/disabled=""/g)).toHaveLength(2)

    const filterProps = { ...base, state: 'filter-empty' as const }
    const clear = findAll(
      ListEmpty(filterProps),
      (element) => element.type === 'button' && textOf(element.props?.children) === '清除条件',
    )[0]!
    ;(clear.props?.onClick as (() => void) | undefined)?.()
    expect(filterProps.onClearCriteria).toHaveBeenCalledTimes(1)
    expect(
      renderToStaticMarkup(createElement(ListEmpty, { ...base, state: 'no-results' })),
    ).toContain('重试')
  })

  it('plans pagination footer, busy label/disabled, and forwards load more', () => {
    const plan = planLibraryFooter(50, 123, true)
    expect(plan.show).toBe(true)
    const props = {
      result: result(),
      loaded: 50,
      hasCursor: true,
      loadingMore: false,
      queryLoading: false,
      onLoadMore: vi.fn(),
    }
    const html = renderToStaticMarkup(createElement(ListFooter, props))
    expect(html).toContain(plan.text)
    expect(html).toContain('>加载更多</button>')
    expect(html).not.toContain('disabled=""')
    const button = findAll(
      ListFooter(props),
      (element) => element.type === 'button' && textOf(element.props?.children) === '加载更多',
    )[0]!
    ;(button.props?.onClick as (() => void) | undefined)?.()
    expect(props.onLoadMore).toHaveBeenCalledTimes(1)
    expect(
      renderToStaticMarkup(
        createElement(ListFooter, { ...props, loadingMore: true, queryLoading: true }),
      ),
    ).toContain('正在加载更多…')
    expect(renderToStaticMarkup(createElement(ListFooter, { ...props, result: null }))).toBe('')
    expect(renderToStaticMarkup(createElement(ListFooter, { ...props, hasCursor: false }))).toBe('')
    expect(
      renderToStaticMarkup(createElement(ListFooter, { ...props, loaded: 123, hasCursor: true })),
    ).toBe('')
  })
})

describe('R12 ListPane pure shell', () => {
  it('composes header/listbox/rows/footer and keeps scroll ref/ARIA/style', () => {
    const props = paneProps()
    const html = renderToStaticMarkup(createElement(ListPane, props))
    expect(html).toContain('匹配 123 篇')
    expect(html).toContain('data-chips="yes"')
    expect(html).toContain('id="lib-paper-list"')
    expect(html).toContain('role="listbox" aria-label="论文列表" aria-multiselectable="true"')
    expect(html).toContain('Paper One')
    expect(html).toContain('已加载 1 / 共 123 篇')
    expect(html).not.toContain('INLINE_BATCH')
    expect(html).not.toContain('REPORT_SLOT')
    const tree = ListPane(props)
    const listbox = findAll(tree, (element) => element.props?.id === 'lib-paper-list')[0]!
    expect(listbox.ref).toBe(props.scrollRef)
    ;(listbox.props?.onScroll as ((event: unknown) => void) | undefined)?.({
      currentTarget: listbox,
    })
    expect(props.onListScroll).toHaveBeenCalledTimes(1)
    const footer = findAll(tree, (element) => element.props?.onLoadMore === props.onLoadMore)[0]!
    ;(footer.props?.onLoadMore as (() => void) | undefined)?.()
    expect(props.onLoadMore).toHaveBeenCalledTimes(1)
  })

  it('switches empty/loading states and respects compact layout', () => {
    const loading = paneProps({
      layout: { compact: true, narrow: true, wide: false },
      session: {
        result: null,
        items: [],
        query: query(),
        selection: { selectedIds: [] },
      },
      ui: { ...paneProps().ui, queryLoading: true, drawerOpen: true },
    })
    const html = renderToStaticMarkup(createElement(ListPane, loading))
    expect(html).toContain('正在读取论文库…')
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).not.toContain('匹配 123 篇')
    const errorProps = paneProps({
      layout: { compact: false, narrow: false, wide: true },
      hasConnection: true,
      session: { ...paneProps().session, result: null, items: [] },
      ui: { ...paneProps().ui, queryError: '网络断开', queryLoading: false },
    })
    const errorHtml = renderToStaticMarkup(createElement(ListPane, errorProps))
    expect(errorHtml).toContain('读取论文库失败')
    expect(errorHtml).toContain('网络断开')
    const emptyElement = findAll(
      ListPane(errorProps),
      (element) => element.props?.onRetryLoad === errorProps.onRetryLoad,
    )[0]!
    expect(emptyElement.props?.hasConnection).toBe(true)
    ;(emptyElement.props?.onRetryLoad as (() => void) | undefined)?.()
    expect(errorProps.onRetryLoad).toHaveBeenCalledTimes(1)
  })

  it('renders inline batch only for narrow multi-select and report slot only for non-multi', () => {
    const multiSelection = { focusedId: 'p2', selectedIds: ['p1', 'p2'], anchorId: 'p2' }
    const inline = paneProps({
      layout: { compact: false, narrow: true, wide: false },
      session: { ...paneProps().session, selection: multiSelection },
      ui: { ...paneProps().ui, batchReport: [{ id: 'p1' }] },
    })
    const inlineHtml = renderToStaticMarkup(createElement(ListPane, inline))
    expect(inlineHtml).toContain('INLINE_BATCH')
    expect(inlineHtml).not.toContain('REPORT_SLOT')
    expect(inline.renderInlineBatch).toHaveBeenCalledTimes(1)
    expect(inline.renderBatchReport).not.toHaveBeenCalled()

    const report = paneProps({ ui: { ...paneProps().ui, batchReport: [{ id: 'p1' }] } })
    const reportHtml = renderToStaticMarkup(createElement(ListPane, report))
    expect(reportHtml).toContain('REPORT_SLOT')
    expect(reportHtml).not.toContain('INLINE_BATCH')
    expect(report.renderBatchReport).toHaveBeenCalledTimes(1)
    expect(report.renderInlineBatch).not.toHaveBeenCalled()
  })
})
