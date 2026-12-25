import { describe, expect, it, vi } from 'vitest'
import {
  classifyListView,
  latestHighlight,
  sortHighlightsByPage,
} from '../../src/client/library/detail'
import {
  formatCheckedAt,
  formatFirstAuthor,
  formatIssueLocation,
  formatPaperWikiLink,
  formatPdfPageLink,
  formatReadingProgress,
  formatResultSummary,
  formatSummaryProvenance,
  formatVaultSource,
  formatYear,
  libraryDisplayName,
  normalizePageNumber,
  ORDER_LABELS,
  PROPERTY_LABELS,
  rowIndicators,
  SORT_OPTIONS,
  sanitizeWikiAlias,
} from '../../src/client/library/format'
import {
  appendUniquePapers,
  clearAllCriteria,
  clearWorklistFilters,
  commitSearch,
  countActiveCriteria,
  createDefaultQueryState,
  createRequestTracker,
  effectiveQuery,
  hasActiveCriteria,
  isLatestGeneration,
  isWorklistAllActive,
  LIBRARY_PAGE_SIZE,
  type LibraryQueryState,
  projectFacetCount,
  queryKey,
  queryStateKey,
  selectionScopeKey,
  setLibraryOrder,
  setLibrarySort,
  setSearchDraft,
  tagFacetCount,
  toggleFlagFilter,
  toggleLibraryOrder,
  toggleProjectFilter,
  toggleStatusFilter,
  toggleTagFilter,
  toWorkspaceQuery,
  worklistCounts,
} from '../../src/client/library/query'
import { callLibraryRpc, errorMessage } from '../../src/client/library/rpc'
import type { ClientConnection } from '../../src/shared/rpc'
import type {
  WorkspaceFacets,
  WorkspacePageResult,
  WorkspacePaper,
  WorkspaceProject,
} from '../../src/shared/workspace'

function paper(overrides: Partial<WorkspacePaper> = {}): WorkspacePaper {
  return {
    id: 'p1',
    title: 'A Paper',
    authors: ['Ada Lovelace'],
    aliases: [],
    tags: [],
    projects: [],
    status: '待读',
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: 'C:\\Vault\\Research\\Papers\\p1\\p1.md',
    noteRelativePath: 'Research/Papers/p1/p1.md',
    pdfAvailable: false,
    incompatibleFields: [],
    issues: [],
    ...overrides,
  }
}

function facets(overrides: Partial<WorkspaceFacets> = {}): WorkspaceFacets {
  return {
    status: { 待读: 4, 在读: 5, 已读: 0 },
    flags: { 'with-summary': 2, 'with-highlights': 5, 'needs-info': 3 },
    tags: [{ tag: 'agents', count: 4 }],
    projects: [],
    ...overrides,
  }
}

function page(overrides: Partial<WorkspacePageResult> = {}): WorkspacePageResult {
  return {
    items: [paper()],
    totalMatched: 1,
    totalAll: 9,
    facets: facets(),
    nextCursor: null,
    snapshotId: 'snap-1',
    issues: [],
    projects: [],
    vault: {
      root: 'C:\\Vault\\Lab',
      researchRoot: 'C:\\Vault\\Lab\\Research',
      source: 'config',
      checkedAt: new Date(2026, 11, 19, 9, 5).toISOString(),
    },
    ...overrides,
  }
}

function project(key: string, title = key): WorkspaceProject {
  return { key, title, managed: true, file: `C:\\Vault\\Lab\\${key}.md` }
}

