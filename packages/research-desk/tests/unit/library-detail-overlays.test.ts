import { type ComponentProps, createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DetailPane, ResetDialog, RowMenu } from '../../src/client/library/detail-overlays.js'
import type {
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspaceProject,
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

const project: WorkspaceProject = {
  key: 'Research/Projects/agents',
  title: '智能体',
  managed: true,
  file: 'C:\\vault\\Research\\Projects\\agents.md',
}

function detail(overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
  return {
    id: 'p1',
    title: 'Paper One',
    authors: ['Ada'],
    aliases: [],
    year: 2025,
    venue: 'Journal',
    tags: ['ml'],
    projects: [project],
    status: '在读',
    lastPage: 3,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: 'C:\\vault\\Research\\Papers\\p1\\p1.md',
    noteRelativePath: 'Research/Papers/p1/p1.md',
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: { title: 'Paper One', status: '在读' },
    ...overrides,
  }
}

function result(): WorkspacePageResult {
  return {
    items: [detail()],
    totalMatched: 1,
    totalAll: 2,
    facets: {
      status: { 待读: 1, 在读: 1, 已读: 0 },
      flags: { 'with-highlights': 0, 'with-summary': 0, 'needs-info': 0 },
      tags: [],
      projects: [],
    },
    nextCursor: null,
    snapshotId: 'snap',
    issues: [],
    projects: [project],
    vault: {
      root: 'C:\\vault',
      researchRoot: 'C:\\vault\\Research',
      source: 'config',
      checkedAt: '2026-12-27T00:00:00.000Z',
    },
  }
}

function rowProps(overrides: Partial<ComponentProps<typeof RowMenu>> = {}) {
  return {
    ui: {
      rowMenu: { paperId: 'p1', x: 14, y: 22, trigger: 'button' as const },
      mutationBusy: false,
    },
    items: [detail()],
    detail: null,
    menuRef: createRef<HTMLDivElement>(),
    onClose: vi.fn(),
    onKeyDown: vi.fn(),
    onQuickStatus: vi.fn(),
    onCopyPaperLink: vi.fn(),
    ...overrides,
  }
}

function resetProps(overrides: Partial<ComponentProps<typeof ResetDialog>> = {}) {
  return {
    ui: {
      pendingReset: { paperId: 'p1', mode: 'quick' as const },
      mutationBusy: false,
      formBusy: false,
    },
    detail: detail(),
    items: [detail()],
    cancelRef: createRef<HTMLButtonElement>(),
    onCancel: vi.fn(),
    onConfirm: vi.fn(),
    ...overrides,
  }
}

function paneProps(overrides: Partial<ComponentProps<typeof DetailPane>> = {}) {
  return {
    session: {
      selection: { focusedId: 'p1' as string | undefined },
      detail: detail() as WorkspaceDetail | null,
      tab: 'notes' as const,
      result: result() as WorkspacePageResult | null,
    },
    ui: {
      detailError: null as string | null,
      detailLoading: false,
      mutationBusy: false,
      projectBusy: false,
      projectPanelOpen: false,
      projectNewName: '',
      projectUsePapersTemplate: false,
      projectPanelError: null as string | null,
      narrowDetailOpen: false,
    },
    layout: { compact: false, narrow: true },
    projectButtonRef: createRef<HTMLButtonElement>(),
    onBack: vi.fn(),
    onRetryDetail: vi.fn(),
    onRetryRefresh: vi.fn(),
    onOpen: vi.fn(),
    onOpenObsidian: vi.fn(),
    onRemoveProject: vi.fn(),
    onToggleProjectPanel: vi.fn(),
    onQuickStatus: vi.fn(),
    onProjectNameChange: vi.fn(),
    onCreateProject: vi.fn(),
    onUsePapersTemplateChange: vi.fn(),
    onAddExisting: vi.fn(),
    onSelectTab: vi.fn(),
    renderBody: vi.fn(() => createElement('span', { 'data-body': 'yes' }, 'BODY')),
    ...overrides,
  }
}

describe('R11 RowMenu pure view', () => {
  it('preserves menu geometry/ARIA/status labels and closes before each action', () => {
    const props = rowProps()
    const html = renderToStaticMarkup(createElement(RowMenu, props))
    expect(html).toContain('id="lib-row-menu"')
    expect(html).toContain('role="menu" aria-label="更多操作：Paper One"')
    expect(html).toContain('left:14px;top:22px;z-index:56;width:210px')
    expect(html).toContain('标为已读')
    expect(html).toContain('已是在读')
    expect(html).toContain('复制论文双链')
    expect(html).toContain('role="separator"')
    const tree = RowMenu(props)
    const menu = findAll(tree, (element) => element.props?.role === 'menu')[0]!
    expect(menu.type).toBe('div')
    expect(menu.ref).toBe(props.menuRef)
    ;(menu.props?.onKeyDown as ((event: unknown) => void) | undefined)?.({ key: 'Escape' })
    expect(props.onKeyDown).toHaveBeenCalledTimes(1)
    const backdrop = findAll(tree, (element) => element.props?.['aria-hidden'] === true)[0]!
    const preventDefault = vi.fn()
    ;(backdrop.props?.onMouseDown as ((event: unknown) => void) | undefined)?.({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(props.onClose).toHaveBeenCalledTimes(1)

    const events: string[] = []
    const close = vi.fn(() => events.push('close'))
    const quick = vi.fn((paper, status) => events.push(`quick:${paper.id}:${status}`))
    const copy = vi.fn((paper) => events.push(`copy:${paper.id}`))
    const linked = rowProps({ onClose: close, onQuickStatus: quick, onCopyPaperLink: copy })
    const linkedTree = RowMenu(linked)
    const buttons = findAll(linkedTree, (element) => element.type === 'button')
    expect(buttons.map((button) => button.props?.disabled)).toEqual([false, true, undefined])
    ;(buttons[0]?.props?.onClick as (() => void) | undefined)?.()
    ;(buttons[2]?.props?.onClick as (() => void) | undefined)?.()
    expect(events).toEqual(['close', 'quick:p1:已读', 'close', 'copy:p1'])
  })

  it('uses detail as menu fallback, disables status actions while busy, and hides for absent paper/menu', () => {
    const props = rowProps({
      items: [],
      detail: detail({ status: '待读' }),
      ui: { rowMenu: { paperId: 'p1', x: 0, y: 0, trigger: 'context' }, mutationBusy: true },
    })
    const tree = RowMenu(props)
    const buttons = findAll(tree, (element) => element.type === 'button')
    expect(textOf(buttons[0]?.props?.children)).toBe('标为已读')
    expect(textOf(buttons[1]?.props?.children)).toBe('标为在读')
    expect(buttons[0]?.props?.disabled).toBe(true)
    expect(buttons[1]?.props?.disabled).toBe(true)
    ;(buttons[0]?.props?.onClick as (() => void) | undefined)?.()
    expect(props.onQuickStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), '已读')
    expect(RowMenu(rowProps({ ui: { rowMenu: null, mutationBusy: false } }))).toBeNull()
    expect(
      RowMenu(
        rowProps({
          items: [],
          detail: null,
          ui: { rowMenu: { paperId: 'gone', x: 0, y: 0, trigger: 'button' }, mutationBusy: false },
        }),
      ),
    ).toBeNull()
  })
})

describe('R11 ResetDialog pure view', () => {
  it('preserves dialog/backdrop/description semantics and routes cancel/confirm', () => {
    const props = resetProps()
    const html = renderToStaticMarkup(createElement(ResetDialog, props))
    expect(html).toContain(
      'role="alertdialog" aria-modal="true" aria-labelledby="lib-reset-title" aria-describedby="lib-reset-desc"',
    )
    expect(html).toContain('id="lib-reset-title"')
    expect(html).toContain('退回待读，并重置上次页码？')
    expect(html).toContain('《Paper One》上次读到第 3 页。')
    expect(html).toContain('选择「重置页码并标为待读」会同时清空上次页码')
    expect(html).toContain('取消，不写入')
    expect(html).toContain('重置页码并标为待读')
    const tree = ResetDialog(props)
    const buttons = findAll(tree, (element) => element.type === 'button')
    expect(buttons[0]?.ref).toBe(props.cancelRef)
    expect(buttons[0]?.props?.disabled).toBe(false)
    ;(buttons[0]?.props?.onClick as (() => void) | undefined)?.()
    ;(buttons[1]?.props?.onClick as (() => void) | undefined)?.()
    expect(props.onCancel).toHaveBeenCalledTimes(1)
    expect(props.onConfirm).toHaveBeenCalledTimes(1)
    const backdrop = findAll(tree, (element) => element.props?.['aria-hidden'] === true)[0]!
    ;(backdrop.props?.onClick as (() => void) | undefined)?.()
    expect(props.onCancel).toHaveBeenCalledTimes(2)
  })

  it('renders form copy/busy and item fallback without mutating the pending request', () => {
    const props = resetProps({
      ui: { pendingReset: { paperId: 'p2', mode: 'form' }, mutationBusy: false, formBusy: true },
      detail: null,
      items: [detail({ id: 'p2', title: 'Other title', lastPage: 8 })],
    })
    const html = renderToStaticMarkup(createElement(ResetDialog, props))
    expect(html).toContain('《Other title》上次读到第 8 页。')
    expect(html).toContain('选择「重置页码并保存」会先写入状态和页码')
    expect(html).toContain('重置页码并保存')
    expect(html.match(/disabled=""/g)).toHaveLength(2)
    expect(
      ResetDialog({
        ...props,
        ui: { pendingReset: null, mutationBusy: false, formBusy: false },
      }),
    ).toBeNull()
    expect(
      ResetDialog({
        ...props,
        detail: null,
        items: [],
        ui: {
          pendingReset: { paperId: 'missing', mode: 'quick' },
          mutationBusy: false,
          formBusy: false,
        },
      }),
    ).not.toBeNull()
  })
})

describe('R11 DetailPane pure shell', () => {
  it('renders empty/loading/error states and invokes retry with current focused id', () => {
    const empty = paneProps({
      session: {
        selection: { focusedId: undefined },
        detail: null,
        tab: 'notes',
        result: result(),
      },
      layout: { compact: true, narrow: false },
    })
    const emptyHtml = renderToStaticMarkup(createElement(DetailPane, empty))
    expect(emptyHtml).toContain('data-rd-detail-empty="1"')
    expect(emptyHtml).toContain('padding:10px 4px')
    expect(emptyHtml).toContain('从左侧选择论文查看详情')
    expect(
      renderToStaticMarkup(
        createElement(DetailPane, {
          ...empty,
          session: { ...empty.session, result: null },
          layout: { compact: false, narrow: false },
        }),
      ),
    ).toContain('导入 PDF 后即可查看论文详情')

    const loading = paneProps({
      session: { selection: { focusedId: 'p1' }, detail: null, tab: 'notes', result: null },
    })
    expect(renderToStaticMarkup(createElement(DetailPane, loading))).toContain('正在读取论文笔记…')

    const retryProps = paneProps({
      session: { selection: { focusedId: 'p1' }, detail: null, tab: 'notes', result: result() },
      ui: { ...paneProps().ui, detailError: '读取失败' },
    })
    const retryHtml = renderToStaticMarkup(createElement(DetailPane, retryProps))
    expect(retryHtml).toContain('读取论文详情失败')
    expect(retryHtml).toContain('读取失败')
    const retry = findAll(
      DetailPane(retryProps),
      (element) => element.type === 'button' && textOf(element.props?.children) === '重试',
    )[0]!
    ;(retry?.props?.onClick as (() => void) | undefined)?.()
    expect(retryProps.onRetryDetail).toHaveBeenCalledWith('p1')
    expect(retryProps.renderBody).not.toHaveBeenCalled()
  })

  it('renders header/tabpanel/body plus narrow back and stale refresh retry callbacks', () => {
    const props = paneProps({
      ui: {
        ...paneProps().ui,
        detailError: '刷新失败',
        projectPanelOpen: true,
        projectNewName: '新课题',
      },
    })
    const html = renderToStaticMarkup(createElement(DetailPane, props))
    expect(html).toContain('Paper One')
    expect(html).toContain('← 返回列表')
    expect(html).toContain('刷新详情失败：刷新失败（仍显示上次成功读取的内容）')
    expect(html).toContain('id="lib-detail-tabpanel"')
    expect(html).toContain('role="tabpanel"')
    expect(html).toContain('aria-labelledby="lib-tab-notes"')
    expect(html).toContain('data-body="yes"')
    expect(html).toContain('id="lib-project-panel"')
    expect(props.renderBody).toHaveBeenCalledWith(props.session.detail)
    const tree = DetailPane(props)
    const buttons = findAll(tree, (element) => element.type === 'button')
    const back = buttons.find((button) => textOf(button.props?.children) === '← 返回列表')
    const retry = buttons.find((button) => textOf(button.props?.children) === '重试')
    ;(back?.props?.onClick as (() => void) | undefined)?.()
    ;(retry?.props?.onClick as (() => void) | undefined)?.()
    expect(props.onBack).toHaveBeenCalledTimes(1)
    expect(props.onRetryRefresh).toHaveBeenCalledTimes(1)
    const tabpanel = findAll(tree, (element) => element.props?.id === 'lib-detail-tabpanel')[0]!
    expect(tabpanel.props?.['aria-labelledby']).toBe('lib-tab-notes')
    expect(tabpanel.props?.tabIndex).toBe(0)
  })
})
