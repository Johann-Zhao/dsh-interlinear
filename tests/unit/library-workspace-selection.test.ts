import { describe, expect, it } from 'vitest'
import {
  clearAllCriteria,
  clearWorklistFilters,
  commitSearch,
  createDefaultQueryState,
  queryScopeKey,
  queryStateKey,
  resetQueryCursor,
  selectionScopeKey,
  setLibraryOrder,
  setLibrarySort,
  setQueryCursor,
  setSearchDraft,
  toggleFlagFilter,
  toggleLibraryOrder,
  toggleProjectFilter,
  toggleStatusFilter,
  toggleTagFilter,
} from '../../src/client/library/query'
import {
  applyFocusOutcome,
  batchSelectionIds,
  clickSelection,
  describeSelectedPapers,
  emptySelection,
  type LibrarySelection,
  pruneSelectionToMatching,
  reconcileSelectionScope,
  singleSelection,
} from '../../src/client/library/selection'
import type { WorkspaceQuery } from '../../src/shared/workspace'

const PAGE = ['a', 'b', 'c'] as const

/** Plain click A, then Ctrl-click B: both selected, focus on B, range anchor A. */
function selectTwo(): LibrarySelection {
  const first = clickSelection(emptySelection(), 'a', PAGE)
  return clickSelection(first, 'b', PAGE, { toggle: true })
}

/** Plain click A, then Ctrl-click B and C: three selected, focus on C, anchor A. */
function selectThree(): LibrarySelection {
  const two = selectTwo()
  return clickSelection(two, 'c', PAGE, { toggle: true })
}

function filteredQuery() {
  let state = commitSearch(createDefaultQueryState(), 'robot')
  state = toggleStatusFilter(state, '在读')
  state = toggleFlagFilter(state, 'with-summary')
  state = toggleTagFilter(state, '#agents')
  state = toggleProjectFilter(state, 'Research/Projects/A')
  return state
}

describe('selection scope key', () => {
  it('covers only membership criteria, never draft, sort, order, paging or focus hints', () => {
    const base = createDefaultQueryState()
    const key = selectionScopeKey(base)
    expect(selectionScopeKey(setSearchDraft(base, '  transformer  '))).toBe(key)
    expect(selectionScopeKey({ ...base, draftQ: 'typed but not submitted' })).toBe(key)
    expect(selectionScopeKey(setLibrarySort(base, 'title'))).toBe(key)
    expect(selectionScopeKey(setLibraryOrder(base, 'asc'))).toBe(key)
    expect(selectionScopeKey(toggleLibraryOrder(base))).toBe(key)
    expect(selectionScopeKey(setQueryCursor(base, 'opaque-cursor'))).toBe(key)
    expect(selectionScopeKey({ ...base, cursor: 'opaque-cursor' })).toBe(key)

    const decorated: WorkspaceQuery = {
      q: '  robot  ',
      sort: 'title',
      order: 'asc',
      limit: 200,
      cursor: 'opaque-cursor',
      focusId: 'a',
    }
    expect(queryScopeKey(decorated)).toBe(queryScopeKey({ q: 'robot' }))
    expect(queryScopeKey(decorated)).toBe(
      queryScopeKey({ q: 'robot', statuses: [], tags: [], projects: [], flags: [] }),
    )
  })

  it('changes with every membership criterion and canonicalises set-like fields', () => {
    const base = createDefaultQueryState()
    const key = selectionScopeKey(base)
    expect(selectionScopeKey(commitSearch(base, 'robot'))).not.toBe(key)
    expect(selectionScopeKey(toggleStatusFilter(base, '在读'))).not.toBe(key)
    expect(selectionScopeKey(toggleFlagFilter(base, 'with-summary'))).not.toBe(key)
    expect(selectionScopeKey(toggleTagFilter(base, '#agents'))).not.toBe(key)
    expect(selectionScopeKey(toggleProjectFilter(base, 'Research/Projects/A'))).not.toBe(key)

    const first: WorkspaceQuery = {
      q: ' robot ',
      statuses: ['在读', '待读', '已读'],
      flags: ['needs-info', 'with-summary'],
      tags: ['ml', 'agents'],
      projects: ['Research/Projects/B', 'Research/Projects/A'],
    }
    const reordered: WorkspaceQuery = {
      q: 'robot',
      statuses: ['已读', '在读', '待读', '在读'],
      flags: ['with-summary', 'needs-info', 'with-summary'],
      tags: ['agents', 'ml', 'agents'],
      projects: ['Research/Projects/A', 'Research/Projects/B', 'Research/Projects/A'],
    }
    expect(queryScopeKey(reordered)).toBe(queryScopeKey(first))
    expect(queryScopeKey({ ...first, q: 'robots' })).not.toBe(queryScopeKey(first))
    expect(queryScopeKey({ ...first, tags: ['agents'] })).not.toBe(queryScopeKey(first))
    expect(queryScopeKey({ ...first, projects: ['Research/Projects/A'] })).not.toBe(
      queryScopeKey(first),
    )
  })

  it('is narrower than the full query identity used for cursor invalidation', () => {
    const base = toggleStatusFilter(commitSearch(createDefaultQueryState(), 'robot'), '在读')
    const sorted = toggleLibraryOrder(setLibrarySort(base, 'title'))
    expect(queryStateKey(sorted)).not.toBe(queryStateKey(base))
    expect(selectionScopeKey(sorted)).toBe(selectionScopeKey(base))
  })
})