describe('library query state', () => {
  it('starts with the server-compatible defaults and a 50 row page', () => {
    const state = createDefaultQueryState()
    expect(effectiveQuery(state)).toEqual({ sort: 'added', order: 'desc' })
    expect(toWorkspaceQuery(state)).toEqual({
      sort: 'added',
      order: 'desc',
      limit: LIBRARY_PAGE_SIZE,
    })
    expect(LIBRARY_PAGE_SIZE).toBe(50)
    expect(queryStateKey(state)).toBe(
      queryKey({ sort: 'added', order: 'desc', limit: 200, cursor: 'opaque', focusId: 'x' }),
    )
    expect(SORT_OPTIONS.map((option) => option.label)).toEqual([
      '添加时间',
      '最近阅读',
      '年份',
      '高亮数',
      '标题',
    ])
    expect(ORDER_LABELS).toEqual({ asc: '升序', desc: '降序' })
  })

  it('keeps the search draft out of the committed query until submission', () => {
    let state = createDefaultQueryState()
    state = setSearchDraft(state, '  transformer  ')
    expect(state.draftQ).toBe('  transformer  ')
    expect(state.q).toBe('')
    expect(toWorkspaceQuery(state).q).toBeUndefined()
    expect(hasActiveCriteria(effectiveQuery(state))).toBe(false)
    state = { ...state, cursor: 'cursor-1' }
    state = commitSearch(state)
    expect(state.draftQ).toBe('  transformer  ')
    expect(state.q).toBe('transformer')
    expect(state.cursor).toBeUndefined()
    expect(toWorkspaceQuery(state).q).toBe('transformer')
  })

  it('combines dimensions and multi-selects within one dimension', () => {
    let state = createDefaultQueryState()
    state = toggleStatusFilter(state, '待读')
    state = toggleStatusFilter(state, '在读')
    state = toggleFlagFilter(state, 'with-highlights')
    state = toggleFlagFilter(state, 'with-summary')
    state = toggleTagFilter(state, '#agents')
    state = toggleTagFilter(state, 'ml')
    state = toggleProjectFilter(state, 'Research/Projects/A')
    state = toggleProjectFilter(state, 'Research/Projects/B')
    const query = effectiveQuery(state)
    expect(query.statuses).toEqual(['待读', '在读'])
    expect(query.flags).toEqual(['with-highlights', 'with-summary'])
    expect(query.tags).toEqual(['agents', 'ml'])
    expect(query.projects).toEqual(['Research/Projects/A', 'Research/Projects/B'])
    expect(countActiveCriteria(query)).toBe(8)
    state = toggleStatusFilter(state, '待读')
    expect(state.statuses).toEqual(['在读'])
    state = toggleFlagFilter(state, 'with-highlights')
    state = toggleTagFilter(state, 'agents')
    state = toggleProjectFilter(state, 'Research/Projects/A')
    expect(state.flags).toEqual(['with-summary'])
    expect(state.tags).toEqual(['ml'])
    expect(state.projects).toEqual(['Research/Projects/B'])
  })

  it('"全部论文" clears worklist status/flags only; "清除条件" resets everything except sort', () => {
    let state = createDefaultQueryState()
    state = {
      ...commitSearch(setSearchDraft(state, 'robot'), 'robot'),
      sort: 'year',
      order: 'asc',
      cursor: 'c1',
    }
    state = toggleStatusFilter(state, '在读')
    state = toggleFlagFilter(state, 'needs-info')
    state = toggleTagFilter(state, 'agents')
    state = toggleProjectFilter(state, 'Research/Projects/A')
    expect(isWorklistAllActive(state)).toBe(false)
    const all = clearWorklistFilters(state)
    expect(all.statuses).toEqual([])
    expect(all.flags).toEqual([])
    expect(all.q).toBe('robot')
    expect(all.tags).toEqual(['agents'])
    expect(all.projects).toEqual(['Research/Projects/A'])
    expect(all.cursor).toBeUndefined()
    expect(isWorklistAllActive(all)).toBe(true)
    const cleared = clearAllCriteria(state)
    expect(cleared).toMatchObject({
      draftQ: '',
      q: '',
      statuses: [],
      tags: [],
      projects: [],
      flags: [],
      sort: 'year',
      order: 'asc',
    })
    expect(cleared.cursor).toBeUndefined()
  })

  it('resets the cursor whenever the question changes and accepts only supported sorts', () => {
    let state: LibraryQueryState = createDefaultQueryState()
    state = { ...state, cursor: 'opaque' }
    state = toggleStatusFilter(state, '已读')
    expect(state.cursor).toBeUndefined()
    state = { ...state, cursor: 'opaque' }
    state = setLibrarySort(state, 'highlights')
    expect(state.sort).toBe('highlights')
    expect(state.cursor).toBeUndefined()
    expect(setLibrarySort(state, 'highlights')).toBe(state)
    expect(setLibrarySort(state, 'bogus' as never).sort).toBe('highlights')
    state = { ...state, cursor: 'opaque' }
    state = setLibraryOrder(state, 'asc')
    expect(state.order).toBe('asc')
    expect(state.cursor).toBeUndefined()
    state = { ...state, cursor: 'opaque' }
    state = toggleLibraryOrder(state)
    expect(state.order).toBe('desc')
    expect(state.cursor).toBeUndefined()
  })

  it('query key ignores pagination/focus and array order but changes with every criterion', () => {
    const base = queryKey({
      q: ' robot ',
      statuses: ['在读', '待读'],
      tags: ['a', 'b'],
      projects: ['p1', 'p2'],
      flags: ['needs-info', 'with-highlights'],
      sort: 'title',
      order: 'asc',
    })
    const same = queryKey({
      q: 'robot',
      statuses: ['待读', '在读'],
      tags: ['b', 'a'],
      projects: ['p2', 'p1'],
      flags: ['with-highlights', 'needs-info'],
      sort: 'title',
      order: 'asc',
      cursor: 'opaque',
      focusId: 'p2',
      limit: 10,
    })
    expect(same).toBe(base)
    expect(
      queryKey({
        q: 'robot2',
        statuses: ['在读', '待读'],
        tags: ['a', 'b'],
        projects: ['p1', 'p2'],
        flags: ['needs-info', 'with-highlights'],
        sort: 'title',
        order: 'asc',
      }),
    ).not.toBe(base)
    expect(
      queryKey({
        q: 'robot',
        statuses: ['在读'],
        tags: ['a', 'b'],
        projects: ['p1', 'p2'],
        flags: ['needs-info', 'with-highlights'],
        sort: 'title',
        order: 'asc',
      }),
    ).not.toBe(base)
    expect(
      queryKey({
        q: 'robot',
        statuses: ['在读', '待读'],
        tags: ['a'],
        projects: ['p1', 'p2'],
        flags: ['needs-info', 'with-highlights'],
        sort: 'title',
        order: 'asc',
      }),
    ).not.toBe(base)
    expect(
      queryKey({
        q: 'robot',
        statuses: ['在读', '待读'],
        tags: ['a', 'b'],
        projects: ['p1'],
        flags: ['needs-info', 'with-highlights'],
        sort: 'title',
        order: 'asc',
      }),
    ).not.toBe(base)
    expect(
      queryKey({
        q: 'robot',
        statuses: ['在读', '待读'],
        tags: ['a', 'b'],
        projects: ['p1', 'p2'],
        flags: ['with-highlights'],
        sort: 'title',
        order: 'asc',
      }),
    ).not.toBe(base)
    expect(
      queryKey({
        q: 'robot',
        statuses: ['在读', '待读'],
        tags: ['a', 'b'],
        projects: ['p1', 'p2'],
        flags: ['needs-info', 'with-highlights'],
        sort: 'title',
        order: 'desc',
      }),
    ).not.toBe(base)
  })

  it('includes cursor, focus and limit only when explicitly requested', () => {
    const state = { ...createDefaultQueryState(), cursor: 'stale-cursor' }
    const first = toWorkspaceQuery(state, { focusId: 'p9' })
    expect(first.cursor).toBeUndefined()
    expect(first.focusId).toBe('p9')
    const next = toWorkspaceQuery(state, { cursor: 'next-cursor', limit: 25 })
    expect(next.cursor).toBe('next-cursor')
    expect(next.limit).toBe(25)
    expect(next.focusId).toBeUndefined()
  })

  it('passes scopeViewId through without changing membership or query identity', () => {
    const state = createDefaultQueryState()
    const beforeScope = selectionScopeKey(state)
    const beforeQuery = queryStateKey(state)
    expect(toWorkspaceQuery(state, { scopeViewId: 'view-12345678' })).toMatchObject({
      scopeViewId: 'view-12345678',
    })
    expect('scopeViewId' in toWorkspaceQuery(state)).toBe(false)
    expect(selectionScopeKey(state)).toBe(beforeScope)
    expect(queryStateKey(state)).toBe(beforeQuery)
  })
})

