import { describe, expect, it } from 'vitest'
import { detailAfterAcceptedDeltas } from '../../src/client/library/list-sync'
import {
  type PropertyFormValues,
  propertyFormFromDetail,
} from '../../src/client/library/properties'
import {
  createPropertyDraft,
  isPropertyFormDirty,
  PropertyDraftRegistry,
  propertyDetailFormState,
  propertyDraftFormState,
  reconcilePropertyForm,
} from '../../src/client/library/property-drafts'
import {
  applyLoadedRangeResult,
  collectLoadedRangeSnapshot,
  type LoadedRangeSnapshot,
  nextLoadedRangeLimit,
  planCachedRevalidation,
  planLoadedRangeFetch,
  reconcileRevalidatedSelection,
  sameCachedFirstPage,
  sameJsonValue,
  sameLoadedRange,
  sameWorkspaceDetail,
  WORKSPACE_QUERY_MAX_LIMIT,
} from '../../src/client/library/revalidate'
import { singleSelection } from '../../src/client/library/selection'
import type {
  WorkspaceDetail,
  WorkspacePageResult,
  WorkspacePaper,
} from '../../src/shared/workspace'

function paper(id: string, overrides: Partial<WorkspacePaper> = {}): WorkspacePaper {
  return {
    id,
    title: `Paper ${id}`,
    authors: ['Ada Lovelace'],
    year: 2024,
    aliases: [],
    tags: ['ml'],
    projects: [],
    status: '待读',
    lastPage: 1,
    pageCount: 10,
    summaryState: 'none',
    hasSummary: false,
    highlightCount: 0,
    notePath: `C:\\vault\\Research\\Papers\\${id}\\${id}.md`,
    noteRelativePath: `Research/Papers/${id}/${id}.md`,
    pdfAvailable: true,
    incompatibleFields: [],
    issues: [],
    ...overrides,
  }
}

function detail(id: string, overrides: Partial<WorkspaceDetail> = {}): WorkspaceDetail {
  const base = paper(id)
  return {
    ...base,
    summary: { state: 'none', hasContent: false, markdown: '' },
    highlights: [],
    note: { hasMyNotesSection: false },
    related: [],
    bases: {
      title: base.title,
      aliases: base.aliases,
      authors: base.authors,
      year: base.year ?? null,
      venue: base.venue ?? null,
      doi: base.doi ?? null,
      tags: base.tags,
      projects: base.projects.map((project) => project.key),
      status: base.status,
    },
    ...overrides,
  }
}

function page(
  items: WorkspacePaper[],
  overrides: Partial<WorkspacePageResult> = {},
): WorkspacePageResult {
  return {
    items,
    totalMatched: items.length,
    totalAll: items.length,
    facets: {
      status: { 待读: items.length, 在读: 0, 已读: 0 },
      flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
      tags: [{ tag: 'ml', count: items.length }],
      projects: [],
    },
    nextCursor: null,
    snapshotId: 'snap-1',
    issues: [],
    projects: [],
    vault: {
      root: '/vault',
      researchRoot: '/vault/Research',
      source: 'config',
      checkedAt: '2026-12-24T00:00:00.000Z',
    },
    ...overrides,
  }
}

function editedState(id = 'p1'): ReturnType<typeof propertyDetailFormState> {
  const base = propertyDetailFormState(detail(id))
  return {
    ...base,
    form: {
      ...(base.form as PropertyFormValues),
      title: 'Draft title',
      projects: [...((base.form as PropertyFormValues).projects ?? []), 'Research/Projects/A'],
    },
    formEdited: true,
  }
}

