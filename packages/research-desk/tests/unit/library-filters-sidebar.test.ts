import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  ActiveFilterChips,
  FilterDrawer,
  FilterSidebar,
  FLAG_LABELS,
  TAG_PREVIEW_COUNT,
} from '../../src/client/library/filters-sidebar.js'
import {
  clearAllCriteria,
  clearWorklistFilters,
  commitSearch,
  createDefaultQueryState,
  toggleFlagFilter,
  toggleProjectFilter,
  toggleStatusFilter,
  toggleTagFilter,
} from '../../src/client/library/query.js'
import type { WorkspacePageResult, WorkspaceProject } from '../../src/shared/workspace.js'

const project: WorkspaceProject = {
  key: 'Research/Projects/agents',
  title: '智能体',
  managed: true,
  file: 'C:\\vault\\Research\\Projects\\agents.md',
}

function pageResult(overrides: Partial<WorkspacePageResult> = {}): WorkspacePageResult {
  return {
    items: [],
    totalMatched: 12,
    totalAll: 12,
    facets: {
      status: { 待读: 7, 在读: 2, 已读: 3 },
      flags: { 'with-highlights': 4, 'with-summary': 5, 'needs-info': 1 },
      tags: Array.from({ length: 10 }, (_, index) => ({ tag: `tag-${index}`, count: index + 1 })),
      projects: [{ project, count: 6 }],
    },
    nextCursor: null,
    snapshotId: 'snap',
    issues: [],
    projects: [project],
    vault: {
      root: 'C:\\vault',
      researchRoot: 'C:\\vault\\Research',
      source: 'setting',
      checkedAt: '2026-12-27T00:00:00.000Z',
    },
    ...overrides,
  }
}

function query() {
  return {
    ...createDefaultQueryState(),
    q: 'needle',
    draftQ: 'draft needle',
    statuses: ['在读' as const],
    flags: ['with-summary' as const],
    tags: ['ml', 'selected-extra'],
    projects: [project.key, 'external/key'],
  }
}

type ElementLike = {
  type?: unknown
  props?: Record<string, unknown>
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object') return ''
  return textOf((node as ElementLike).props?.children)
}

function findButton(node: unknown, text: string): ElementLike {
  if (Array.isArray(node)) {
    for (const child of node) {
      try {
        return findButton(child, text)
      } catch {
        // keep looking in siblings
      }
    }
    throw new Error('button not found')
  }
  if (node === null || typeof node !== 'object') throw new Error('button not found')
  const element = node as ElementLike
  if (element.type === 'button') {
    if (textOf(element.props?.children).includes(text)) return element
  }
  const children = element.props?.children
  if (children !== undefined) return findButton(children, text)
  throw new Error('button not found')
}