describe('committed query scope changes', () => {
  it('select A and B, commit a search that leaves only B: A is cleared and never in the batch plan', () => {
    const before = createDefaultQueryState()
    const selection = selectTwo()
    expect(selection).toEqual({ focusedId: 'b', selectedIds: ['a', 'b'], anchorId: 'a' })
    expect(batchSelectionIds(selection)).toEqual(['a', 'b'])

    const after = commitSearch(before, 'only-b')
    const outcome = reconcileSelectionScope(
      selection,
      selectionScopeKey(before),
      selectionScopeKey(after),
    )
    expect(outcome.selection).toEqual(singleSelection('b'))
    expect(outcome.clearedIds).toEqual(['a'])
    expect(outcome.notice).toContain('筛选条件已更改')
    expect(outcome.notice).toContain('多选')
    expect(batchSelectionIds(outcome.selection)).toEqual(['b'])
    expect(batchSelectionIds(outcome.selection)).not.toContain('a')

    // The server confirms only B still matches. A is absent from a complete
    // result, yet was already dropped before the request was sent.
    const verdict = applyFocusOutcome(outcome.selection, { matched: true }, [{ id: 'b' }])
    const refreshed = pruneSelectionToMatching(verdict.selection, ['b'], true)
    expect(refreshed.notice).toBeUndefined()
    expect(batchSelectionIds(refreshed.selection)).toEqual(['b'])
  })

  it('drops the multi target even when the focused paper itself is then filtered out', () => {
    const before = createDefaultQueryState()
    // Start on B, then Ctrl-click A so the focus is A while both are selected.
    let selection = clickSelection(emptySelection(), 'b', PAGE)
    selection = clickSelection(selection, 'a', PAGE, { toggle: true })
    expect(batchSelectionIds(selection)).toEqual(['b', 'a'])

    const after = toggleStatusFilter(before, '已读')
    const outcome = reconcileSelectionScope(
      selection,
      selectionScopeKey(before),
      selectionScopeKey(after),
    )
    expect(outcome.selection).toEqual(singleSelection('a'))
    expect(outcome.clearedIds).toEqual(['b'])
    expect(outcome.notice).toContain('筛选条件已更改')

    // The server rejects the focused A and offers B as its neighbor.
    const verdict = applyFocusOutcome(outcome.selection, {
      matched: false,
      reason: 'filtered-out',
      neighborId: 'b',
    })
    expect(verdict.selection).toEqual(singleSelection('b'))
    expect(verdict.notice?.message).toContain('移出当前筛选')
    expect(batchSelectionIds(verdict.selection)).toEqual(['b'])
  })

  it('clears multi-selection for search, tag, project, status, flag and clear-condition commits', () => {
    const base = filteredQuery()
    const baseKey = selectionScopeKey(base)
    const selection = selectTwo()
    const mutations: Array<[string, typeof base]> = [
      ['search text', commitSearch(base, 'robot2')],
      ['status removed', toggleStatusFilter(base, '在读')],
      ['flag removed', toggleFlagFilter(base, 'with-summary')],
      ['tag removed', toggleTagFilter(base, 'agents')],
      ['project removed', toggleProjectFilter(base, 'Research/Projects/A')],
      ['worklist cleared', clearWorklistFilters(base)],
      ['all criteria cleared', clearAllCriteria(base)],
    ]
    for (const [label, next] of mutations) {
      const nextKey = selectionScopeKey(next)
      expect(nextKey, label).not.toBe(baseKey)
      const outcome = reconcileSelectionScope(selection, baseKey, nextKey)
      expect(outcome.selection, label).toEqual(singleSelection('b'))
      expect(outcome.clearedIds, label).toEqual(['a'])
      expect(outcome.notice, label).toContain('筛选条件已更改')
      expect(batchSelectionIds(outcome.selection), label).toEqual(['b'])
    }
  })

  it('only drops a multi-selection when the committed scope really changes', () => {
    const base = filteredQuery()
    const key = selectionScopeKey(base)
    const selection = selectTwo()

    const resubmitted = commitSearch(base, `  ${base.q}  `)
    expect(selectionScopeKey(resubmitted)).toBe(key)
    const same = reconcileSelectionScope(selection, key, selectionScopeKey(resubmitted))
    expect(same.selection).toBe(selection)
    expect(same.clearedIds).toEqual([])
    expect(same.notice).toBeUndefined()

    // Clearing a worklist that is already "all" is a no-op for membership.
    const withoutWorklist = { ...base, statuses: [], flags: [] }
    const alreadyAll = clearWorklistFilters(withoutWorklist)
    expect(selectionScopeKey(alreadyAll)).toBe(selectionScopeKey(withoutWorklist))
    const noop = reconcileSelectionScope(
      selection,
      selectionScopeKey(withoutWorklist),
      selectionScopeKey(alreadyAll),
    )
    expect(noop.selection).toBe(selection)
    expect(noop.notice).toBeUndefined()

    // Reconcile is idempotent: the second call sees the already-cleared state.
    const cleared = reconcileSelectionScope(
      selection,
      key,
      selectionScopeKey(commitSearch(base, 'x')),
    )
    const again = reconcileSelectionScope(
      cleared.selection,
      key,
      selectionScopeKey(commitSearch(base, 'x')),
    )
    expect(again.selection).toBe(cleared.selection)
    expect(again.notice).toBeUndefined()
  })

  it('keeps a single focused paper (the server decides whether it still matches), with no clear notice', () => {
    const base = createDefaultQueryState()
    const selection = clickSelection(emptySelection(), 'b', PAGE)
    const after = toggleTagFilter(base, 'agents')
    const outcome = reconcileSelectionScope(
      selection,
      selectionScopeKey(base),
      selectionScopeKey(after),
    )
    expect(outcome.selection).toBe(selection)
    expect(outcome.clearedIds).toEqual([])
    expect(outcome.notice).toBeUndefined()
  })

  it('does not clear while search text is only a draft; committing that draft clears', () => {
    const base = createDefaultQueryState()
    const selection = selectTwo()
    const typing = setSearchDraft(base, 'rob')
    const typedKey = selectionScopeKey(typing)
    expect(typedKey).toBe(selectionScopeKey(base))
    expect(reconcileSelectionScope(selection, selectionScopeKey(base), typedKey).selection).toBe(
      selection,
    )

    const committed = commitSearch(typing)
    const committedKey = selectionScopeKey(committed)
    expect(committedKey).not.toBe(typedKey)
    const outcome = reconcileSelectionScope(selection, typedKey, committedKey)
    expect(outcome.selection).toEqual(singleSelection('b'))
    expect(outcome.notice).toContain('筛选条件已更改')
    expect(batchSelectionIds(outcome.selection)).toEqual(['b'])
  })
})