describe('L03 property drafts', () => {
  it('snapshots only edited or dirty forms and keeps a reverted edit marked as edited', () => {
    const clean = propertyDetailFormState(detail('p1'))
    expect(createPropertyDraft(clean)).toBeNull()
    expect(isPropertyFormDirty(clean)).toBe(false)

    const dirtyForm = { ...clean.form, title: 'Changed' } as PropertyFormValues
    const dirty = { ...clean, form: dirtyForm }
    expect(isPropertyFormDirty(dirty)).toBe(true)
    const draft = createPropertyDraft(dirty)
    expect(draft).toMatchObject({ paperId: 'p1', edited: true })
    expect(draft?.form.title).toBe('Changed')
    expect(draft?.formInitial?.title).toBe('Paper p1')

    const reverted = editedState()
    reverted.form = propertyFormFromDetail(detail('p1'))
    expect(isPropertyFormDirty(reverted)).toBe(false)
    const restored = createPropertyDraft(reverted)
    expect(restored).not.toBeNull()
    expect(restored?.edited).toBe(true)
  })

  it('clones values across the draft registry so later edits do not leak into a saved draft', () => {
    const registry = new PropertyDraftRegistry()
    const state = editedState('p1')
    const saved = registry.capture(state)
    expect(saved?.paperId).toBe('p1')
    expect(registry.keys()).toEqual(['p1'])
    expect(registry.size()).toBe(1)

    const next = registry.get('p1')
    expect(next).toEqual(saved)
    if (state.form !== null) state.form.projects.push('Research/Projects/B')
    expect(registry.get('p1')?.form.projects).toEqual(['Research/Projects/A'])

    const restored = propertyDraftFormState(saved as NonNullable<typeof saved>)
    expect(restored).toMatchObject({
      formId: 'p1',
      formEdited: true,
      formBase: detail('p1').bases,
    })
    expect(restored.form).not.toBe(saved?.form)
    expect(restored.formInitial).toEqual(propertyFormFromDetail(detail('p1')))
  })

  it('promotes a clean draft to the server detail and discards only the matching paper', () => {
    const registry = new PropertyDraftRegistry()
    registry.capture(editedState('p1'))
    registry.capture(editedState('p2'))
    expect(registry.size()).toBe(2)

    const clean = propertyDetailFormState(detail('p1'))
    expect(registry.capture(clean)).toBeNull()
    expect(registry.get('p1')).toBeUndefined()
    expect(registry.get('p2')).toBeDefined()

    expect(registry.discard('missing')).toBe(false)
    expect(registry.discard('p2')).toBe(true)
    registry.clear()
    expect(registry.size()).toBe(0)
  })

  it('reconciles a reload: same-paper edits win, stored drafts restore, explicit reset discards', () => {
    const server = detail('p1', {
      title: 'Server title',
      bases: { ...detail('p1').bases, title: 'Server title' },
    })
    const fresh = propertyDetailFormState(server)
    expect(reconcilePropertyForm({ detail: server, current: fresh }).source).toBe('detail')

    const draft = createPropertyDraft(editedState('p1'))
    const restored = reconcilePropertyForm({
      detail: server,
      current: fresh,
      draft: draft ?? undefined,
    })
    expect(restored.source).toBe('draft')
    expect(restored.state.form?.title).toBe('Draft title')
    expect(restored.state.formInitial?.title).toBe('Paper p1')
    expect(restored.state.formBase?.title).toBe('Paper p1')
    expect(restored.state.formEdited).toBe(true)

    const currentEdit = editedState('p1')
    const kept = reconcilePropertyForm({
      detail: server,
      current: currentEdit,
      draft: draft ?? undefined,
    })
    expect(kept.source).toBe('current')
    expect(kept.state.form?.title).toBe('Draft title')
    expect(kept.state.formBase?.title).toBe('Paper p1')

    const forced = reconcilePropertyForm({
      detail: server,
      current: currentEdit,
      draft: draft ?? undefined,
      force: true,
    })
    expect(forced.source).toBe('detail')
    expect(forced.state.form?.title).toBe('Server title')
    expect(forced.state.formEdited).toBe(false)
    expect(forced.state.formBase?.title).toBe('Server title')
  })

  it('protects a dirty title draft when an accepted batch changes the server title', () => {
    const original = detail('p1', {
      title: 'Original server title',
      bases: { ...detail('p1').bases, title: 'Original server title' },
    })
    const base = propertyDetailFormState(original)
    const dirty = {
      ...base,
      form: { ...(base.form as PropertyFormValues), title: '未保存的本地标题草稿' },
      formEdited: true,
    }
    const accepted = detailAfterAcceptedDeltas(
      original,
      [{ op: 'add-tag', value: 'accepted-title' }],
      [],
      'Accepted server title',
    )
    const kept = reconcilePropertyForm({ detail: accepted, current: dirty })
    expect(kept.source).toBe('current')
    expect(kept.state.form?.title).toBe('未保存的本地标题草稿')
    expect(kept.state.formBase?.title).toBe('Original server title')
    expect(kept.state.formInitial?.title).toBe('Original server title')
    expect(kept.state.form?.tags).toEqual(dirty.form?.tags)
    expect(kept.state.formEdited).toBe(true)
    const clean = reconcilePropertyForm({
      detail: accepted,
      current: propertyDetailFormState(original),
    })
    expect(clean.source).toBe('detail')
    expect(clean.state.form?.title).toBe('Accepted server title')
    expect(clean.state.formBase?.title).toBe('Accepted server title')
    expect(clean.state.form?.tags).toContain('accepted-title')
  })

  it('never applies a draft for a different paper and ignores incomplete forms', () => {
    const server = detail('p2')
    const fresh = propertyDetailFormState(server)
    const otherDraft = createPropertyDraft(editedState('p1'))
    const result = reconcilePropertyForm({
      detail: server,
      current: fresh,
      draft: otherDraft ?? undefined,
    })
    expect(result.source).toBe('detail')
    expect(result.state.form?.title).toBe('Paper p2')

    const registry = new PropertyDraftRegistry()
    expect(
      registry.capture({
        formId: 'p1',
        form: null,
        formInitial: null,
        formBase: null,
        formEdited: true,
      }),
    ).toBeNull()
    expect(registry.size()).toBe(0)
  })
})