describe('facets, counts and pagination helpers', () => {
  it('reads worklist counts from totalAll/facets, never from the current page', () => {
    const result = page({ items: [paper()], totalMatched: 3, totalAll: 9 })
    expect(result.items).toHaveLength(1)
    expect(worklistCounts(result)).toEqual({
      all: 9,
      reading: 5,
      pending: 4,
      read: 0,
      withHighlights: 5,
      withSummary: 2,
      needsInfo: 3,
    })
    expect(worklistCounts(undefined)).toEqual({
      all: 0,
      reading: 0,
      pending: 0,
      read: 0,
      withHighlights: 0,
      withSummary: 0,
      needsInfo: 0,
    })
  })

  it('looks up tag/project facet counts and keeps zero-count projects', () => {
    const emptyProject = project('Research/Projects/Empty', 'Empty')
    const result = page({
      facets: facets({
        tags: [{ tag: 'agents', count: 4 }],
        projects: [{ project: { key: emptyProject.key, title: 'Empty', managed: true }, count: 0 }],
      }),
      projects: [emptyProject],
    })
    expect(tagFacetCount(result.facets, 'agents')).toBe(4)
    expect(tagFacetCount(result.facets, 'missing')).toBe(0)
    expect(projectFacetCount(result.facets, emptyProject.key)).toBe(0)
    expect(projectFacetCount(result.facets, 'missing')).toBe(0)
    expect(result.projects).toHaveLength(1)
  })

  it('appends pages without duplicating ids', () => {
    const a = paper({ id: 'a' })
    const b = paper({ id: 'b' })
    expect(
      appendUniquePapers([a], [a, b, paper({ id: 'a', title: 'dup' })]).map((item) => item.id),
    ).toEqual(['a', 'b'])
  })

  it('ignores late responses through monotonic generations', () => {
    const tracker = createRequestTracker()
    const first = tracker.begin()
    expect(tracker.isCurrent(first)).toBe(true)
    const second = tracker.begin()
    expect(tracker.isCurrent(first)).toBe(false)
    expect(tracker.isCurrent(second)).toBe(true)
    tracker.invalidate()
    expect(tracker.isCurrent(second)).toBe(false)
    const third = tracker.begin()
    expect(tracker.current()).toBe(third)
    expect(isLatestGeneration(third, tracker.current())).toBe(true)
    expect(isLatestGeneration(second, tracker.current())).toBe(false)
  })
})

