import { describe, expect, it } from 'vitest'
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
  planCachedRevalidation,
  reconcileRevalidatedSelection,
  sameCachedFirstPage,
  sameJsonValue,
  sameWorkspaceDetail,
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