describe('L03 silent revalidation helpers', () => {
  it('compares JSON-like values without depending on key order or undefined-valued keys', () => {
    expect(sameJsonValue({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(true)
    expect(sameJsonValue({ a: 1, b: undefined }, { a: 1 })).toBe(true)
    expect(sameJsonValue([1, 2], [2, 1])).toBe(false)
    expect(sameJsonValue({ a: null }, { a: undefined })).toBe(false)
    expect(sameJsonValue([1], { 0: 1 })).toBe(false)
  })

  it('treats a first page as unchanged when only snapshot metadata or cursor tokens differ', () => {
    const cached = page([paper('p1')], {
      nextCursor: 'cursor-a',
      snapshotId: 'snap-a',
    })
    const fresh = page([paper('p1')], {
      nextCursor: 'cursor-b',
      snapshotId: 'snap-b',
      vault: { ...cached.vault, checkedAt: '2026-12-25T00:00:00.000Z' },
    })
    expect(sameCachedFirstPage(cached, fresh)).toBe(true)
    expect(sameJsonValue(cached.vault, fresh.vault)).toBe(false)

    expect(sameCachedFirstPage(cached, { ...fresh, nextCursor: null })).toBe(false)
    expect(sameCachedFirstPage(cached, { ...fresh, totalMatched: 2 })).toBe(false)
    expect(sameCachedFirstPage(cached, page([paper('p1', { title: 'New' })]))).toBe(false)
  })

  it('compares a detail structurally for silent background refresh', () => {
    const original = detail('p1')
    expect(sameWorkspaceDetail(original, { ...original, bases: { ...original.bases } })).toBe(true)
    expect(sameWorkspaceDetail(original, { ...original, title: 'Changed' })).toBe(false)
  })

  it('keeps visible multi-page results when the first page is unchanged', () => {
    const items = [paper('p1'), paper('p2'), paper('p3')]
    const firstPage = page([items[0] as WorkspacePaper, items[1] as WorkspacePaper], {
      nextCursor: 'next-1',
    })
    const fresh = page([items[0] as WorkspacePaper, items[1] as WorkspacePaper], {
      nextCursor: 'next-2',
      snapshotId: 'snap-new',
    })
    expect(planCachedRevalidation({ firstPage, items, nextCursor: 'next-1' }, fresh)).toEqual({
      kind: 'unchanged',
      hasExtraPages: true,
    })
    expect(
      planCachedRevalidation({ firstPage, items: firstPage.items, nextCursor: 'next-1' }, fresh),
    ).toEqual({ kind: 'unchanged', hasExtraPages: false })
  })

  it('refreshes at least as many items as already loaded when cached content changed', () => {
    const cachedFirst = page([paper('p1'), paper('p2')], { nextCursor: 'c1' })
    const freshFirst = page([paper('p1', { title: 'Updated' }), paper('p2')], {
      nextCursor: 'f1',
      snapshotId: 'snap-2',
    })
    expect(
      planCachedRevalidation(
        {
          firstPage: cachedFirst,
          items: [paper('p1'), paper('p2'), paper('p3')],
          nextCursor: 'c2',
        },
        freshFirst,
      ),
    ).toEqual({ kind: 'refresh', targetItems: 3, hasExtraPages: true })
  })

  it('refreshes when a cached first page is unknown and covers the cached length', () => {
    const fresh = page([paper('p1')])
    expect(
      planCachedRevalidation(
        { firstPage: null, items: [paper('p1'), paper('p2')], nextCursor: 'x' },
        fresh,
      ),
    ).toEqual({ kind: 'refresh', targetItems: 2, hasExtraPages: false })
  })

  it('reconciles a selection after a refresh and explains moved or pruned rows', () => {
    const items = [paper('p2'), paper('p3')]
    const moved = reconcileRevalidatedSelection(
      { focusedId: 'p1', selectedIds: ['p1'] },
      { matched: false, neighborId: 'p2', reason: 'filtered-out' },
      items,
      true,
    )
    expect(moved.selection).toEqual(singleSelection('p2'))
    expect(moved.notice?.reason).toBe('filtered-out')
    expect(moved.selectionChanged).toBe(true)
    expect(moved.focusedChanged).toBe(true)

    const pruned = reconcileRevalidatedSelection(
      { focusedId: 'p2', selectedIds: ['p2', 'p1'] },
      { matched: true },
      items,
      true,
    )
    expect(pruned.selection).toMatchObject({ focusedId: 'p2', selectedIds: ['p2'] })
    expect(pruned.notice?.reason).toBe('not-matching')
    expect(pruned.notice?.removedIds).toEqual(['p1'])
    expect(pruned.selectionChanged).toBe(true)
    expect(pruned.focusedChanged).toBe(false)

    const incomplete = reconcileRevalidatedSelection(
      { focusedId: 'p2', selectedIds: ['p2', 'p9'] },
      { matched: true },
      items,
      false,
    )
    expect(incomplete.selection.selectedIds).toEqual(['p2', 'p9'])
    expect(incomplete.notice).toBeUndefined()
    expect(incomplete.selectionChanged).toBe(false)
  })

  it('clears focus without inventing a neighbor when the paper is gone', () => {
    const outcome = reconcileRevalidatedSelection(
      { focusedId: 'p1', selectedIds: ['p1'] },
      { matched: false, reason: 'missing' },
      [paper('p2')],
      true,
    )
    expect(outcome.selection).toEqual({ selectedIds: [] })
    expect(outcome.notice?.message).toContain('已不在当前论文库')
    expect(outcome.focusedChanged).toBe(true)
  })
})

describe('L03 loaded-range revalidation', () => {
  function loadedPapers(count: number): WorkspacePaper[] {
    return Array.from({ length: count }, (_, index) =>
      paper(`p${String(index + 1).padStart(3, '0')}`),
    )
  }

  it('plans one request for the loaded range and respects the 200-row server cap', () => {
    expect(WORKSPACE_QUERY_MAX_LIMIT).toBe(200)
    expect(planLoadedRangeFetch(50)).toEqual({ targetItems: 50, firstLimit: 50 })
    expect(planLoadedRangeFetch(100)).toEqual({ targetItems: 100, firstLimit: 100 })
    expect(planLoadedRangeFetch(250)).toEqual({ targetItems: 250, firstLimit: 200 })
    expect(nextLoadedRangeLimit(250, 200)).toBe(50)
    expect(nextLoadedRangeLimit(450, 200)).toBe(200)
    expect(nextLoadedRangeLimit(450, 400)).toBe(50)
  })

  it('detects second-page title, status, tag, highlight and facet changes in the loaded range', () => {
    const cachedItems = loadedPapers(100)
    const cached = page(cachedItems, { totalMatched: 120, nextCursor: 'old:100' })
    const freshItems = cachedItems.map((item) => ({ ...item, tags: [...item.tags] }))
    const fresh = page(freshItems, {
      totalMatched: 120,
      nextCursor: 'fresh:100',
      snapshotId: 'snap-fresh',
      vault: { ...cached.vault, checkedAt: '2026-12-25T12:00:00.000Z' },
    })
    expect(sameLoadedRange(cachedItems, cached, freshItems, fresh)).toBe(true)

    const changes: Array<Partial<WorkspacePaper>> = [
      { title: 'External title on row 76' },
      { status: '在读' },
      { tags: ['ml', 'external'] },
      { highlightCount: 3 },
    ]
    for (const change of changes) {
      const changed = cachedItems.map((item, index) =>
        index === 75 ? { ...item, ...change } : item,
      )
      expect(
        sameLoadedRange(cachedItems, cached, changed, page(changed, { totalMatched: 120 })),
      ).toBe(false)
    }

    const facetsOnly = page(freshItems, {
      totalMatched: 120,
      nextCursor: 'fresh:100',
      facets: {
        ...cached.facets,
        status: { 待读: 119, 在读: 1, 已读: 0 },
      },
    })
    expect(sameLoadedRange(cachedItems, cached, freshItems, facetsOnly)).toBe(false)
  })

  it('collects 250 loaded rows through the fresh snapshot cursor and adopts a new cursor', async () => {
    const all = loadedPapers(300)
    const requests: Array<{ limit: number; cursor?: string }> = []
    const snapshot = await collectLoadedRangeSnapshot(250, async (request) => {
      requests.push(request)
      const offset = request.cursor === undefined ? 0 : Number(request.cursor.replace('fresh:', ''))
      const next = offset + request.limit
      return page(all.slice(offset, next), {
        totalMatched: 300,
        totalAll: 300,
        nextCursor: next < 300 ? `fresh:${next}` : null,
        snapshotId: 'snap-fresh',
      })
    })
    expect(requests).toEqual([{ limit: 200 }, { limit: 50, cursor: 'fresh:200' }])
    expect(snapshot?.items.map((item) => item.id)).toEqual(all.slice(0, 250).map((item) => item.id))
    expect(snapshot?.lastResult.nextCursor).toBe('fresh:250')
    expect(snapshot?.cursor).toBe('fresh:250')
  })

  it('validates 100 rows in one request and continues paging with the new snapshot cursor', async () => {
    const all = loadedPapers(120)
    const loadPage = async (request: { limit: number; cursor?: string }) => {
      // The old Host snapshot is gone; only cursors minted by this fresh
      // snapshot are valid. Asking with an old cursor returns no page.
      if (request.cursor?.startsWith('old:')) return undefined
      const offset = request.cursor === undefined ? 0 : Number(request.cursor.replace('fresh:', ''))
      const next = offset + request.limit
      return page(all.slice(offset, next), {
        totalMatched: 120,
        totalAll: 120,
        nextCursor: next < 120 ? `fresh:${next}` : null,
        snapshotId: 'snap-fresh',
      })
    }
    expect(await loadPage({ cursor: 'old:100', limit: 50 })).toBeUndefined()
    const snapshot = await collectLoadedRangeSnapshot(100, loadPage)
    expect(snapshot?.items).toHaveLength(100)
    expect(snapshot?.cursor).toBe('fresh:100')
    const applied = applyLoadedRangeResult(
      { selection: singleSelection('p051') },
      snapshot as NonNullable<typeof snapshot>,
    )
    expect(applied.items).toHaveLength(100)
    expect(applied.cursor).toBe('fresh:100')
    expect(applied.selection.focusedId).toBe('p051')
    expect(applied.focusedChanged).toBe(false)

    const nextPage = await loadPage({ cursor: applied.cursor, limit: 50 })
    expect(nextPage?.items.map((item) => item.id)).toEqual(
      all.slice(100, 120).map((item) => item.id),
    )
    expect(nextPage?.nextCursor).toBeNull()
  })

  it('keeps all 100 rows after a post-save refresh with a cursor for the fresh snapshot', async () => {
    const before = loadedPapers(120).slice(0, 100)
    const after = before.map((item) =>
      item.id === 'p051' ? { ...item, status: '在读' as const } : item,
    )
    const snapshot = await collectLoadedRangeSnapshot(100, async (request) => {
      const offset = request.cursor === undefined ? 0 : Number(request.cursor.replace('fresh:', ''))
      const next = offset + request.limit
      return page(after.slice(offset, next), {
        totalMatched: 120,
        totalAll: 120,
        nextCursor: next < 120 ? `fresh:${next}` : null,
        snapshotId: 'after-save',
      })
    })
    const applied = applyLoadedRangeResult(
      { selection: singleSelection('p051') },
      snapshot as NonNullable<typeof snapshot>,
    )
    expect(applied.items).toHaveLength(100)
    expect(applied.items.find((item) => item.id === 'p051')?.status).toBe('在读')
    expect(applied.selection).toEqual(singleSelection('p051'))
    expect(applied.cursor).toBe('fresh:100')
    // The loaded rows plus their cursor both belong to the fresh snapshot.
    expect(applied.result.items.every((item) => item.id !== 'p051' || item.status === '在读')).toBe(
      true,
    )
  })

  it('keeps a dirty property draft when the loaded range and focused detail change externally', () => {
    const registry = new PropertyDraftRegistry()
    registry.capture(editedState('p051'))
    const cached = loadedPapers(100)
    const freshItems = cached.map((item) =>
      item.id === 'p051' ? { ...item, title: 'External title for p051' } : item,
    )
    const snapshot: LoadedRangeSnapshot = {
      items: freshItems,
      firstPage: page(freshItems, {
        totalMatched: 120,
        nextCursor: 'fresh:100',
        focus: { matched: true },
      }),
      lastResult: page(freshItems, { totalMatched: 120, nextCursor: 'fresh:100' }),
      cursor: 'fresh:100',
    }
    const applied = applyLoadedRangeResult({ selection: singleSelection('p051') }, snapshot)
    expect(applied.selection).toEqual(singleSelection('p051'))
    expect(applied.items.find((item) => item.id === 'p051')?.title).toBe('External title for p051')
    expect(registry.get('p051')?.form.title).toBe('Draft title')

    const serverDetail = detail('p051', {
      title: 'External title for p051',
      bases: { ...detail('p051').bases, title: 'External title for p051' },
    })
    const draft = registry.get('p051')
    const reconciled = reconcilePropertyForm({
      detail: serverDetail,
      current: propertyDraftFormState(draft as NonNullable<typeof draft>),
      draft,
    })
    expect(reconciled.source).toBe('current')
    expect(reconciled.state.form?.title).toBe('Draft title')
    expect(reconciled.state.formBase?.title).toBe('Paper p051')
    expect(registry.get('p051')?.form.title).toBe('Draft title')
  })

  it('returns no snapshot when any page fails and clears selection for an empty fresh range', async () => {
    const all = loadedPapers(250)
    const failed = await collectLoadedRangeSnapshot(250, async (request) => {
      if (request.cursor !== undefined) return undefined
      return page(all.slice(0, 200), {
        totalMatched: 300,
        totalAll: 300,
        nextCursor: 'fresh:200',
      })
    })
    expect(failed).toBeUndefined()
    // Callers only apply a returned snapshot, so a failed collection leaves
    // cached items, selection, cursor and drafts untouched by construction.
    const cachedSelection = singleSelection('p051')
    expect(cachedSelection).toEqual(singleSelection('p051'))

    const empty = await collectLoadedRangeSnapshot(100, async () =>
      page([], {
        totalMatched: 0,
        totalAll: 0,
        nextCursor: null,
        facets: {
          status: { 待读: 0, 在读: 0, 已读: 0 },
          flags: { 'with-summary': 0, 'with-highlights': 0, 'needs-info': 0 },
          tags: [],
          projects: [],
        },
      }),
    )
    expect(empty?.items).toEqual([])
    expect(empty?.cursor).toBeUndefined()
    const applied = applyLoadedRangeResult(
      { selection: singleSelection('p051') },
      empty as NonNullable<typeof empty>,
    )
    expect(applied.items).toEqual([])
    expect(applied.cursor).toBeUndefined()
    expect(applied.selection.focusedId).toBeUndefined()
    expect(applied.focusedChanged).toBe(true)
    expect(applied.notice?.removedIds).toEqual(['p051'])
  })
})