describe('R9 filter sidebar: pure markup and callbacks', () => {
  it('renders counts, active worklist/project/tag filters and keeps details/tags preview semantics', () => {
    const props = {
      inDrawer: true,
      result: pageResult(),
      query: query(),
      tagsExpanded: false,
      onCommitQuery: vi.fn(),
      onCloseDrawer: vi.fn(),
      onToggleTags: vi.fn(),
    }
    const html = renderToStaticMarkup(createElement(FilterSidebar, props))
    expect(TAG_PREVIEW_COUNT).toBe(8)
    expect(html).toContain('id="lib-drawer-close"')
    expect(html).toContain('筛选与工作清单')
    expect(html.match(/role="group"/g)).toHaveLength(3)
    for (const label of ['工作清单', '课题', '标签']) {
      expect(html).toContain(`aria-label="${label}"`)
    }
    expect(html).toContain('>全部论文</span>')
    expect(html).toContain('>12</span>')
    expect(html).toContain('class="lib-side-item" aria-pressed="true"')
    expect(html).toContain('title="筛选状态为「在读」的论文（可与其他状态多选）"')
    expect(html).toContain('aria-label="标签"')
    expect(html).toContain('title="Research/Projects/agents · 6 篇"')
    expect(html).toContain('title="#tag-0 · 1 篇"')
    expect(html).toContain('title="#selected-extra · 0 篇"')
    expect(html).not.toContain('title="#tag-8 · 9 篇"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('展开全部标签（12）')
    expect(html).toContain('清除全部条件')

    const expanded = renderToStaticMarkup(
      createElement(FilterSidebar, { ...props, inDrawer: false, tagsExpanded: true }),
    )
    expect(expanded).not.toContain('lib-drawer-close')
    expect(expanded).toContain('title="#tag-9 · 10 篇"')
    expect(expanded).toContain('aria-expanded="true"')
    expect(expanded).toContain('收起标签')

    const loading = renderToStaticMarkup(
      createElement(FilterSidebar, {
        ...props,
        inDrawer: false,
        result: null,
        query: createDefaultQueryState(),
      }),
    )
    expect(loading).not.toContain('>全部论文</span><span')
    expect(loading).not.toContain('>12</span>')
    expect(loading).not.toContain('还没有课题')
    expect(loading).not.toContain('还没有标签')
    expect(loading).not.toContain('清除全部条件')
  })

  it('routes every filter action through pure query helpers and parent onCommitQuery', () => {
    const current = query()
    const onCommitQuery = vi.fn()
    const onCloseDrawer = vi.fn()
    const onToggleTags = vi.fn()
    const tree = FilterSidebar({
      inDrawer: true,
      result: pageResult(),
      query: current,
      tagsExpanded: false,
      onCommitQuery,
      onCloseDrawer,
      onToggleTags,
    })
    const click = (text: string): void => {
      const button = findButton(tree, text)
      ;(button.props?.onClick as (() => void) | undefined)?.()
    }
    click('关闭')
    expect(onCloseDrawer).toHaveBeenCalledTimes(1)
    click('全部论文')
    expect(onCommitQuery).toHaveBeenLastCalledWith(clearWorklistFilters(current))
    click('待读')
    expect(onCommitQuery).toHaveBeenLastCalledWith(toggleStatusFilter(current, '待读'))
    click('有高亮')
    expect(onCommitQuery).toHaveBeenLastCalledWith(toggleFlagFilter(current, 'with-highlights'))
    click('智能体')
    expect(onCommitQuery).toHaveBeenLastCalledWith(toggleProjectFilter(current, project.key))
    click('#tag-0')
    expect(onCommitQuery).toHaveBeenLastCalledWith(toggleTagFilter(current, 'tag-0'))
    click('展开全部标签')
    expect(onToggleTags).toHaveBeenCalledTimes(1)
    click('清除全部条件')
    expect(onCommitQuery).toHaveBeenLastCalledWith(clearAllCriteria(current))
    expect(onCommitQuery).toHaveBeenCalledTimes(6)
  })

  it('renders drawer backdrop/panel and forwards close while hosting given sidebar', () => {
    const onCloseDrawer = vi.fn()
    const html = renderToStaticMarkup(
      createElement(FilterDrawer, {
        onCloseDrawer,
        sidebar: createElement('span', { 'data-sidebar': 'yes' }, 'SIDEBAR'),
      }),
    )
    expect(html).toContain('id="lib-filter-drawer"')
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-label="筛选与工作清单"')
    expect(html).toContain('width:min(300px, 86vw)')
    expect(html).toContain('data-sidebar="yes"')
    expect(html).toContain('SIDEBAR')
    const tree = FilterDrawer({
      onCloseDrawer,
      sidebar: createElement('span', null, 'SIDEBAR'),
    }) as ElementLike
    const children = tree.props?.children as ElementLike[]
    expect(children).toHaveLength(2)
    const backdrop = children[0] as ElementLike
    ;(backdrop.props?.onClick as (() => void) | undefined)?.()
    expect(onCloseDrawer).toHaveBeenCalledTimes(1)
    expect(backdrop.props?.['aria-hidden']).toBe(true)
  })

  it('renders removable active chips for every criteria type and clears through pure helpers', () => {
    expect(FLAG_LABELS).toEqual({
      'with-highlights': '有高亮',
      'with-summary': '有摘要',
      'needs-info': '待补信息',
    })
    const current = query()
    const onCommitQuery = vi.fn()
    const html = renderToStaticMarkup(
      createElement(ActiveFilterChips, {
        query: current,
        result: pageResult(),
        onCommitQuery,
      }),
    )
    expect(html).toContain('aria-label="已选筛选条件" role="group"')
    expect(html).toContain('aria-label="移除筛选：搜索：needle"')
    expect(html).toContain('aria-label="移除筛选：在读"')
    expect(html).toContain('aria-label="移除筛选：有摘要"')
    expect(html).toContain('aria-label="移除筛选：课题：智能体"')
    expect(html).toContain('aria-label="移除筛选：课题：external/key"')
    expect(html).toContain('aria-label="移除筛选：#ml"')
    expect(html).toContain('aria-label="移除筛选：#selected-extra"')
    expect(html).toContain('title="点击移除该条件"')
    expect(html).toContain('清除条件')
    expect(
      renderToStaticMarkup(
        createElement(ActiveFilterChips, {
          query: createDefaultQueryState(),
          result: pageResult(),
          onCommitQuery,
        }),
      ),
    ).toBe('')

    const tree = ActiveFilterChips({ query: current, result: pageResult(), onCommitQuery })
    const searchChip = findButton(tree, '搜索：needle')
    ;(searchChip.props?.onClick as (() => void) | undefined)?.()
    expect(onCommitQuery).toHaveBeenLastCalledWith(commitSearch(current, ''))
    const projectChip = findButton(tree, '课题：智能体')
    ;(projectChip.props?.onClick as (() => void) | undefined)?.()
    expect(onCommitQuery).toHaveBeenLastCalledWith(toggleProjectFilter(current, project.key))
    const clear = findButton(tree, '清除条件')
    ;(clear.props?.onClick as (() => void) | undefined)?.()
    expect(onCommitQuery).toHaveBeenLastCalledWith(clearAllCriteria(current))
    expect(onCommitQuery).toHaveBeenCalledTimes(3)
  })
})