describe('same-scope pagination, sorting, refresh and keyboard selection', () => {
  it('keeps multi-selection across cursor changes, refresh, sort and order', () => {
    const base = toggleStatusFilter(toggleTagFilter(createDefaultQueryState(), 'agents'), '在读')
    const selection = selectThree()
    const key = selectionScopeKey(base)

    const variants = [
      setQueryCursor(base, 'page-2-cursor'),
      resetQueryCursor(setQueryCursor(base, 'page-2-cursor')),
      setLibrarySort(base, 'title'),
      setLibrarySort(base, 'year'),
      setLibraryOrder(base, 'asc'),
      toggleLibraryOrder(base),
    ]
    for (const next of variants) {
      expect(selectionScopeKey(next)).toBe(key)
      const outcome = reconcileSelectionScope(selection, key, selectionScopeKey(next))
      expect(outcome.selection).toBe(selection)
      expect(outcome.clearedIds).toEqual([])
      expect(outcome.notice).toBeUndefined()
      expect(batchSelectionIds(outcome.selection)).toEqual(['a', 'b', 'c'])
    }
  })

  it('never intersects a refresh or load-more page with the selection', () => {
    const selection = selectThree()
    // Sorted or refreshed first page contains only C (or only B); A and B/C
    // are still matching papers that simply live on pages not loaded yet.
    for (const loadedIds of [['c'], ['b'], []]) {
      const partial = pruneSelectionToMatching(selection, loadedIds, false)
      expect(partial.selection).toBe(selection)
      expect(partial.notice).toBeUndefined()
      expect(batchSelectionIds(partial.selection)).toEqual(['a', 'b', 'c'])
    }
  })

  it('keeps keyboard-built ranges intact while the scope is unchanged', () => {
    // Shift-style range built by the pure reducers still participates in the
    // same scope contract: sort/paging keep it, scope changes drop extras.
    const ranged = clickSelection(singleSelection('a'), 'c', PAGE, { range: true })
    expect(ranged).toEqual({ focusedId: 'c', selectedIds: ['a', 'b', 'c'], anchorId: 'a' })
    const base = toggleProjectFilter(createDefaultQueryState(), 'Research/Projects/A')
    const same = reconcileSelectionScope(
      ranged,
      selectionScopeKey(base),
      selectionScopeKey(setLibrarySort(base, 'title')),
    )
    expect(same.selection).toBe(ranged)
    const changed = reconcileSelectionScope(
      ranged,
      selectionScopeKey(base),
      selectionScopeKey(toggleProjectFilter(base, 'Research/Projects/A')),
    )
    expect(changed.selection).toEqual(singleSelection('c'))
    expect(changed.clearedIds).toEqual(['a', 'b'])
  })
})