describe('labels, missing values and links', () => {
  it('formats missing authors/years/pages with words, not 0 or a dash', () => {
    expect(formatFirstAuthor([])).toBe('作者待补')
    expect(formatFirstAuthor(['  ', '  Ada '])).toBe('Ada')
    expect(formatFirstAuthor(undefined)).toBe('作者待补')
    expect(formatYear(undefined)).toBe('年份待补')
    expect(formatYear(null)).toBe('年份待补')
    expect(formatYear(0)).toBe('年份待补')
    expect(formatYear(Number.NaN)).toBe('年份待补')
    expect(formatYear(2024)).toBe('2024')
    expect(formatReadingProgress(undefined, 10)).toBeUndefined()
    expect(formatReadingProgress(0)).toBeUndefined()
    expect(formatReadingProgress(6, 13)).toBe('上次第 6 / 13 页')
    expect(formatReadingProgress(6)).toBe('上次第 6 页')
    expect(formatReadingProgress(6, undefined)).toBe('上次第 6 页')
    expect(rowIndicators({ highlightCount: 3, hasSummary: true })).toEqual(['3 条高亮', '有摘要'])
    expect(rowIndicators({ highlightCount: 0, hasSummary: false })).toEqual([])
  })

  it('keeps summary provenance separate from whether summary content exists', () => {
    expect(formatSummaryProvenance('none', true)).toContain('已有正文')
    expect(formatSummaryProvenance('none', true)).not.toContain('还没有')
    expect(formatSummaryProvenance('ai', true)).toContain('AI')
    expect(formatSummaryProvenance('edited', false)).toContain('暂无正文')
    expect(formatSummaryProvenance('none', false)).toBe('还没有摘要正文')
  })

  it('formats library info, totals and source labels', () => {
    expect(formatResultSummary(3, 9, true)).toBe('当前匹配 3 篇 / 全库 9 篇')
    expect(formatResultSummary(9, 9, false)).toBe('全库共 9 篇')
    expect(formatVaultSource('config')).toBe('已从配置找到 Obsidian 库')
    expect(formatVaultSource('fallback')).toBe('本地归档库（未连接 Obsidian）')
    expect(formatVaultSource('other')).toBe('其他来源（other）')
    expect(formatVaultSource(undefined)).toBe('来源未知')
    expect(libraryDisplayName('C:\\Users\\me\\Vault\\Lab\\')).toBe('Lab')
    expect(libraryDisplayName('/home/me/Vault')).toBe('Vault')
    expect(libraryDisplayName('')).toBe('论文库')
    expect(formatCheckedAt(new Date(2026, 11, 19, 9, 5).toISOString())).toBe('2026-12-19 09:05')
    expect(formatCheckedAt('not-a-date')).toBe('时间未知')
    expect(
      formatIssueLocation({
        code: 'field-type',
        message: 'x',
        severity: 'warning',
        noteRelativePath: 'Research/Papers/a/a.md',
      }),
    ).toBe('Research/Papers/a/a.md')
    expect(
      formatIssueLocation({ code: 'field-type', message: 'x', severity: 'warning', id: 'a' }),
    ).toBe('论文 a')
    expect(PROPERTY_LABELS.title).toBe('题名')
  })

  it('encodes Obsidian paper links and PDF page links without inventing missing paths', () => {
    expect(sanitizeWikiAlias('A | B\n[c]')).toBe('A ｜ B ［c］')
    expect(formatPaperWikiLink('Research\\Papers\\p1\\p1.md', 'A | B')).toBe(
      '[[Research/Papers/p1/p1|A ｜ B]]',
    )
    expect(formatPaperWikiLink('/Research/Papers/p1/p1.md', 'Title')).toBe(
      '[[Research/Papers/p1/p1|Title]]',
    )
    expect(formatPaperWikiLink('Research/Papers/p1/p1', 'Title')).toBe(
      '[[Research/Papers/p1/p1|Title]]',
    )
    expect(formatPdfPageLink('Research\\Papers\\p1\\p1.pdf', 3.9, 'A | B')).toBe(
      '[[Research/Papers/p1/p1.pdf#page=3|A ｜ B · 第 3 页]]',
    )
    expect(formatPdfPageLink('Research/Papers/p1/p1.pdf', 2)).toBe(
      '[[Research/Papers/p1/p1.pdf#page=2|第 2 页]]',
    )
    expect(formatPdfPageLink(undefined, 2)).toBeUndefined()
    expect(formatPdfPageLink('', 2)).toBeUndefined()
    expect(formatPdfPageLink('Research/Papers/p1/p1.pdf', 0)).toBeUndefined()
    expect(formatPdfPageLink('Research/Papers/p1/p1.pdf', -3)).toBeUndefined()
    expect(formatPdfPageLink('Research/Papers/p1/p1.pdf', Number.NaN)).toBeUndefined()
    expect(normalizePageNumber(4.2)).toBe(4)
    expect(normalizePageNumber(0)).toBeUndefined()
  })
})

describe('detail helpers and empty-state classification', () => {
  it('separates no connection, loading, failure, empty library, filtered empty and ready', () => {
    const base = {
      hasConnection: true,
      result: null,
      loading: false,
      error: null,
      hasFilters: false,
    }
    expect(classifyListView({ ...base, hasConnection: false })).toBe('no-connection')
    expect(classifyListView({ ...base, loading: true })).toBe('loading')
    expect(classifyListView({ ...base, error: 'boom' })).toBe('error')
    expect(
      classifyListView({
        ...base,
        result: page({ items: [], totalAll: 0, totalMatched: 0 }),
        hasFilters: true,
      }),
    ).toBe('empty-library')
    expect(
      classifyListView({
        ...base,
        result: page({ items: [], totalAll: 9, totalMatched: 0 }),
        hasFilters: true,
      }),
    ).toBe('filter-empty')
    expect(
      classifyListView({ ...base, result: page({ items: [], totalAll: 9, totalMatched: 0 }) }),
    ).toBe('no-results')
    expect(classifyListView({ ...base, result: page() })).toBe('ready')
  })

  it('sorts highlights by page stably and treats the last stored highlight as latest', () => {
    const highlights = [
      { id: 'hl-1', quote: 'third', page: 5 },
      { id: 'hl-2', quote: 'first', page: 2 },
      { id: 'hl-3', quote: 'second on page 2', page: 2 },
      { id: 'hl-4', quote: 'last added', page: 1 },
    ]
    expect(sortHighlightsByPage(highlights).map((item) => item.id)).toEqual([
      'hl-4',
      'hl-2',
      'hl-3',
      'hl-1',
    ])
    expect(highlights.map((item) => item.id)).toEqual(['hl-1', 'hl-2', 'hl-3', 'hl-4'])
    expect(latestHighlight(highlights)?.id).toBe('hl-4')
    expect(latestHighlight([])).toBeUndefined()
  })
})