describe('pruning selections with reliable server facts', () => {
  it('removes only proven non-matching ids from a complete result and reports them', () => {
    const selection = selectThree()
    expect(selection).toEqual({ focusedId: 'c', selectedIds: ['a', 'b', 'c'], anchorId: 'a' })

    // Complete result still contains A and C, but B no longer matches.
    const removedMiddle = pruneSelectionToMatching(selection, ['a', 'c'], true)
    expect(removedMiddle.selection).toEqual({
      focusedId: 'c',
      selectedIds: ['a', 'c'],
      anchorId: 'a',
    })
    expect(removedMiddle.notice?.reason).toBe('not-matching')
    expect(removedMiddle.notice?.removedIds).toEqual(['b'])
    expect(removedMiddle.notice?.message).toContain('不再属于当前筛选结果')
    expect(batchSelectionIds(removedMiddle.selection)).toEqual(['a', 'c'])

    // Anchor A disappears too: focus C stays, anchor falls back to the focus.
    const removedAnchor = pruneSelectionToMatching(selection, ['b', 'c'], true)
    expect(removedAnchor.selection).toEqual({
      focusedId: 'c',
      selectedIds: ['b', 'c'],
      anchorId: 'c',
    })
    expect(removedAnchor.notice?.removedIds).toEqual(['a'])

    // Nothing removed: the exact selection object is preserved.
    expect(pruneSelectionToMatching(selection, ['c', 'a', 'b'], true)).toEqual({ selection })

    // Everything removed: an empty selection with an explanation.
    const none = pruneSelectionToMatching(selection, [], true)
    expect(none.selection).toEqual(emptySelection())
    expect(none.notice?.removedIds).toEqual(['a', 'b', 'c'])
    expect(batchSelectionIds(none.selection)).toEqual([])
  })

  it('moves focus to a remaining selected paper when the focused id disappeared', () => {
    const selection = selectThree()
    const pruned = pruneSelectionToMatching(selection, ['a', 'b'], true)
    expect(pruned.selection).toEqual({
      focusedId: 'b',
      selectedIds: ['a', 'b'],
      anchorId: 'a',
    })
    expect(pruned.notice?.removedIds).toEqual(['c'])
    expect(pruned.notice?.message).toContain('1 篇')
  })

  it('batch plans copy the explicit selection and nothing else', () => {
    const selection = selectThree()
    const plan = batchSelectionIds(selection)
    expect(plan).toEqual(['a', 'b', 'c'])
    plan.pop()
    expect(selection.selectedIds).toEqual(['a', 'b', 'c'])
    // A selection pruned to a single paper can only target that paper.
    const pruned = pruneSelectionToMatching(selection, ['b'], true)
    expect(batchSelectionIds(pruned.selection)).toEqual(['b'])
  })

  it('describes selected papers in order including unloaded rows via cached titles or explicit fallback', () => {
    const selection: LibrarySelection = {
      focusedId: 'p070',
      selectedIds: ['p120', 'p070', 'p999'],
      anchorId: 'p120',
    }
    const loaded = [{ id: 'p120', title: 'Page 1 paper' }]
    const labels = { p070: 'Page 2 paper' }
    const rows = describeSelectedPapers(selection, loaded, labels)
    expect(rows).toEqual([
      { id: 'p120', title: 'Page 1 paper', loaded: true },
      { id: 'p070', title: 'Page 2 paper', loaded: false },
      { id: 'p999', title: '未加载论文（p999）', loaded: false },
    ])
    expect(selection.selectedIds).toEqual(['p120', 'p070', 'p999'])
    expect(labels).toEqual({ p070: 'Page 2 paper' })
    expect(rows).not.toBe(selection.selectedIds)
    expect(describeSelectedPapers(emptySelection(), loaded, labels)).toEqual([])
  })

  it('never treats inherited prototype keys as cached labels and accepts a Map', () => {
    const rows = describeSelectedPapers(
      { selectedIds: ['constructor', 'toString', '__proto__', 'p9'] },
      [],
      { p9: 'Real title' },
    )
    expect(rows).toEqual([
      { id: 'constructor', title: '未加载论文（constructor）', loaded: false },
      { id: 'toString', title: '未加载论文（toString）', loaded: false },
      { id: '__proto__', title: '未加载论文（__proto__）', loaded: false },
      { id: 'p9', title: 'Real title', loaded: false },
    ])
    expect(rows.every((row) => typeof row.title === 'string')).toBe(true)
    const mapped = describeSelectedPapers(
      { selectedIds: ['constructor', 'p9'] },
      [],
      new Map([['p9', 'Mapped title']]),
    )
    expect(mapped).toEqual([
      { id: 'constructor', title: '未加载论文（constructor）', loaded: false },
      { id: 'p9', title: 'Mapped title', loaded: false },
    ])
  })
})