describe('RPC result unwrapping', () => {
  it('returns value from the {ok,value} envelope and accepts bare values', async () => {
    const call = vi.fn(async (_channel: string, _endpoint: string, _payload?: unknown) => ({
      ok: true,
      value: { answer: 42 },
    }))
    const connection: ClientConnection = { rpc: { call } }
    await expect(
      callLibraryRpc<{ answer: number }>(connection, 'library.query', { q: 'x' }),
    ).resolves.toEqual({ answer: 42 })
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]?.[0]).toBe('/research-desk')
    expect(call.mock.calls[0]?.[1]).toBe('library.query')
    expect(call.mock.calls[0]?.[2]).toEqual({ q: 'x' })
    const bare: ClientConnection = { rpc: { call: async () => 7 } }
    await expect(callLibraryRpc<number>(bare, 'x')).resolves.toBe(7)
  })

  it('surfaces ClientRpcFailure.error.message and transport errors', async () => {
    const failure: ClientConnection = {
      rpc: { call: async () => ({ ok: false, error: { message: '论文库暂不可读' } }) },
    }
    await expect(callLibraryRpc(failure, 'library.query')).rejects.toThrow('论文库暂不可读')
    const throws: ClientConnection = {
      rpc: {
        call: async () => {
          throw new Error('连接中断')
        },
      },
    }
    await expect(callLibraryRpc(throws, 'library.query')).rejects.toThrow('连接中断')
    const missing = { rpc: { call: async () => ({ ok: false, error: { message: '' } }) } }
    await expect(callLibraryRpc(missing, 'library.query')).rejects.toThrow('请求失败')
    await expect(callLibraryRpc(undefined, 'library.query')).rejects.toThrow('尚未连接')
    expect(errorMessage({ error: { message: 'nested' } })).toBe('nested')
    expect(errorMessage(null)).toBe('请求失败，请稍后重试')
  })
})
